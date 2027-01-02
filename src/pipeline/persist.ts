// 最後更新：2027-01-02 17:43（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：寫明為什麼 2 秒存一次
// 專案檔 ↔ 執行期 store 的橋：存檔時把剪輯寫進 analysis[mediaId]；載入時還原。
import type { AudioEffect } from "../analysis/effects";
import type { NoisePrint } from "../analysis/levels";
import { normalizeOutline, transcriptKey, type Outline } from "../analysis/outline";
import type { Marker, Transcript } from "../analysis/types";
import type { MediaAnalysisV1 } from "../project/format";
import { hasLegacyEdits, isRangeEffect, migrate, type Legacy } from "../project/legacy";
import { emptyReport, sanitizeEffects, sanitizeMarkers, sanitizeNoisePrint, sanitizeSections, sanitizeTimeline } from "../project/sanitize";
import { sanitizeJournal, type Journal } from "../journal/model";
import { journalOf, useJournal } from "../journal/store";
import { useEdits } from "../store/edits";
import { bringBack } from "../store/history";
import { useNoisePrint } from "../store/noisePrint";
import { freeOutlineOf, outlineOf, useOutline } from "../store/outline";
import { useProject } from "../store/project";
import { storedPublish, usePublish, type PublishState } from "../store/shownotes";
import { useTranscript } from "../store/transcript";
import { savedSound, type SoundSpec } from "../sound/spec";
import { readStems, type Stems } from "../stems/model";
import type { Timeline } from "../tracks/model";
import type { Section } from "../tracks/sections";

export interface StoredAnalysis extends MediaAnalysisV1, Legacy {
  transcript?: Transcript;
  /** 軌道與片段。沒有 = 還沒剪過。 */
  timeline?: Timeline;
  effects?: AudioEffect[];
  markers?: Marker[];
  /** 塗了顏色的章節。 */
  sections?: Section[];
  /** 聲音面板的設定。 */
  sound?: SoundSpec;
  /** 分軌（每支麥克風各一條）。 */
  stems?: Stems;
  /** 舊版的修聲設定；讀檔時搬進 sound。 */
  cleanup?: unknown;
  /** 噪音樣本（量測值，不進 undo）。 */
  noisePrint?: NoisePrint;
  /** AI 分好的章節（不進 undo）。 */
  outline?: Outline;
  /** 塗了顏色之後另外留著的「AI 自己分的」那一份。 */
  outlineFree?: Outline;
  /** 上架台：填的補充資料與寫好的文案（不進 undo）。 */
  publish?: PublishState;
  transcribedAt?: string;
  /** 剪輯紀錄：每一刀怎麼剪的（不進 undo；整理成剪輯經驗時用）。 */
  journal?: Journal;
  /** 換成軌道之前的剪輯，原樣留著；讀檔時只有 timeline 不見了才用。 */
  v1?: Legacy;
}

const LEGACY_KEYS = ["candidates", "decisions", "splits", "pastes", "overlays", "speakers"] as const;

/** 存檔前：把 store 內的逐字稿與剪輯寫回 analysis 記錄。 */
export function enrichAnalysis(analysis: Record<string, MediaAnalysisV1>): Record<string, MediaAnalysisV1> {
  const ts = useTranscript.getState();
  const d = useEdits.getState();
  const prints = useNoisePrint.getState().byMedia;
  const out: Record<string, MediaAnalysisV1> = { ...analysis };
  const ids = new Set([analysis, ts.byMedia, d.timelines, d.effects, d.markers, d.sections, d.sounds, d.stems, prints, usePublish.getState().byMedia, useJournal.getState().byMedia].flatMap((x) => Object.keys(x)));
  for (const id of ids) {
    const rec: StoredAnalysis = { ...(analysis[id] as StoredAnalysis | undefined) };
    // 還沒開過的檔案 store 裡什麼都沒有：檔案裡原有的照留，不能當成「被清空了」
    const loaded = id in d.effects;
    const put = <K extends keyof StoredAnalysis>(key: K, v: StoredAnalysis[K] | null | undefined) => {
      if (v && !(Array.isArray(v) && !v.length)) rec[key] = v;
      else if (loaded) delete rec[key];
    };
    if (ts.byMedia[id]) rec.transcript = ts.byMedia[id];
    if (loaded) {
      if (hasLegacyEdits(rec) && !rec.v1) {
        const effects = Array.isArray(rec.effects) ? rec.effects.filter((e) => !isRangeEffect(e)) : [];
        rec.v1 = Object.fromEntries([...LEGACY_KEYS.map((k) => [k, (rec as Record<string, unknown>)[k]]), ["effects", effects]].filter(([, v]) => v !== undefined));
      }
      for (const k of LEGACY_KEYS) delete (rec as Record<string, unknown>)[k];
      put("timeline", d.timelines[id]);
      put("effects", d.effects[id]);
    }
    put("markers", d.markers[id]);
    put("sections", d.sections[id]);
    put("sound", d.sounds[id]);
    put("stems", d.stems[id]);
    if (loaded) delete rec.cleanup;
    put("noisePrint", prints[id]);
    put("outline", outlineOf(id));
    put("outlineFree", freeOutlineOf(id));
    put("publish", storedPublish(id));
    put("journal", journalOf(id));
    if (Object.keys(rec).length) out[id] = rec;
    else delete out[id];
  }
  return out;
}

/** 載入後：analysis 記錄 → store（不記復原）。每一類都先驗過，壞掉的條目略過。 */
export function restoreEdits(mediaId: string, rec: StoredAnalysis | undefined): void {
  const r = emptyReport();
  useNoisePrint.getState().load(mediaId, sanitizeNoisePrint(rec?.noisePrint, r) ?? null);
  useOutline.getState().load(mediaId, storedOutline(rec, rec?.outline), storedOutline(rec, rec?.outlineFree));
  usePublish.getState().load(mediaId, rec?.publish);
  useJournal.getState().load(mediaId, sanitizeJournal(rec?.journal));
  const effects = sanitizeEffects(rec?.effects, r);
  const legacy = rec?.v1 ?? rec;
  const durationMs = useProject.getState().media.find((m) => m.id === mediaId)?.probe?.duration_ms ?? rec?.transcript?.durationMs ?? 0;
  const timeline =
    sanitizeTimeline(rec?.timeline, r) ?? (legacy && durationMs && hasLegacyEdits(legacy) ? migrate({ ...legacy, effects: sanitizeEffects(legacy.effects, r) }, mediaId, durationMs, rec?.transcript?.words ?? []) : null);
  useEdits.getState().load(mediaId, { timeline, effects: effects.filter(isRangeEffect), markers: sanitizeMarkers(rec?.markers, r), sections: sanitizeSections(rec?.sections, r), sound: savedSound(rec?.sound, rec?.cleanup), stems: readStems(rec?.stems, (id) => useProject.getState().media.some((m) => m.id === id)) });
  void bringBack(mediaId, rec && { timeline: rec.timeline ?? null, effects: rec.effects, markers: rec.markers, sections: rec.sections, sound: rec.sound ?? null, stems: rec.stems ?? null });
  // 靜靜地少東西比壞掉更難查，所以要留下痕跡
  if (r.total > 0) console.warn("[project] 專案檔有壞掉的欄位，已略過：", r.dropped);
}

/** 存著的章節：照同一套規則重排一次，壞掉的條目自然會被丟掉；不是這份逐字稿的不用。 */
function storedOutline(rec: StoredAnalysis | undefined, o: Outline | undefined): Outline | null {
  const tr = rec?.transcript;
  if (!o || !Array.isArray(tr?.sentences) || o.transcript !== transcriptKey(tr)) return null;
  return normalizeOutline(o, tr, { madeAt: typeof o.madeAt === "string" ? o.madeAt : undefined, basis: typeof o.basis === "string" ? o.basis : undefined });
}

/**
 * 自動儲存：等 2 秒是把連著改的合成一次：每次都要把整份專案（兩小時約 3.5 MB）寫進硬碟。
 * 專案已有路徑且改過 → 2 秒後靜靜存檔（含逐字稿、剪輯、上架文案）。回傳拆除函式。
 */
export function installAutosave(): () => void {
  let timer: number | undefined;
  const un = useProject.subscribe((s, prev) => {
    if (!s.dirty || !s.path || (s.dirty === prev.dirty && s.path === prev.path)) return;
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      const st = useProject.getState();
      if (st.dirty && st.path) void st.saveTo(st.path, enrichAnalysis).catch(() => {});
    }, 2000);
  });
  return () => {
    un();
    window.clearTimeout(timer);
  };
}
