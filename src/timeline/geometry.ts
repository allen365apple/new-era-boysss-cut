// 最後更新：2027-01-02 14:49（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：分軌每一條最矮多高：放得下兩行
// 時間軸的版面：每條軌在哪裡、滑鼠指著什麼、磁吸貼到哪。純函式。
import type { CutRange } from "../analysis/cuts";
import { seamOf } from "../engine/mix";
import { clipAtMs, endOf, gapAtMs, lastStartingBy, lenOf, type Clip, type Timeline, type Track } from "../tracks/model";
import { audioFrom, type Zone } from "../tracks/zones";

export const RULER_H = 20;
/** 錄音區和音效區中間的縫。 */
export const ZONE_GAP = 6;
export const CAPTION_H = 26;
/** 章節名條，有塗顏色才出現。 */
export const STRIP_H = 19;
const AUDIO_H = 58;
export const MIN_ROW_H = 34;
export const MAX_ROW_H = 260;
const MAIN_MIN_H = 72;
/** 主錄音有分軌時，每一條至少這麼高（放得下兩行：名字；S、M、鎖和音量）。 */
export const LANE_MIN_H = 32;
/** 每條分軌想佔多高，數字當比例用（全部一樣 = 平分）；0 = 收起來，不佔位置。 */
export type LaneSizes = readonly number[];
/** 主軌最矮多矮：有分軌就照條數算，收起來的不算。 */
export const mainMinH = (sizes: LaneSizes): number => Math.max(MAIN_MIN_H, sizes.filter((v) => v > 0).length * LANE_MIN_H + 3);
/** 最下面留一點空：從這裡拉出框選，片段拖過去就多一條軌。 */
const FOOT_H = 18;
/** 拖素材的時候，每一區下面空出來的那一格。跟最矮的軌一樣高：預覽的新軌就長在格子裡，拖的時候畫面不會跳。 */
const SLOT_H = MIN_ROW_H;

export interface Row {
  id: string;
  top: number;
  h: number;
}

export interface Span {
  top: number;
  h: number;
}

export interface Layout {
  rows: Row[];
  /** 兩區各從哪裡到哪裡（空的那一格、最下面留的空都算進去）。 */
  zones: Record<Zone, Span>;
  /** 拖素材的時候，放進去就多開一軌的那一格；新的軌已經長出來就沒有。 */
  slots: Partial<Record<Zone, Span>>;
  height: number;
}

/** 其他軌照設定的高度，主軌吃剩下的。放不下就往下長，用捲的。fresh：正在拖素材，多開一軌的話編號是它。 */
export function layoutRows(tracks: readonly Track[], boxH: number, heights: Readonly<Record<string, number>>, mainMin = MAIN_MIN_H, fresh?: string): Layout {
  const hs = tracks.map((t) => Math.min(MAX_ROW_H, Math.max(MIN_ROW_H, t.id === fresh ? SLOT_H : (heights[t.id] ?? AUDIO_H))));
  const line = audioFrom({ tracks });
  const grown = fresh ? tracks.find((t) => t.id === fresh) : undefined;
  const slot = { voice: fresh && grown?.kind !== "voice" ? SLOT_H : 0, audio: fresh && grown?.kind !== "audio" ? SLOT_H : 0 };
  // 一條音軌都沒有也留一格的高度，「音效」和它的「＋」才有地方放
  const foot = (line === tracks.length && !slot.audio ? SLOT_H : slot.audio) + FOOT_H;
  hs[0] = Math.max(mainMin, boxH - foot - slot.voice - ZONE_GAP - hs.slice(1).reduce((s, h) => s + h, 0));
  const voiceH = hs.slice(0, line).reduce((s, h) => s + h, 0);
  const from = voiceH + slot.voice + ZONE_GAP;
  let top = 0;
  const rows = tracks.map((t, i) => {
    if (i === line) top = from;
    const row = { id: t.id, top, h: hs[i] };
    top += hs[i];
    return row;
  });
  const end = Math.max(top, from);
  return {
    rows,
    zones: { voice: { top: 0, h: voiceH + slot.voice }, audio: { top: from, h: end + foot - from } },
    slots: { ...(slot.voice ? { voice: { top: voiceH, h: SLOT_H } } : {}), ...(slot.audio ? { audio: { top: end, h: SLOT_H } } : {}) },
    height: end + foot,
  };
}

/** 分隔線上下這麼近就抓得到。 */
export const DIVIDER_PX = 4;

/** y 在哪條軌下面的分隔線上。最後一條的下緣不算，那裡沒有東西可以換高度。 */
export function dividerAt(rows: readonly Row[], y: number): number | null {
  const i = rows.slice(0, -1).findIndex((r) => Math.abs(y - r.top - r.h) <= DIVIDER_PX);
  return i < 0 ? null : i;
}

/**
 * 第 i 條下面的分隔線拉了 dy，哪一條要變多高。rows 是剛按下去時的樣子，over 是軌道多到要捲。
 * 主軌吃剩下的高度，所以平常改下面那一條，分隔線才會跟著滑鼠走；要捲的時候主軌已經最矮，改上面那一條。
 */
export function pullDivider(rows: readonly Row[], i: number, dy: number, over: boolean, mainMin = MAIN_MIN_H): { id: string; h: number } {
  const up = over && i > 0;
  const row = rows[up ? i : i + 1];
  const max = up ? MAX_ROW_H : Math.min(MAX_ROW_H, row.h + rows[0].h - mainMin);
  return { id: row.id, h: Math.min(max, Math.max(MIN_ROW_H, row.h + (up ? dy : -dy))) };
}

/** y 在第幾條軌。上面是 -1，下面是軌數；在兩區中間的縫算它下面那一條。 */
export function rowAt(rows: readonly Row[], y: number): number {
  if (y < 0) return -1;
  const i = rows.findIndex((r) => y < r.top + r.h);
  return i < 0 ? rows.length : i;
}

/** 滑鼠抓著片段的哪裡。roll 是跟下一段的接縫。 */
export type Grip = "head" | "tail" | "roll" | "fadeIn" | "fadeOut";

export interface Hit {
  row: number;
  track: Track | null;
  clip: Clip | null;
  grip: Grip | null;
  gap: CutRange | null;
  /** 指著接點上那個交叉淡化的記號。edge：指著它的左緣或右緣（拉長拉短）。 */
  seam?: SeamHit;
}

export interface SeamHit {
  left: Clip;
  right: Clip;
  edge: "l" | "r" | null;
}

/** 片段最上面留這麼高給接縫本身（修剪、滾動剪輯點），片段的名字也寫在這一條。 */
const SEAM_GRIP_H = 16;

/**
 * 交叉淡化的記號在這條軌的哪個高度（從軌道上緣算）。從名字那一條底下一路蓋到片段的底：
 * 有分軌的片段每一條都蓋到，不會看起來像只加在最下面那一條。矮的軌道蓋下面六成，上面還抓得到接縫。
 */
export function seamBand(rowH: number): { y: number; h: number } {
  if (rowH >= SEAM_GRIP_H * 3) return { y: SEAM_GRIP_H, h: rowH - 3 - SEAM_GRIP_H };
  const h = Math.max(8, Math.floor(rowH * 0.6));
  return { y: rowH - 3 - h, h };
}

/** 再短也畫這麼寬，才看得到、點得到。 */
export const SEAM_MIN_PX = 12;
const SEAM_EDGE_PX = 5;

/** 淡化的正中間在 midMs、總長 fadeMs 的記號，左右緣在哪（px，從時間軸開頭算）。 */
export function seamSpan(midMs: number, fadeMs: number, pxPerMs: number): { l: number; r: number } {
  const half = Math.max(fadeMs * pxPerMs, SEAM_MIN_PX) / 2;
  return { l: midMs * pxPerMs - half, r: midMs * pxPerMs + half };
}

/**
 * 接點上交叉淡化記號的左右緣（px，從時間軸開頭算）。人自己加的、兩段疊出來的都有，是同一種東西；
 * 剪接點本來那一點點防爆音的淡化沒有。畫的和點的用同一個，看不到的就點不到。
 */
export function seamBox(a: Clip, b: Clip, pxPerMs: number, lengthOf: (mediaId: string) => number): { l: number; r: number } | null {
  if (a.muted || b.muted) return null;
  const lap = endOf(a) - b.startMs;
  if (lap > 0) return seamSpan(b.startMs + lap / 2, lap, pxPerMs);
  const join = seamOf(a, b, lengthOf);
  return join?.own ? seamSpan(b.startMs, join.fadeMs, pxPerMs) : null;
}

/**
 * 這條軌上離 ms 最近、前後兩段真的接在一起、而且 ok 的接點；回接點後面那一段。
 * 最近的也離 tolMs 以上就沒有。
 */
export function joinNear(track: Track, ms: number, tolMs: number, ok: (left: Clip, right: Clip) => boolean = () => true): Clip | null {
  let best: Clip | null = null;
  for (let i = 1; i < track.clips.length; i++) {
    const [a, b] = [track.clips[i - 1], track.clips[i]];
    const far = Math.abs(b.startMs - ms);
    if (Math.abs(endOf(a) - b.startMs) >= 1 || far > tolMs || !ok(a, b)) continue;
    if (!best || far < Math.abs(best.startMs - ms)) best = b;
  }
  return best;
}

/** 片段畫在軌道那一列裡：上面留 1px、總共少 3px（draw.ts 的 drawClip 是同一組數字）。 */
const CLIP_TOP = 1;
const CLIP_TRIM = 3;

/** 把 total 照 want 的比例分；分到比最矮還矮的補到最矮，其餘的再分剩下的。連最矮都放不下就平分。 */
function share(total: number, want: readonly number[]): number[] {
  if (total < want.length * LANE_MIN_H) return want.map(() => Math.max(0, total) / want.length);
  const hs = want.map(() => LANE_MIN_H);
  let free = want.map((_, i) => i);
  let rest = total;
  for (;;) {
    const sum = free.reduce((s, i) => s + want[i], 0);
    const small = free.filter((i) => (rest * want[i]) / sum < LANE_MIN_H);
    if (!small.length) {
      for (const i of free) hs[i] = (rest * want[i]) / sum;
      return hs;
    }
    rest -= small.length * LANE_MIN_H;
    free = free.filter((i) => !small.includes(i));
    if (!free.length) return hs;
  }
}

/**
 * 有分軌的片段裡，每一條佔那一列的哪一段高度（y 從那一列的頂端算）。左邊的名字、右邊的波形、點擊判定都用這一份。
 * 收起來的高度是 0，開著的照比例分。
 */
export function laneBands(rowH: number, sizes: LaneSizes): { y: number; h: number }[] {
  const open = sizes.flatMap((v, i) => (v > 0 ? [i] : []));
  const hs = share(rowH - CLIP_TRIM, open.map((i) => sizes[i]));
  let y = CLIP_TOP;
  return sizes.map((_, i) => {
    const h = open.includes(i) ? hs[open.indexOf(i)] : 0;
    const band = { y, h };
    y += h;
    return band;
  });
}

/** 有分軌的片段裡，y（從那一列的頂端算）落在第幾條。貼著上下邊緣的算最近的那一條；沒有分軌回 null。 */
export function laneAt(rowH: number, sizes: LaneSizes, y: number): number | null {
  if (rowH <= CLIP_TRIM) return null;
  const open = laneBands(rowH, sizes).flatMap((b, i) => (b.h > 0 ? [{ i, end: b.y + b.h }] : []));
  return (open.find((b) => y < b.end) ?? open[open.length - 1])?.i ?? null;
}

/**
 * 記下來的高度（照分軌的編號）排成跟 ids 一樣的順序。沒記過的（新加的麥克風）拿其他條的平均，不會一加進來就特別扁。
 * folded：只留第一條（混音），其他的都收起來。
 */
export function laneSizes(ids: readonly string[], saved: Readonly<Record<string, number>> | undefined, folded = false): number[] {
  const known = ids.flatMap((id) => (saved && saved[id] > 0 ? [saved[id]] : []));
  const mean = known.length ? known.reduce((s, v) => s + v, 0) / known.length : 1;
  return ids.map((id, i) => (folded && i ? 0 : saved && saved[id] > 0 ? saved[id] : mean));
}

/**
 * 第 i 條分軌下面那條線拉了 dy：這一條變高（矮），它下面的全部一起讓（分）出來，照原本的比例；上面的不動。
 * 所以拉混音下面那條線，就是混音變大、所有麥克風一起變小。sizes 是剛按下去時的樣子；回每一條現在幾 px，當比例存。
 */
export function pullLane(rowH: number, sizes: LaneSizes, i: number, dy: number): number[] {
  const now = laneBands(rowH, sizes).map((b) => b.h);
  const below = now.slice(i + 1);
  const total = now.slice(i).reduce((s, h) => s + h, 0);
  const max = total - below.length * LANE_MIN_H;
  if (!below.length || max < LANE_MIN_H) return now;
  const h = Math.min(max, Math.max(LANE_MIN_H, now[i] + dy));
  return [...now.slice(0, i), h, ...share(total - h, below)];
}

const ROLL_PX = 3;
const TRIM_PX = 10;
/** 邊緣外面這麼近也算抓到。 */
const OUTSIDE_PX = 4;
const DOT_PX = 8;
/** 淡化圓點離軌道上緣多遠（在淡化那條斜線的上端）；太窄的片段不放。 */
export const DOT_Y = 9;
const DOT_MIN_W = 40;

/** 淡化圓點的位置（px，從片段左邊算）。放不下就沒有。 */
export function fadeDots(c: Clip, pxPerMs: number): { in: number; out: number } | null {
  const w = lenOf(c) * pxPerMs;
  if (w < DOT_MIN_W) return null;
  const side = DOT_PX + 2;
  return { in: Math.min(w - side, Math.max(side, (c.fadeInMs ?? 0) * pxPerMs)), out: Math.max(side, Math.min(w - side, w - (c.fadeOutMs ?? 0) * pxPerMs)) };
}

/** 拆開來修分軌時，寬的記號中間留這麼寬給它自己。 */
const SEAM_CORE_PX = 40;

/**
 * 分軌拆開來修的時候，(ms) 這裡是不是該讓給底下的分軌：放大之後記號可能蓋掉半個畫面，
 * 只有兩邊和正中間算記號，其他地方照樣選得到那一條。
 */
export function seamYields(h: SeamHit, ms: number, pxPerMs: number, lengthOf: (mediaId: string) => number): boolean {
  const box = h.edge ? null : seamBox(h.left, h.right, pxPerMs, lengthOf);
  return !!box && Math.abs(ms * pxPerMs - (box.l + box.r) / 2) > SEAM_CORE_PX / 2;
}

/** 滑鼠在 (ms, y) 指著什麼。solo 是單獨選著的那一段，只有它有淡化圓點。 */
export function hitAt(tl: Timeline, rows: readonly Row[], ms: number, y: number, pxPerMs: number, solo: string | null, lengthOf?: (mediaId: string) => number): Hit {
  const at = rowAt(rows, y);
  // 兩區中間的縫裡什麼都沒有
  const row = rows[at] && y < rows[at].top ? -1 : at;
  const track = tl.tracks[row] ?? null;
  const none: Hit = { row, track, clip: null, grip: null, gap: null };
  if (!track) return none;
  const { clips } = track;
  const clip = clipAtMs(track, ms);
  if (track.locked) return { ...none, clip, gap: clip ? null : gapAtMs(track, ms) };

  const picked = solo ? clips.find((c) => c.id === solo) : undefined;
  const dots = picked && fadeDots(picked, pxPerMs);
  if (picked && dots && y - rows[row].top <= DOT_Y + DOT_PX) {
    const x = (ms - picked.startMs) * pxPerMs;
    const [a, b] = [Math.abs(x - dots.in), Math.abs(x - dots.out)];
    // 圓點和片段的邊緣靠在一起，近的算數：上面這一條也要能修剪
    const edge = Math.min(Math.abs(x), Math.abs(lenOf(picked) * pxPerMs - x));
    if (Math.min(a, b) <= Math.min(DOT_PX, edge)) return { ...none, clip: picked, grip: a <= b ? "fadeIn" : "fadeOut" };
  }

  // 附近所有的邊緣，最近的那一個算數
  const i = lastStartingBy(clips, ms);

  // 交叉淡化的記號蓋在接縫上，在它的高度裡它優先
  const band = seamBand(rows[row].h);
  const inBand = y - rows[row].top >= band.y && y - rows[row].top <= band.y + band.h;
  if (lengthOf && inBand) {
    const x = ms * pxPerMs;
    for (const k of [i, i + 1]) {
      const [left, right] = [clips[k - 1], clips[k]];
      const box = left && right && seamBox(left, right, pxPerMs, lengthOf);
      if (!box || x < box.l - SEAM_EDGE_PX || x > box.r + SEAM_EDGE_PX) continue;
      const inner = Math.min(SEAM_EDGE_PX, (box.r - box.l) / 3);
      return { ...none, seam: { left, right, edge: x <= box.l + inner ? "l" : x >= box.r - inner ? "r" : null } };
    }
  }
  let best: { clip: Clip; grip: Grip; d: number } | null = null;
  const near = (c: Clip | undefined, grip: "head" | "tail") => {
    if (!c) return;
    const inside = (grip === "head" ? ms - c.startMs : endOf(c) - ms) * pxPerMs;
    const d = Math.abs(inside);
    if (inside > Math.min(TRIM_PX, (lenOf(c) * pxPerMs) / 3) || inside < -OUTSIDE_PX || (best && best.d <= d)) return;
    best = { clip: c, grip, d };
  };
  for (const k of [i - 1, i]) near(clips[k], "tail");
  for (const k of [i, i + 1]) near(clips[k], "head");
  const hit = best as { clip: Clip; grip: Grip; d: number } | null;
  if (!hit) return { ...none, clip, gap: clip ? null : gapAtMs(track, ms) };
  const k = clips.indexOf(hit.clip);
  const left = hit.grip === "head" ? clips[k - 1] : hit.clip;
  const right = left && clips[clips.indexOf(left) + 1];
  if (left && right && Math.abs(endOf(left) - right.startMs) < 1) {
    const d = (ms - right.startMs) * pxPerMs;
    if (Math.abs(d) <= ROLL_PX) return { ...none, clip: left, grip: "roll" };
    // 兩段相連的地方，滑鼠在哪一邊就是拉哪一邊
    return { ...none, clip: d < 0 ? left : right, grip: d < 0 ? "tail" : "head" };
  }
  return { ...none, clip: hit.clip, grip: hit.grip };
}

/** 兩個時間、兩個高度圍起來的框碰到的片段。 */
export function clipsIn(tl: Timeline, rows: readonly Row[], ms: [number, number], y: [number, number]): string[] {
  const [a, b] = [Math.min(...ms), Math.max(...ms)];
  const [top, bottom] = [Math.min(...y), Math.max(...y)];
  return tl.tracks.flatMap((t, i) => (t.locked || rows[i].top >= bottom || rows[i].top + rows[i].h <= top ? [] : t.clips.filter((c) => c.startMs < b && endOf(c) > a).map((c) => c.id)));
}

/** 磁吸可以貼的位置：片段的頭尾、開頭、其他指定的點。skip 是正在動的片段。 */
export function snapPoints(tl: Timeline, skip: (c: Clip, t: Track) => boolean, extra: readonly number[]): number[] {
  const out = [0, ...extra];
  for (const t of tl.tracks) for (const c of t.clips) if (!skip(c, t)) out.push(c.startMs, endOf(c));
  return out.sort((a, b) => a - b);
}

/** 這幾個邊緣裡最接近某個吸附點的，要移多少、貼到哪。太遠回 null。 */
export function snapBy(points: readonly number[], edges: readonly number[], tolMs: number): { by: number; at: number } | null {
  let best: { by: number; at: number } | null = null;
  for (const e of edges) {
    let lo = 0;
    let hi = points.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (points[mid] < e) lo = mid + 1;
      else hi = mid;
    }
    for (const at of [points[lo - 1], points[lo]]) {
      if (at === undefined || Math.abs(at - e) > tolMs) continue;
      if (!best || Math.abs(at - e) < Math.abs(best.by)) best = { by: at - e, at };
    }
  }
  return best;
}
