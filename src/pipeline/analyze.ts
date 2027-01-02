// 最後更新：2027-01-02 14:19（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：辨識時記下用的是哪一個模型
// 分析流程狀態機：probe → [本機波形/響度（waveform.ts，開檔時多半已好）∥ prepare → 本機轉寫] → normalize → 存 store / 專案。
import { listen } from "@tauri-apps/api/event";
import { api, errMessage, errKind, type SpeechEvent } from "../api";
import { normalizeTranscript, type ServerTranscript } from "../analysis/normalize";
import type { Transcript } from "../analysis/types";
import { t } from "../i18n";
import { newJobId, useJobs, type JobPhase } from "../store/jobs";
import { useProject } from "../store/project";
import { activeModel, sizeText, useSpeech } from "../store/speech";
import { useEdits } from "../store/edits";
import { useTranscript } from "../store/transcript";
import { toast } from "../ui";
import { restoreEdits, type StoredAnalysis } from "./persist";
import { ensureLocalAnalysis } from "./waveform";
import { fixFresh, sayFixed } from "./glossary";
import { isAbort } from "./retry";

export interface AnalyzeOptions {
  /** 忽略逐字稿快取，重新轉寫。 */
  forceTranscribe?: boolean;
  /** 匯入現成的逐字稿（SRT / VTT）：文字照用、不重新辨識，並取代快取。 */
  subtitlePath?: string;
  /** 轉寫完成後。 */
  afterTranscript?: (mediaId: string, transcript: Transcript) => Promise<void> | void;
}

class Canceled extends Error {
  constructor() {
    super("canceled");
    this.name = "Canceled";
  }
}

function checkAbort(signal: AbortSignal) {
  if (signal.aborted) throw new Canceled();
}

/** 專案檔內每個媒體的分析產物形狀（analysis[mediaId]）。 */
export interface MediaAnalysisRecord {
  transcript: Transcript;
  transcribedAt: string;
  [k: string]: unknown;
}

export async function runAnalyze(mediaId: string, opts: AnalyzeOptions = {}): Promise<void> {
  const proj = useProject.getState();
  const media = proj.media.find((m) => m.id === mediaId);
  if (!media) throw new Error("找不到媒體");
  const jobs = useJobs.getState();
  // 重新辨識時舊的逐字稿還在：取消或失敗就繼續用舊的
  const had = !!useTranscript.getState().byMedia[mediaId];
  const jobId = newJobId();
  const ac = new AbortController();

  jobs.upsert({
    id: jobId,
    kind: "analyze",
    mediaId,
    step: t("準備中"),
    pct: null,
    status: "running",
    imported: !!opts.subtitlePath,
    model: activeModel(useSpeech.getState().models)?.name,
    cancel: () => {
      ac.abort();
      void api.mediaCancel(jobId).catch(() => {});
    },
  });
  proj.updateMedia(mediaId, { analysis: "analyzing", error: undefined });

  let phaseNow: JobPhase | undefined;
  const step = (label: string, pct: number | null = null, message = "", phase?: JobPhase) => {
    jobs.upsert({ id: jobId, step: label, pct, message, ...(phase ? { phase, ...(phase !== phaseNow ? { phaseAt: Date.now() } : {}) } : {}) });
    phaseNow = phase ?? phaseNow;
  };

  try {
    const probe = media.probe ?? (await api.mediaProbe(media.path));
    if (!media.probe) proj.updateMedia(mediaId, { probe });
    const fp = probe.fingerprint;
    checkAbort(ac.signal);

    // 1) 本機波形 + 響度（開檔時通常已算好；這裡只是確保）∥ 2) 轉成辨識用的 opus（快取）→ 3) 本機轉寫
    const localTask = ensureLocalAnalysis(mediaId);
    // 轉的是音檔（給辨識或對時間用的小檔），不是逐字稿
    step(t("準備音檔"), null, "", "prepare");
    const prep = await api.mediaPrepare(media.path, fp);
    checkAbort(ac.signal);

    /** 聽進度跑一件事：裝程式、下載模型、辨識都從這裡回報。 */
    const speech = async (label: string, run: () => Promise<unknown>): Promise<ServerTranscript> => {
      step(label, null, "", "transcribe");
      const un = await listen<SpeechEvent>("local-asr", ({ payload: p }) => {
        if (p.job_id !== jobId || ac.signal.aborted) return;
        if (p.event === "engine") step(t("安裝語音辨識（只有第一次）"), null, "", "setup");
        else if (p.event === "download") step(t("下載模型 {done} / {total}", { done: sizeText(p.done_mb ?? 0), total: sizeText(p.total_mb ?? 0) }), p.pct ?? null, "", "setup");
        else if (p.event === "status") step(label, null, p.message ?? "", "transcribe");
        else if (p.event === "progress") step(label, p.pct ?? null, "", "transcribe");
      });
      try {
        const doc = (await run()) as ServerTranscript;
        checkAbort(ac.signal);
        await api.mediaCacheWriteTranscript(fp, doc).catch(() => {});
        return doc;
      } finally {
        un();
        void useSpeech.getState().refresh();
      }
    };

    const transcribeTask = (async (): Promise<ServerTranscript> => {
      const { subtitlePath } = opts;
      if (subtitlePath) return speech(t("把匯入的逐字稿對到音檔上…"), () => api.localAsrAlign(jobId, prep.upload_path, subtitlePath));
      if (!opts.forceTranscribe) {
        const cached = await api.mediaCacheReadTranscript(fp).catch(() => null);
        if (cached && typeof cached === "object" && Array.isArray((cached as ServerTranscript).segments)) {
          return cached as ServerTranscript;
        }
      }
      // 在本機跑：不上傳、不需要金鑰。缺程式或模型就先裝好再接著辨識，不用再按一次。
      return speech(t("辨識中…"), () => api.localAsrTranscribe(jobId, prep.upload_path));
    })();

    const [, server] = await Promise.all([localTask, transcribeTask]);
    checkAbort(ac.signal);

    step(t("整理逐字稿"), null, "", "normalize");
    // 人名、專有名詞照詞表改回來（只有新辨識、新匯入的才改；開舊專案不會動）
    const fixed = fixFresh(mediaId, normalizeTranscript(server));
    const transcript = fixed.transcript;
    useTranscript.getState().setTranscript(mediaId, transcript);
    const record: MediaAnalysisRecord = { transcript, transcribedAt: new Date().toISOString() };
    useProject.getState().setAnalysis(mediaId, record);
    await opts.afterTranscript?.(mediaId, transcript);

    useProject.getState().updateMedia(mediaId, { analysis: "ready", error: undefined });
    jobs.upsert({ id: jobId, status: "done", step: t("完成"), pct: 100, message: t("{n} 字", { n: transcript.words.length }), endedAt: Date.now() });
    sayFixed(fixed.changed, fixed.asks);
    // 分章節不自己接著跑：要用到使用者的 AI 額度，等他在章節面板按了、確認過用哪個 AI 才開始
  } catch (e) {
    // 波形那一半先失敗時，辨識還在跑：一起停掉，不要沒人要了還在佔電腦
    void api.mediaCancel(jobId).catch(() => {});
    if (e instanceof Canceled || isAbort(e) || errKind(e) === "canceled") {
      useProject.getState().updateMedia(mediaId, { analysis: had ? "ready" : "none" });
      jobs.upsert({ id: jobId, status: "canceled", step: t("已取消"), endedAt: Date.now() });
      return;
    }
    const msg = errMessage(e);
    useProject.getState().updateMedia(mediaId, had ? { analysis: "ready" } : { analysis: "error", error: msg });
    jobs.upsert({ id: jobId, status: "error", step: t("失敗"), error: msg, endedAt: Date.now() });
    if (errKind(e) === "auth") toast.error(t("ttls 金鑰缺少或錯誤，請到設定輸入"));
    else toast.error(msg);
    throw e;
  }
}


/** 開專案 / 重開同檔時：從專案檔的 analysis 記錄還原 store（波形由 waveform.ts 在開檔時獨立處理）。 */
export async function restoreAnalysis(mediaId: string): Promise<void> {
  const proj = useProject.getState();
  const media = proj.media.find((m) => m.id === mediaId);
  const rec = proj.analysis[mediaId] as (Partial<MediaAnalysisRecord> & StoredAnalysis) | undefined;
  if (!media) return;
  if (rec?.transcript && Array.isArray(rec.transcript.words) && !useTranscript.getState().byMedia[mediaId]) {
    useTranscript.getState().setTranscript(mediaId, rec.transcript);
    restoreEdits(mediaId, rec);
  } else if (rec && !rec.transcript && !(mediaId in useEdits.getState().timelines)) {
    // 還沒匯入逐字稿就手動剪的專案。不還原的話，下一次自動存檔會把檔案裡的剪輯清空
    restoreEdits(mediaId, rec);
  }
}
