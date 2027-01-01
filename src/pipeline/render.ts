// 最後更新：2027-01-02 07:11（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：輸出失敗時工作列寫出原因，不再是 [object Object]
// 輸出：時間軸 → 混音清單 → Rust（混音、聲音處理、響度、編碼）；進度與完成由事件回報。
import { listen } from "@tauri-apps/api/event";
import type { CutRange } from "../analysis/cuts";
import type { AudioEffect } from "../analysis/effects";
import { rateKbps, type BitDepth, type Rate, type RenderFormat } from "../analysis/formats";
import { fxRegionsToOut, type FxRegion } from "../analysis/fx/regions";
import { TRUE_PEAK_DBTP } from "../analysis/loudness/compliance";
import { levelCurve, levelPlan, type UnitGain } from "../analysis/loudness/plan";
import { api, errMessage, type RenderDone, type RenderPlan, type RenderProgress } from "../api";
import { mixInputOf, sampleMain } from "../engine/input";
import { fileSafe } from "../project/format";
import { FRAMES_PER_MS, mixOf, sliceMix } from "../engine/mix";
import { t } from "../i18n";
import { useEdits } from "../store/edits";
import { newJobId, useJobs } from "../store/jobs";
import { useProject, type MediaItem } from "../store/project";
import { useSound } from "../store/sound";
import { useTranscript } from "../store/transcript";
import { channelsOf } from "../sound/live";
import { packSound } from "../sound/spec";
import { sourceMs, timelineOf } from "../tracks/current";
import { derive, span } from "../tracks/derive";
import type { Timeline, Track } from "../tracks/model";
import { toast } from "../ui";

export type { RenderFormat };

export interface RenderOptions {
  format: RenderFormat;
  outPath: string;
  /** 逐段音量平衡。 */
  leveling: boolean;
  targetLufs: number;
  /** 試聽用：總音量照現在播放的，不重新對齊。 */
  preview?: boolean;
  /** 不是使用者自己按的（做給 AI 聽的小片段）：不列在工作清單、不跳提示，改成把「怎麼取消」交出去。 */
  quiet?: (cancel: () => void) => void;
  /** 只要這幾條軌（分軌輸出）。 */
  only?: (t: Track) => boolean;
  /** 總音量直接用這個。分軌要沿用完整混音的，各軌之間的大小聲才不會變。 */
  gainDb?: number | null;
  /** 只輸出剪完之後的這一段。 */
  rangeMs?: CutRange | null;
  /** 寧可小聲也不壓縮。 */
  preserveDynamics?: boolean;
  /** 還沒套用、只是要試聽的效果。 */
  extraEffects?: AudioEffect[];
  /** 換一份時間軸來試聽。 */
  timeline?: Timeline;
  /** 無損格式的位元深度，不給是 16。 */
  bitDepth?: BitDepth;
  /** mp3、m4a 的音質，不給是標準。 */
  rate?: Rate;
}

const sep = (p: string) => (p.includes("\\") ? "\\" : "/");

function dirname(p: string): string {
  const i = Math.max(p.lastIndexOf("\\"), p.lastIndexOf("/"));
  return i >= 0 ? p.slice(0, i) : "";
}

/**
 * 成品預設放在音檔旁邊（或設定的資料夾）。
 * 有取專案名稱：檔名就是那個名字。沒取：音檔的名字加 _cut。
 * 取的名字剛好跟原始音檔同名同格式時也加 _cut —— 成品絕對不能蓋掉原始錄音。
 */
export function defaultOutPath(media: MediaItem, format: RenderFormat, outputDir: string | null, projectName?: string | null): string {
  const dir = outputDir?.trim() || dirname(media.path);
  const at = (base: string) => `${dir}${sep(dir || media.path)}${base}.${format}`;
  const named = fileSafe(projectName);
  if (named && at(named).toLowerCase() !== media.path.toLowerCase()) return at(named);
  return at(`${named ?? media.name.replace(/\.[^.]+$/, "")}_cut`);
}

/** `a.mp3` + "_clip" → `a_clip.mp3`。 */
export function withSuffix(path: string, suffix: string): string {
  const i = path.lastIndexOf(".");
  return i <= 0 ? `${path}${suffix}` : `${path.slice(0, i)}${suffix}${path.slice(i)}`;
}

export interface BuiltPlan {
  plan: RenderPlan;
  outMs: number;
  /** 逐段音量平衡算出來的增益。 */
  levels: UnitGain[];
  fxRegions: FxRegion[];
  /** 太短（不到兩端交叉的 20 毫秒）而沒有套到的效果。 */
  droppedFx: AudioEffect[];
}

export function buildRenderPlan(mediaId: string, opts: RenderOptions): BuiltPlan | null {
  const media = useProject.getState().media.find((m) => m.id === mediaId);
  if (!media?.probe) return null;
  const tl = opts.timeline ?? timelineOf(mediaId);
  const { byMedia, local: analyses } = useTranscript.getState();
  const d = derive(tl, mediaId, sourceMs(mediaId));
  const { from, to, keeps } = span(d, opts.rangeMs);
  if (to <= from) return null;

  const local = analyses[mediaId];
  const { rangeDb = 0, rideDb = 0 } = useEdits.getState().sounds[mediaId] ?? {};
  const plan = opts.leveling && local ? levelPlan(d.keeps, byMedia[mediaId]?.vad ?? [], local, rangeDb, rangeDb > 0 ? rideDb : 0) : null;
  const levels = plan?.gains ?? [];
  const mix = mixOf(tl, mixInputOf(mediaId, d), opts.only);
  const clips = from > 0 || to < d.outMs ? sliceMix(mix, from * FRAMES_PER_MS, to * FRAMES_PER_MS) : mix;
  // 這一趟沒有錄音的聲音（只輸出配樂軌）就不用處理
  const voice = clips.some((c) => !c.bed);

  const effects = voice ? [...(useEdits.getState().effects[mediaId] ?? []), ...(opts.extraEffects ?? [])] : [];
  const fx = fxRegionsToOut(effects, keeps);
  const spec = useEdits.getState().sounds[mediaId] ?? null;
  // 手動調過總音量就照他的；試聽要跟現在聽到的一樣大聲
  const gain = opts.gainDb ?? spec?.gainDb ?? (opts.preview ? useSound.getState().fits[mediaId]?.gain_db : null);

  const kbps = rateKbps(opts.format, opts.rate ?? "standard", channelsOf(mediaId));

  return {
    plan: {
      clips: sampleMain(mediaId, clips),
      ...(opts.preview ? { preview: true } : {}),
      target_lufs: opts.targetLufs,
      out_ms: to - from,
      true_peak_dbtp: (voice && spec?.ceilingDb) || TRUE_PEAK_DBTP,
      format: opts.format,
      ...(opts.bitDepth && opts.bitDepth !== 16 ? { bit_depth: opts.bitDepth } : {}),
      ...(kbps ? { kbps } : {}),
      out_path: opts.outPath,
      channels: channelsOf(mediaId),
      sound: { params: voice && spec ? packSound(spec) : [], level: voice && plan && levels.length ? levelCurve(plan, d.keeps).map((p) => ({ ms: p.ms - from, db: p.db })) : [] },
      ...(gain != null ? { gain_db: gain } : {}),
      ...(opts.preserveDynamics ? { preserve_dynamics: true } : {}),
      ...(fx.regions.length ? { fx_regions: fx.regions.map(({ out_start_ms, out_end_ms, chain }) => ({ out_start_ms, out_end_ms, chain })) } : {}),
    },
    outMs: to - from,
    levels,
    fxRegions: fx.regions,
    droppedFx: fx.dropped,
  };
}

/** 啟動輸出並等待完成（狀態列可取消）。 */
export async function runRender(mediaId: string, opts: RenderOptions, onProgress?: (p: RenderProgress) => void): Promise<RenderDone> {
  const media = useProject.getState().media.find((m) => m.id === mediaId);
  if (!media) throw new Error(t("找不到媒體"));
  const built = buildRenderPlan(mediaId, opts);
  if (!built?.plan.clips.length) throw new Error(t("沒有可以輸出的聲音"));
  const jobs = opts.quiet ? { upsert: () => {} } : useJobs.getState();
  opts.quiet?.(() => void api.renderCancel(jobId).catch(() => {}));
  const jobId = newJobId();
  jobs.upsert({ id: jobId, kind: "render", mediaId, step: t("剪接"), pct: 0, status: "running", message: opts.outPath, cancel: () => void api.renderCancel(jobId) });
  const STAGE: Record<RenderProgress["stage"], string> = { cut: t("混音"), fx: t("範圍濾波"), measure: t("量測響度"), encode: t("編碼") };
  const WEIGHT: Record<RenderProgress["stage"], [number, number]> = { cut: [0, 30], fx: [30, 40], measure: [40, 55], encode: [55, 100] };
  // 監聽器必須先掛好再啟動（失敗很快時 render-done 會早於監聽器註冊）
  let resolveDone: (r: RenderDone) => void = () => {};
  const done = new Promise<RenderDone>((resolve) => (resolveDone = resolve));
  const unProg = await listen<RenderProgress>("render-progress", (ev) => {
    if (ev.payload.job_id !== jobId) return;
    const [a, b] = WEIGHT[ev.payload.stage];
    jobs.upsert({ id: jobId, step: STAGE[ev.payload.stage], pct: Math.round(a + ((b - a) * ev.payload.pct) / 100) });
    onProgress?.(ev.payload);
  });
  const unDone = await listen<RenderDone>("render-done", (ev) => {
    if (ev.payload.job_id === jobId) resolveDone(ev.payload);
  });
  void api.clientLog(`[render] start job=${jobId} clips=${built.plan.clips.length} out=${opts.outPath}`).catch(() => {});
  try {
    await api.renderStart(jobId, built.plan);
  } catch (e) {
    unProg();
    unDone();
    jobs.upsert({ id: jobId, status: "error", step: t("失敗"), error: errMessage(e), endedAt: Date.now() });
    throw e;
  }
  const r = await done;
  unProg();
  unDone();
  void api.clientLog(`[render] done ok=${r.ok} err=${r.error ?? ""} lufs=${r.output_lufs ?? ""}`).catch(() => {});
  if (r.ok) {
    if (r.dropped?.length && !opts.quiet) toast.info(t("這個格式寫不進：{items}（成品裡沒有）", { items: r.dropped.join("、") }));
    if (built.droppedFx.length && !opts.quiet) toast.info(t("有 {n} 段效果太短（不到 20 ms）沒有套用", { n: built.droppedFx.length }));
    jobs.upsert({ id: jobId, status: "done", step: t("完成"), pct: 100, message: `${r.out_path ?? ""} · ${r.output_lufs?.toFixed(1) ?? "?"} LUFS`, endedAt: Date.now() });
  } else if (r.error === "已取消") {
    jobs.upsert({ id: jobId, status: "canceled", step: t("已取消"), endedAt: Date.now() });
  } else {
    jobs.upsert({ id: jobId, status: "error", step: t("失敗"), error: r.error ?? t("未知錯誤"), endedAt: Date.now() });
  }
  return r;
}
