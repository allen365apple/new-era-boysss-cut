// 最後更新：2027-01-02 14:51（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：匯入 SRT 改成白話
import { useEffect, useRef, useState } from "react";
import { Download, FileText } from "lucide-react";
import { api } from "../api";
import { Button, EmptyState, Spinner } from "../ui/index";
import { useT } from "../i18n";
import { useJobs, type JobPhase } from "../store/jobs";
import { useProject } from "../store/project";
import { activeModel, sizeText, useSpeech, waitFor, waitText } from "../store/speech";
import { formatDuration } from "../time";
import { paceText } from "./pace";
import SpeechModelMenu from "./SpeechModelMenu";

export interface TranscriptPlaceholderProps {
  mediaId: string | null;
  onAnalyze: () => void;
  onImport: () => void;
}

/**
 * 逐字稿區在「還沒有逐字稿」時的內容：辨識中顯示步驟與進度；還沒辨識時給出唯一的下一步。
 */
export default function TranscriptPlaceholder({ mediaId, onAnalyze, onImport }: TranscriptPlaceholderProps) {
  const t = useT();
  const media = useProject((s) => s.media.find((m) => m.id === mediaId) ?? null);
  const job = useJobs((s) => s.jobs.find((j) => j.kind === "analyze" && j.mediaId === mediaId && (j.status === "running" || j.status === "queued")));
  const cancelJob = useJobs((s) => s.cancel);
  const model = useSpeech((s) => activeModel(s.models));
  const device = useSpeech((s) => s.models?.device);
  const ready = useSpeech((s) => s.ready);
  // 這一次有沒有經過「裝程式、下載模型」：有的話那一步從頭到尾都要看得到
  const setup = useRef<string | null>(null);
  if (job?.phase === "setup") setup.current = job.id;
  const fingerprint = media?.fingerprint;
  // 這個音檔以前就有逐字稿（辨識過或匯入過）：按下去只是載入，不會重新辨識
  const [cachedFor, setCachedFor] = useState<string | null>(null);
  useEffect(() => {
    if (!fingerprint) return;
    let live = true;
    api
      .mediaCacheStatus(fingerprint)
      .then((s) => live && setCachedFor(s.transcript ? fingerprint : null))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [fingerprint, media?.analysis]);
  const phaseLabels: Record<JobPhase, string> = {
    prepare: t("準備音檔"),
    setup: t("準備模型"),
    // 匯入現成的逐字稿不辨識：文字照匯入的，只算每個字在音檔的哪裡
    transcribe: job?.imported ? t("對時間") : t("語音辨識"),
    normalize: t("整理逐字稿"),
  };
  const phases: JobPhase[] = job && setup.current === job.id ? ["prepare", "setup", "transcribe", "normalize"] : ["prepare", "transcribe", "normalize"];

  // 沒有真的進度可以畫的時候，寫跑了多久、大約要多久；每秒動一次才知道沒有當掉
  const [, beat] = useState(0);
  const timed = job?.phase === "transcribe" && job.pct == null;
  useEffect(() => {
    if (!timed) return;
    const timer = setInterval(() => beat((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, [timed]);

  if (!media) return null;

  if (media.analysis === "analyzing" || job) {
    const cur = job?.phase ? phases.indexOf(job.phase) : -1;
    return (
      <div className="flex-1 min-h-0 flex items-center justify-center p-6">
        <div className="w-[320px] max-w-full rounded-md border border-fg/10 bg-panel p-4 space-y-3 text-xs">
          <div className="flex items-center gap-2 text-fg/80">
            <Spinner size={14} className="text-accent" />
            <span className="truncate flex-1">{job?.step ?? t("辨識中…")}</span>
            {job?.pct != null && <span className="mono text-fg/50">{job.pct}%</span>}
          </div>
          <div className="h-1 rounded-full bg-fg/10 overflow-hidden">
            {job?.pct == null ? (
              <div className="progress-track h-full">
                <div className="progress-thumb" />
              </div>
            ) : (
              <div className="h-full bg-accent transition-[width]" style={{ width: `${Math.max(2, Math.min(100, job.pct))}%` }} />
            )}
          </div>
          {timed && job && (
            <p className="tabular-nums text-fg/60" data-testid="asr-pace">
              {paceText(job, media.probe?.duration_ms)}
            </p>
          )}
          <ol className="space-y-1">
            {phases.map((ph, i) => (
              <li key={ph} className={`flex items-center gap-2 ${i === cur ? "text-fg/90" : i < cur ? "text-fg/45" : "text-fg/30"}`}>
                <span className={`w-1.5 h-1.5 rounded-full ${i === cur ? "bg-accent" : i < cur ? "bg-success" : "bg-fg/20"}`} />
                {phaseLabels[ph]}
              </li>
            ))}
          </ol>
          {job && (
            <div className="flex justify-end">
              <Button size="sm" variant="ghost" onClick={() => cancelJob(job.id)}>
                {t("取消")}
              </Button>
            </div>
          )}
        </div>
      </div>
    );
  }

  if (media.analysis === "error") {
    return (
      <EmptyState
        compact
        icon={FileText}
        title={t("辨識失敗")}
        hint={media.error}
        className="flex-1"
        action={
          <>
            <Button size="sm" variant="primary" onClick={onAnalyze}>
              {t("重試")}
            </Button>
            <SpeechModelMenu />
          </>
        }
      />
    );
  }

  if (cachedFor === fingerprint) {
    return (
      <EmptyState
        compact
        icon={FileText}
        title={t("這一集的逐字稿已經在電腦裡")}
        hint={t("載入只要幾秒，不會重新辨識。")}
        className="flex-1"
        action={
          <>
            <Button size="sm" variant="primary" onClick={onAnalyze}>
              {t("載入逐字稿")}
            </Button>
            <Button size="sm" variant="ghost" onClick={onImport}>
              {t("換一份")}
            </Button>
          </>
        }
      />
    );
  }

  const dur = media.probe?.duration_ms ?? 0;
  const wait = waitFor(dur, model, device);
  const est = wait ? t(wait.basis === "rough" ? "（{dur} 的錄音，粗估要 {est}）" : "（{dur} 的錄音，大約要 {est}）", { dur: formatDuration(dur), est: waitText(wait.ms) }) : "";
  const missing = !!model && !model.path;
  return (
    <EmptyState
      compact
      icon={FileText}
      title={t("還沒有逐字稿")}
      hint={t("在你電腦上辨識{est}，不上傳、不需要金鑰；波形已可先聽、先手動剪。", { est })}
      className="flex-1"
      action={
        <>
          <Button size="sm" variant="primary" icon={missing ? Download : undefined} title={ready === false ? t("第一次會先裝好語音辨識，不影響你電腦上的其他程式") : undefined} onClick={onAnalyze}>
            {missing ? t("下載並辨識（{size}）", { size: sizeText(model.size_mb - model.partial_mb) }) : ready === false ? t("安裝並辨識") : t("語音辨識")}
          </Button>
          <SpeechModelMenu />
          <Button size="sm" variant="ghost" onClick={onImport} title={t("已經有這一集的字幕檔（SRT 或 VTT）就選它，不用再辨識一次")}>
            {t("我有字幕檔（SRT）")}
          </Button>
        </>
      }
    />
  );
}
