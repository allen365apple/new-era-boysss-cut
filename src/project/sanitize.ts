// 最後更新：2027-01-02 13:52（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：接上的錄音帶來的中場配樂，重開專案也留著它的空白
// 專案檔裡 `analysis` 那一段的防禦性解析。
//
// 專案檔會在機器之間複製、被手改、被不同版本寫過。壞掉的時間進了 store，會變成 NaN 一路傳到
// 時間軸和輸出，看起來像波形壞了。這裡把壞掉的條目丟掉並記下數量，不因為一筆壞資料就打不開整個專案。

import { ALL_EFFECT_KINDS, FADE_SHAPES, type AudioEffect, type EffectKind, type FadeShape } from "../analysis/effects";
import type { NoisePrint } from "../analysis/levels";
import type { Marker } from "../analysis/types";
import { clipId, sectionId, trackId, type Clip, type Removed, type Timeline, type Track } from "../tracks/model";
import { tidy } from "../tracks/ops";
import type { Section } from "../tracks/sections";

const EFFECT_KINDS: readonly EffectKind[] = ALL_EFFECT_KINDS;

function rec(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}
function fin(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}
function str(v: unknown): v is string {
  return typeof v === "string" && v.length > 0;
}
/** 時間區間：兩端都要是有限數，而且結尾要在起點之後。 */
function span(o: Record<string, unknown>, a = "startMs", b = "endMs"): boolean {
  return fin(o[a]) && fin(o[b]) && (o[b] as number) > (o[a] as number);
}

export interface SanitizeReport {
  /** 每一類丟掉幾筆。全 0 表示這份檔案是乾淨的。 */
  dropped: Record<string, number>;
  total: number;
}

export function emptyReport(): SanitizeReport {
  return { dropped: {}, total: 0 };
}

function drop(r: SanitizeReport, key: string, n = 1): void {
  if (n <= 0) return;
  r.dropped[key] = (r.dropped[key] ?? 0) + n;
  r.total += n;
}

export function sanitizeEffects(v: unknown, r: SanitizeReport): AudioEffect[] {
  if (!Array.isArray(v)) {
    drop(r, "effects", v == null ? 0 : 1);
    return [];
  }
  const out: AudioEffect[] = [];
  for (const x of v) {
    const o = rec(x);
    if (!o || !str(o.id) || !EFFECT_KINDS.includes(o.kind as EffectKind) || !span(o)) {
      drop(r, "effects");
      continue;
    }
    // gain 的 db 壞掉就當 0（靜靜套一個 NaN 增益會讓整段變成無聲）
    const e: AudioEffect = { ...(x as AudioEffect), db: fin(o.db) ? (o.db as number) : undefined };
    if (o.shape !== undefined) e.shape = FADE_SHAPES.includes(o.shape as FadeShape) ? (o.shape as FadeShape) : undefined;
    if (o.params !== undefined) {
      const src = rec(o.params);
      const clean: Record<string, number> = {};
      if (src) for (const [k, v] of Object.entries(src)) if (fin(v)) clean[k] = v as number;
      e.params = Object.keys(clean).length ? clean : undefined;
    }
    out.push(e);
  }
  return out;
}

export function sanitizeMarkers(v: unknown, r: SanitizeReport): Marker[] {
  if (!Array.isArray(v)) {
    drop(r, "markers", v == null ? 0 : 1);
    return [];
  }
  const out: Marker[] = [];
  for (const x of v) {
    const o = rec(x);
    if (!o || !str(o.id) || !fin(o.ms) || (o.ms as number) < 0) {
      drop(r, "markers");
      continue;
    }
    out.push({
      id: o.id,
      ms: Math.round(o.ms),
      title: typeof o.title === "string" ? o.title : "",
      ...(str(o.note) ? { note: o.note } : {}),
      ...(Number.isInteger(o.color) && (o.color as number) >= 0 ? { color: o.color as number } : {}),
    });
  }
  return out.sort((a, b) => a.ms - b.ms);
}

/** 章節：依時間排、互不重疊。疊到前一個的從前一個的結尾開始算。 */
export function sanitizeSections(v: unknown, r: SanitizeReport): Section[] {
  if (!Array.isArray(v)) {
    drop(r, "sections", v == null ? 0 : 1);
    return [];
  }
  const list = v.map(rec).filter((o): o is Record<string, unknown> => !!o && span(o) && (o.startMs as number) >= 0);
  const out: Section[] = [];
  const seen = new Set<string>();
  for (const o of list.sort((a, b) => (a.startMs as number) - (b.startMs as number))) {
    const startMs = Math.max(Math.round(o.startMs as number), out[out.length - 1]?.endMs ?? 0);
    const endMs = Math.round(o.endMs as number);
    if (endMs <= startMs) continue;
    const id = str(o.id) && !seen.has(o.id) ? o.id : sectionId();
    seen.add(id);
    out.push({ id, startMs, endMs, color: Number.isInteger(o.color) && (o.color as number) >= 0 ? (o.color as number) : 0, title: typeof o.title === "string" ? o.title : "" });
  }
  drop(r, "sections", v.length - out.length);
  return out;
}

/** 時間軸：每一段都要指得到來源、時間是整數；少了主軌就補一條。整份看不懂回 undefined。 */
export function sanitizeTimeline(v: unknown, r: SanitizeReport): Timeline | undefined {
  if (v == null) return undefined;
  const o = rec(v);
  if (!o || !Array.isArray(o.tracks)) {
    drop(r, "timeline");
    return undefined;
  }
  const seen = new Set<string>();
  const id = (x: unknown, make: () => string) => {
    const k = str(x) && !seen.has(x) ? x : make();
    seen.add(k);
    return k;
  };
  /** 一鍵加的開頭／中場配樂跟著哪個接點。壞掉的就當普通的配樂。 */
  const cueIn = (x: unknown): Pick<Clip, "cue"> => {
    const q = rec(x);
    if (!q || (q.kind !== "opening" && q.kind !== "break") || !fin(q.leadMs)) return {};
    const fade = (v: unknown, key: "out" | "in") => {
      const f = rec(v);
      return f && str(f.id) && fin(f.ms) && f.ms > 0 ? { [key]: { id: f.id, ms: Math.round(f.ms) } } : {};
    };
    const gap = str(q.next) && fin(q.gapMs) && q.gapMs >= 0 ? { next: q.next, gapMs: Math.round(q.gapMs), ...(q.cut === true ? { cut: true as const } : {}), ...(q.extra === true ? { extra: true as const } : {}) } : {};
    return { cue: { kind: q.kind, leadMs: Math.round(q.leadMs), ...gap, ...fade(q.out, "out"), ...fade(q.in, "in") } };
  };
  const clip = (x: unknown): Clip | null => {
    const c = rec(x);
    if (!c || !str(c.mediaId) || !fin(c.startMs) || c.startMs < 0 || !span(c, "inMs", "outMs") || (c.inMs as number) < 0) return null;
    const len = (n: unknown, key: string) => (fin(n) && n > 0 ? { [key]: Math.round(n) } : {});
    const join = rec(c.join);
    const base = rec(join?.base);
    const xf = rec(c.xfade);
    const xfade = xf && str(xf.src) && fin(xf.out) && fin(xf.in) && fin(xf.ms) && xf.ms >= 0 ? { src: xf.src, out: Math.round(xf.out), in: Math.round(xf.in), ms: Math.round(xf.ms) } : null;
    return {
      id: id(c.id, clipId),
      mediaId: c.mediaId,
      inMs: Math.round(c.inMs as number),
      outMs: Math.round(c.outMs as number),
      startMs: Math.round(c.startMs),
      ...(str(c.name) ? { name: c.name } : {}),
      ...(Number.isInteger(c.color) && (c.color as number) >= 0 ? { color: c.color as number } : {}),
      ...(fin(c.gainDb) && c.gainDb ? { gainDb: c.gainDb } : {}),
      ...len(c.fadeInMs, "fadeInMs"),
      ...len(c.fadeOutMs, "fadeOutMs"),
      ...(c.muted === true ? { muted: true } : {}),
      ...(base && span(base) ? { join: { base: { startMs: base.startMs as number, endMs: base.endMs as number }, reason: typeof join?.reason === "string" ? join.reason : "", ...(join?.hand === true ? { hand: true as const } : {}) } } : {}),
      ...(xfade ? { xfade } : {}),
      ...cueIn(c.cue),
    };
  };
  const tracks: Track[] = [];
  for (const x of o.tracks) {
    const t = rec(x);
    if (!t || !Array.isArray(t.clips)) {
      drop(r, "tracks");
      continue;
    }
    const clips = t.clips.map(clip).filter((c): c is Clip => !!c);
    drop(r, "clips", t.clips.length - clips.length);
    const main = t.kind === "main" && !tracks.some((y) => y.kind === "main");
    const track: Track = {
      id: id(t.id, trackId),
      kind: main ? "main" : t.kind === "voice" ? "voice" : "audio",
      ...(str(t.name) ? { name: t.name } : {}),
      ...(t.muted === true ? { muted: true } : {}),
      ...(t.locked === true ? { locked: true } : {}),
      ...(t.duck === true ? { duck: true } : {}),
      ...(fin(t.gainDb) && t.gainDb ? { gainDb: t.gainDb } : {}),
      clips,
    };
    if (main) tracks.unshift(track);
    else tracks.push(track);
  }
  if (tracks[0]?.kind !== "main") tracks.unshift({ id: id("main", trackId), kind: "main", clips: [] });
  // 錄音區一定在音效配樂上面
  const zones = [...tracks.filter((x) => x.kind !== "audio"), ...tracks.filter((x) => x.kind === "audio")];
  const removed = (Array.isArray(o.removed) ? o.removed : []).flatMap((x): Removed[] => {
    const e = rec(x);
    if (!e || !span(e) || !Array.isArray(e.clips)) return [];
    // 剪掉的那幾段編號本來就會跟留著的一樣（同一段切開的），不能當成重複拿去換號
    seen.clear();
    const clips = e.clips.map(clip).filter((c): c is Clip => !!c);
    const splits = (Array.isArray(e.splits) ? e.splits : []).filter(fin);
    return clips.length ? [{ startMs: e.startMs as number, endMs: e.endMs as number, clips, splits }] : [];
  });
  return tidy({ autoJoin: o.autoJoin !== false, tracks: zones, ...(removed.length ? { removed } : {}) });
}

export function sanitizeNoisePrint(v: unknown, r: SanitizeReport): NoisePrint | undefined {
  if (v == null) return undefined;
  const o = rec(v);
  if (!o || !fin(o.startMs) || !fin(o.endMs) || !fin(o.floorDb)) {
    drop(r, "noisePrint");
    return undefined;
  }
  return { startMs: o.startMs as number, endMs: o.endMs as number, floorDb: o.floorDb as number, at: fin(o.at) ? (o.at as number) : 0 };
}
