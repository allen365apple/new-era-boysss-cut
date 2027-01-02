// 最後更新：2027-01-02 17:03（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：自動壓低的軌道，說話區間只併一次
// 軌道與片段 → 混音清單。播放（render.ts）與輸出（src-tauri/src/timeline.rs）吃同一份清單，
// 所以剪接點、淡化、音量在兩邊是同一個樣子。
import {
  endOf,
  gainOf,
  lenOf,
  type Clip,
  type Timeline,
  type Track,
} from "../tracks/model";
import { zoneOf } from "../tracks/zones";
import { ducker, type GainPoint, type Region } from "./duck";
import { patchPoints, type Patch } from "../stems/model";

export const SR = 48_000;
export const FRAMES_PER_MS = SR / 1000;

/** 一個片段實際要讀來源的哪裡、疊在成品的哪裡（單位是格，48 kHz）。 */
export interface MixClip {
  path: string;
  src: number;
  out: number;
  len: number;
  gain_db: number;
  fade_in: number;
  fade_out: number;
  linear_in: boolean;
  linear_out: boolean;
  points: GainPoint[];
  /** 配樂、音效：不經過降噪、壓縮這些處理。 */
  bed: boolean;
}

export interface MixInput {
  /** 主錄音。 */
  mediaId: string;
  /** lanes：這個音檔有分軌時，實際要放的是哪幾條（各自的檔案、音量、只改這一條的段落）；空的 = 全部靜音。 */
  source: (
    mediaId: string,
  ) => {
    path: string;
    durationMs: number;
    lanes?: readonly { path: string; gainDb: number; patches?: readonly Patch[] }[];
  } | null;
  /** 成品時間裡有人說話的區間；要自動壓低的軌道用。 */
  voice?: readonly Region[];
}

/** 自己加交叉淡化時一開始的長度（總長）。 */
export const XFADE_MS = 200;
/** 剪掉再接起來的接點、音量不同的相鄰片段：短到聽不出來是淡化，只是不要「喀」一聲。 */
const SHORT_HALF_MS = 10;
const LEVEL_HALF_MS = 5;
/** 旁邊沒有東西的邊緣：短到聽不出來，只是不要「喀」一聲。 */
const EDGE_MS = 5;

export interface Seam {
  /** 兩邊各往外借多長。重疊時是 0：片段自己就疊著。 */
  halfMs: number;
  /** 交叉淡化總共多長；0 = 直接相連。 */
  fadeMs: number;
  linear: boolean;
  /** 長度是人自己定的。 */
  own?: true;
}

/** 人替這個接點定的交叉淡化長度；沒定過、或接點已經不是當時那一個，回 null。 */
export function ownXfade(a: Clip, b: Clip): number | null {
  const x = b.xfade;
  return x && x.src === a.mediaId && x.out === a.outMs && x.in === b.inMs ? x.ms : null;
}

/** 接點兩邊各自最多借得到多長：剪掉的一半、兩段各自的三分之一、來源的頭尾。 */
function roomOf(a: Clip, b: Clip, durationOf: (mediaId: string) => number): number {
  const removed = a.mediaId === b.mediaId && b.inMs > a.outMs ? b.inMs - a.outMs : Infinity;
  return Math.max(0, Math.floor(Math.min(removed / 2, Math.min(lenOf(a), lenOf(b)) / 3, durationOf(a.mediaId) - a.outMs, b.inMs)));
}

/** 這個接點的交叉淡化最長可以拉到多長（總長）。只是切開、沒剪掉東西的也可以；中間有空白、疊著、自己拉了淡化的回 0。 */
export function xfadeRoom(a: Clip, b: Clip, durationOf: (mediaId: string) => number): number {
  if (a.muted || b.muted || endOf(a) !== b.startMs || a.fadeOutMs || b.fadeInMs) return 0;
  return roomOf(a, b, durationOf) * 2;
}

/** 切開了但沒剪掉東西、兩邊音量也一樣：加了交叉淡化聽起來還是一樣。 */
export const sameThrough = (a: Clip, b: Clip): boolean => a.mediaId === b.mediaId && a.outMs === b.inMs && (a.gainDb ?? 0) === (b.gainDb ?? 0);

/**
 * 在這個接點加交叉淡化會是多長；加不了回 null。
 * lap：檔案的開頭或結尾就在接點上，沒有多的聲音可以借，改成後面那段往前疊（DaVinci 的「修剪片段」）。
 */
export function xfadeFit(a: Clip, b: Clip, durationOf: (mediaId: string) => number): { ms: number; lap: boolean } | null {
  const room = xfadeRoom(a, b, durationOf);
  if (room >= SHORT_HALF_MS * 2) return { ms: Math.min(XFADE_MS, room), lap: false };
  if (a.muted || b.muted || endOf(a) !== b.startMs || a.fadeOutMs || b.fadeInMs) return null;
  // 長度還不知道的檔（還沒載好、找不到）不要當成沒有多的聲音
  if (!durationOf(a.mediaId) || Math.min(durationOf(a.mediaId) - a.outMs, b.inMs) >= SHORT_HALF_MS) return null;
  const ms = Math.floor(Math.min(XFADE_MS, lenOf(a) / 3, lenOf(b) / 3));
  return ms >= SHORT_HALF_MS * 2 ? { ms, lap: true } : null;
}

/** 同一條軌上前後兩段怎麼接。中間有空白（或其中一段靜音）回 null。 */
export function seamOf(
  a: Clip,
  b: Clip,
  durationOf: (mediaId: string) => number,
): Seam | null {
  if (a.muted || b.muted) return null;
  const lap = endOf(a) - b.startMs;
  if (lap < 0) return null;
  if (lap > 0) return { halfMs: 0, fadeMs: lap, linear: false };
  const same = a.mediaId === b.mediaId;
  const third = Math.min(lenOf(a), lenOf(b)) / 3;
  if (same && a.outMs === b.inMs) {
    // 人在這裡加了交叉淡化：兩邊是同一段聲音，用直線淡，疊起來音量才不會變
    const own = a.fadeOutMs || b.fadeInMs ? null : ownXfade(a, b);
    const wide = own === null ? 0 : Math.min(Math.floor(own / 2), roomOf(a, b, durationOf));
    if (wide > 0) return { halfMs: wide, fadeMs: wide * 2, linear: true, own: true };
    if ((a.gainDb ?? 0) === (b.gainDb ?? 0) && !a.fadeOutMs && !b.fadeInMs)
      return { halfMs: 0, fadeMs: 0, linear: true };
    if (a.fadeOutMs || b.fadeInMs) return null;
    const half = Math.floor(
      Math.min(LEVEL_HALF_MS, third, durationOf(a.mediaId) - a.outMs, b.inMs),
    );
    return half > 0 ? { halfMs: half, fadeMs: half * 2, linear: true } : null;
  }
  // 人自己拉了淡化，就照人拉的
  if (a.fadeOutMs || b.fadeInMs) return null;
  // 人在這個接點加了交叉淡化：照他定的長度，放不下就縮
  const own = ownXfade(a, b);
  if (own !== null) {
    const half = Math.min(Math.floor(own / 2), roomOf(a, b, durationOf));
    return half > 0 ? { halfMs: half, fadeMs: half * 2, linear: false, own: true } : null;
  }
  const removed = same && b.inMs > a.outMs ? b.inMs - a.outMs : Infinity;
  const half = Math.floor(
    Math.min(
      SHORT_HALF_MS,
      removed / 2,
      third,
      durationOf(a.mediaId) - a.outMs,
      b.inMs,
    ),
  );
  return half > 0 ? { halfMs: half, fadeMs: half * 2, linear: false } : null;
}

/**
 * 離 ms 最近、而且加得了交叉淡化的接點；每條沒鎖的軌同一個位置的都算。
 * 回接點後面那一段的 id；最近的也超過 withinMs 就沒有。
 */
export function joinsNear(tl: Timeline, ms: number, withinMs: number, durationOf: (mediaId: string) => number): string[] {
  const all = tl.tracks.flatMap((t) => (t.locked ? [] : t.clips.filter((b, i) => i > 0 && xfadeFit(t.clips[i - 1], b, durationOf))));
  const at = all.reduce<number | null>((best, b) => (best === null || Math.abs(b.startMs - ms) < Math.abs(best - ms) ? b.startMs : best), null);
  return at === null || Math.abs(at - ms) > withinMs ? [] : all.filter((b) => b.startMs === at).map((b) => b.id);
}

/** 兩條音量曲線相加；其中一條沒有就直接用另一條。 */
function add(a: GainPoint[], b: GainPoint[]): GainPoint[] {
  if (!a.length || !b.length) return a.length ? a : b;
  const at = (p: GainPoint[], ms: number) => {
    const i = p.findIndex((x) => x.ms > ms);
    if (i <= 0) return i === 0 ? p[0].db : p[p.length - 1].db;
    return (
      p[i - 1].db +
      ((p[i].db - p[i - 1].db) * (ms - p[i - 1].ms)) / (p[i].ms - p[i - 1].ms)
    );
  };
  return [...new Set([...a, ...b].map((p) => p.ms))]
    .sort((x, y) => x - y)
    .map((ms) => ({ ms, db: at(a, ms) + at(b, ms) }));
}

function mixTrack(t: Track, input: MixInput): MixClip[] {
  const dur = (id: string) => input.source(id)?.durationMs ?? 0;
  const seams = t.clips.map((c, i) =>
    t.clips[i + 1] ? seamOf(c, t.clips[i + 1], dur) : null,
  );
  const ducked = t.duck && input.voice ? ducker(input.voice) : null;
  return t.clips.flatMap((c, i): MixClip[] => {
    const src = input.source(c.mediaId);
    if (c.muted || !src) return [];
    const [head, tail] = [i ? seams[i - 1] : null, seams[i]];
    const [before, after] = [head?.halfMs ?? 0, tail?.halfMs ?? 0];
    const len = lenOf(c) + before + after;
    // 前面那一段比淡化還早結束（三段疊在一起不會發生，ops 擋掉了），所以淡化一定放得下
    const fadeIn = Math.max(c.fadeInMs ?? 0, head ? head.fadeMs : EDGE_MS);
    const fadeOut = Math.max(c.fadeOutMs ?? 0, tail ? tail.fadeMs : EDGE_MS);
    const shift = (p: GainPoint[]) =>
      before ? p.map((x) => ({ ms: x.ms + before, db: x.db })) : p;
    const duck = ducked?.(c.startMs, lenOf(c)) ?? [];
    // 有分軌：同一段每一條各放一份，位置、淡化都一樣，只有檔案、音量、各自改過的段落不同
    const lanes: readonly { path: string; gainDb: number; patches?: readonly Patch[] }[] = src.lanes ?? [{ path: src.path, gainDb: 0 }];
    return lanes.map((lane) => ({
      path: lane.path,
      src: (c.inMs - before) * FRAMES_PER_MS,
      out: (c.startMs - before) * FRAMES_PER_MS,
      len: len * FRAMES_PER_MS,
      gain_db: gainOf(t, c) + lane.gainDb,
      fade_in: Math.min(fadeIn, len) * FRAMES_PER_MS,
      fade_out: Math.min(fadeOut, len) * FRAMES_PER_MS,
      linear_in: head ? head.linear || (c.fadeInMs ?? 0) > head.fadeMs : true,
      linear_out: tail ? tail.linear || (c.fadeOutMs ?? 0) > tail.fadeMs : true,
      points: add(shift(duck), lane.patches?.length ? patchPoints(lane.patches, c.inMs - before, len) : []),
      bed: zoneOf(t) === "audio" && c.mediaId !== input.mediaId,
    }));
  });
}

/** 整條時間軸的混音清單，依成品位置排。only 只留某幾條軌（分軌輸出）。 */
export function mixOf(
  tl: Timeline,
  input: MixInput,
  only?: (t: Track) => boolean,
): MixClip[] {
  return tl.tracks
    .flatMap((t) => (t.muted || (only && !only(t)) ? [] : mixTrack(t, input)))
    .sort((a, b) => a.out - b.out);
}

/** 兩份清單放的是同一批聲音、同一個位置，只有音量不一樣。 */
export const onlyLevels = (a: readonly MixClip[], b: readonly MixClip[]): boolean =>
  a.length === b.length && a.every((x, i) => x.path === b[i].path && x.src === b[i].src && x.out === b[i].out && x.len === b[i].len);

/** 只留成品的 [from, to) 格，並移到從 0 開始。切在片段中間的地方加上最短的淡化。 */
export function sliceMix(
  clips: readonly MixClip[],
  from: number,
  to: number,
): MixClip[] {
  const edge = EDGE_MS * FRAMES_PER_MS;
  return clips.flatMap((c): MixClip[] => {
    const a = Math.max(0, from - c.out);
    const b = Math.min(c.len, to - c.out);
    if (b <= a) return [];
    const len = b - a;
    const ms = a / FRAMES_PER_MS;
    // 切在淡化中間時，剩下的那一截沒辦法原樣表示，改成音量曲線（每 10 毫秒一點）
    const partIn = a < c.fade_in && (a > 0 || b < c.fade_in);
    const partOut =
      c.len - b < c.fade_out && (b < c.len || c.len - a < c.fade_out);
    let points = a ? shiftPoints(c.points, ms) : c.points;
    if (partIn)
      points = add(
        points,
        fadePoints(
          (k) => (a + k) / c.fade_in,
          c.linear_in,
          Math.min(len, c.fade_in - a),
        ),
      );
    if (partOut)
      points = add(
        points,
        fadePoints(
          (k) => (c.len - a - k) / c.fade_out,
          c.linear_out,
          len,
          Math.max(0, c.len - c.fade_out - a),
        ),
      );
    return [
      {
        ...c,
        src: c.src + a,
        out: Math.max(0, c.out + a - from),
        len,
        points,
        fade_in: Math.min(len, a > 0 || partIn ? edge : c.fade_in),
        fade_out: Math.min(len, b < c.len || partOut ? edge : c.fade_out),
        linear_in: a > 0 || partIn || c.linear_in,
        linear_out: b < c.len || partOut || c.linear_out,
      },
    ];
  });
}

function shiftPoints(p: readonly GainPoint[], ms: number): GainPoint[] {
  return p.map((x) => ({ ms: x.ms - ms, db: x.db }));
}

const toDb = (g: number) => (g <= 0.00003 ? -90 : 20 * Math.log10(g));

/** 淡化剩下的那一截寫成音量曲線。p(k) 是第 k 格走到淡化的幾成。 */
function fadePoints(
  p: (k: number) => number,
  linear: boolean,
  to: number,
  from = 0,
): GainPoint[] {
  const step = 10 * FRAMES_PER_MS;
  const out: GainPoint[] = [];
  for (let k = from; ; k = Math.min(to, k + step)) {
    const x = Math.min(1, Math.max(0, p(k)));
    out.push({
      ms: k / FRAMES_PER_MS,
      db: toDb(linear ? x : Math.sin((x * Math.PI) / 2)),
    });
    if (k >= to) return out;
  }
}
