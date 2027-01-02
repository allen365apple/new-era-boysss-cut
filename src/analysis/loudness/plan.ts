// 最後更新：2027-01-02 17:43（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：每一格差距只試一次，拖拉桿時不重算
// 逐段音量平衡：量每一小段多大聲、算該補多少，輸出時整體再由 ffmpeg 調到目標響度。
import type { GainPoint } from "../../engine/duck";
import type { Keep } from "../../tracks/derive";
import type { LocalAnalysis } from "../peaks";
import type { VadRegion } from "../types";
import { blocksOf, integratedLufs, type Blocks } from "./gating";
import { addRide, lackOf, rideFrom, type Ride, type Lack } from "./ride";
import { spreadDb, voiced, type Point } from "./spread";
import { splitUnits, type Unit } from "./units";

export interface MeasuredUnit extends Unit {
  lufs: number | null;
  /** 樣本峰值（dBFS；由 5 ms 桶 min/max 近似）。 */
  peakDb: number;
}

export interface GainPlanOptions {
  targetLufs: number;
  maxGainDb: number;
  /** 峰值上限（dBFS）：增益後不得超過。 */
  peakCeilingDb: number;
  /** 相鄰單元最大階差。 */
  maxStepDb: number;
  /** 低於此視為靜音 / room tone，不動。 */
  silenceLufs: number;
  /** 每一段離中間那一段最多差這個數的一半（dB）。0 = 每一段都拉到一樣大聲。 */
  rangeDb: number;
}

export const DEFAULT_GAIN_OPTIONS: GainPlanOptions = { targetLufs: -16, maxGainDb: 12, peakCeilingDb: -2, maxStepDb: 3, silenceLufs: -45, rangeDb: 0 };

/** 大小聲差距可以設的範圍：[最小, 最大, 一格]。0 = 不指定。 */
export const LEVEL_RANGE = [0, 20, 1] as const;

export { spreadDb } from "./spread";

const pick = (sorted: readonly number[], p: number) => sorted[Math.round((sorted.length - 1) * p)];

/** 每 64 格波形先找好峰值。 */
const SPAN = 64;
interface Meter {
  blocks: Blocks;
  /** 每 SPAN 格的峰值（0..128）。 */
  peaks: Uint8Array;
}

/** 分析檔量好就不會再變：峰值和能量各算一次，之後每剪一刀只要看有沒有換位置。 */
const meters = new WeakMap<LocalAnalysis, Meter>();

const peakOf = (a: LocalAnalysis, from: number, to: number) => {
  const { maxs, mins } = a;
  let peak = 0;
  for (let i = from; i < to; i++) peak = Math.max(peak, Math.abs(maxs[i]), Math.abs(mins[i]));
  return peak;
};

function meterOf(a: LocalAnalysis): Meter {
  const had = meters.get(a);
  if (had) return had;
  const momentary = new Float64Array(a.nWin);
  for (let i = 0; i < a.nWin; i++) momentary[i] = a.win[i * 3];
  const peaks = new Uint8Array(Math.floor(a.nBuckets / SPAN));
  for (let k = 0; k < peaks.length; k++) peaks[k] = peakOf(a, k * SPAN, (k + 1) * SPAN);
  const made = { blocks: blocksOf(momentary), peaks };
  meters.set(a, made);
  return made;
}

/** 第 from 格到 to 格（不含）的峰值：中間整塊的用找好的，頭尾零碎的才一格一格看。 */
function peakIn(a: LocalAnalysis, { peaks }: Meter, from: number, to: number): number {
  const [lo, hi] = [Math.ceil(from / SPAN), Math.min(peaks.length, Math.floor(to / SPAN))];
  if (hi <= lo) return peakOf(a, from, to);
  let peak = Math.max(peakOf(a, from, lo * SPAN), peakOf(a, hi * SPAN, to));
  for (let k = lo; k < hi; k++) peak = Math.max(peak, peaks[k]);
  return peak;
}

export function measureUnits(units: Unit[], a: LocalAnalysis): MeasuredUnit[] {
  const meter = meterOf(a);
  return units.map((u) => {
    const lo = Math.max(0, Math.floor((u.startMs / 1000) * a.pps));
    const hi = Math.min(a.nBuckets - 1, Math.floor((u.endMs / 1000) * a.pps));
    const peak = peakIn(a, meter, lo, hi + 1);
    const peakDb = peak > 0 ? 20 * Math.log10(peak / 127) : -120;
    return { ...u, lufs: integratedLufs(meter.blocks, a.hopMs, u.startMs, u.endMs), peakDb };
  });
}

export interface UnitGain extends Unit {
  gainDb: number;
}

/** 有人說話的那幾段各多大聲。 */
const spoken = (units: readonly MeasuredUnit[], silenceLufs: number): number[] => units.flatMap((u) => (u.lufs == null || u.lufs < silenceLufs ? [] : [u.lufs]));

/**
 * 目標 − 量測 → 不超過上下限與峰值 → 同一段裡跟前後平滑 → 限制一次變多少。
 *
 * rangeDb > 0 時不是每一段都拉到目標：以中間那一段（中位數）為準，上下各留 rangeDb / 2，
 * 在這個範圍裡的原樣搬到目標附近，超出去的才拉回邊界。所以差距設越大，動到的段落越少。
 */
export function planGains(units: MeasuredUnit[], opts: GainPlanOptions = DEFAULT_GAIN_OPTIONS): UnitGain[] {
  const half = Math.max(0, opts.rangeDb) / 2;
  const all = half ? spoken(units, opts.silenceLufs).sort((a, b) => a - b) : [];
  const mid = all.length ? pick(all, 0.5) : 0;
  const raw = units.map((u) => {
    if (u.lufs == null || u.lufs < opts.silenceLufs) return 0;
    const keep = half ? Math.max(-half, Math.min(half, u.lufs - mid)) : 0;
    const g = Math.max(-opts.maxGainDb, Math.min(opts.maxGainDb, opts.targetLufs + keep - u.lufs));
    return Math.min(g, opts.peakCeilingDb - u.peakDb);
  });
  const same = (i: number, j: number) => units[i]?.keepId === units[j]?.keepId;
  const smoothed = raw.map((g, i) => 0.25 * (same(i - 1, i) ? raw[i - 1] : g) + 0.5 * g + 0.25 * (same(i + 1, i) ? raw[i + 1] : g));
  let last = 0;
  return units.map(({ id, keepId, startMs, endMs, peakDb }, i) => {
    let g = smoothed[i];
    if (i > 0 && same(i - 1, i)) g = last + Math.max(-opts.maxStepDb, Math.min(opts.maxStepDb, g - last));
    last = g = Math.min(g, opts.peakCeilingDb - peakDb);
    return { id, keepId, startMs, endMs, gainDb: Math.round(g * 100) / 100 };
  });
}

/** 逐段音量拉到這裡（LUFS）：壓縮器的臨界值才會落在 −12 到 −18。整體多大聲由總音量決定。 */
const LEVEL_LUFS = -20;

const levelOptions = (rangeDb: number): GainPlanOptions => ({ ...DEFAULT_GAIN_OPTIONS, targetLufs: LEVEL_LUFS, peakCeilingDb: 0, rangeDb });

export interface LevelPlan {
  units: MeasuredUnit[];
  gains: UnitGain[];
  /** 補完之後，說話小聲的地方再一個字一個字往上補多少；null = 不補。 */
  ride: Ride | null;
  /** 量大小聲差距的尺（見 spread.ts）。 */
  points: Point[];
  /** 原本說話最小聲和最大聲差多少（dB）。 */
  before: number;
  /** 照 gains 補完之後差多少。 */
  after: number;
}

/**
 * 每一小段該補多少，連同前後量到的差距。wantDb：想讓說話最小聲和最大聲差多少，0 = 不指定，每一段盡量拉齊。
 *
 * 逐段平衡一段最長 15 秒，一段裡面的忽大忽小它管不到，所以「全部拉齊」量起來也還有差距（那是它的極限）。
 * 想要的比這個極限大，就放鬆到量起來最接近的那一格；比極限小，它做到極限，剩下的交給壓縮器（aimSqueeze）。
 * rideDb > 0：補完之後，說話小聲的地方再一個字一個字往上補，最多 rideDb（見 ride.ts）。
 */
export function levelPlan(keeps: readonly Keep[], vad: readonly VadRegion[], a: LocalAnalysis, wantDb = 0, rideDb = 0): LevelPlan {
  const { units, points, before, even, looser } = triesOf(keeps, vad, a);
  let best = even;
  if (wantDb > 0)
    for (const x of looser()) if (x.after <= Math.max(before, best.after) && Math.abs(x.after - wantDb) < Math.abs(best.after - wantDb)) best = x;
  const lack = rideDb > 0 ? best.lack() : null;
  return { units, gains: best.gains, ride: lack && rideFrom(lack, rideDb), points, before, after: best.after };
}

/** 差距設成某一格時，每一小段補多少、補完差多少。 */
interface Try {
  gains: UnitGain[];
  after: number;
  lack: () => Lack | null;
}

interface Tries {
  units: MeasuredUnit[];
  points: Point[];
  before: number;
  /** 盡量拉齊的那一格。 */
  even: Try;
  /** 放鬆到每一格。 */
  looser: () => Try[];
}

/** 用到才算，只算一次。 */
function once<T>(make: () => T): () => T {
  let made: { v: T } | null = null;
  return () => (made ??= { v: make() }).v;
}

/** 每一格試出來的結果只跟剪了哪裡、錄音本身有關，跟拉桿在哪裡無關：聲音面板、總覽條、拖拉桿的每一格都問同一份。 */
const tried = new WeakMap<readonly Keep[], { vad: readonly VadRegion[]; a: LocalAnalysis; tries: Tries }>();

function triesOf(keeps: readonly Keep[], vad: readonly VadRegion[], a: LocalAnalysis): Tries {
  const had = tried.get(keeps);
  if (had && had.a === a && (had.vad === vad || had.vad.length + vad.length === 0)) return had.tries;
  const tries = tryAll(keeps, vad, a);
  tried.set(keeps, { vad, a, tries });
  return tries;
}

function tryAll(keeps: readonly Keep[], vad: readonly VadRegion[], a: LocalAnalysis): Tries {
  const units = measureUnits(splitUnits(keeps, vad), a);
  const points = voiced(units, a);
  const spread = (gains: readonly UnitGain[]) => {
    const x = new Float64Array(points.length);
    for (let i = 0; i < x.length; i++) x[i] = points[i].lufs + gains[points[i].unit].gainDb;
    return spreadDb(x);
  };
  let gains = planGains(units, levelOptions(0));
  const before = spreadDb(points.map((p) => p.lufs));
  let after = spread(gains);
  // 一段裡面有大聲也有小聲的時候，整段一起動，小聲的會被帶得更小：變得比原本差就少補一點，最少只剩整體搬一樣多
  if (after > before) {
    const mid = pick(gains.map((g) => g.gainDb).sort((x, y) => x - y), 0.5);
    for (const k of [0.75, 0.5, 0.25, 0]) {
      const g = gains.map((x) => ({ ...x, gainDb: Math.round((mid + (x.gainDb - mid) * k) * 100) / 100 }));
      const s = spread(g);
      if (s < after) [gains, after] = [g, s];
      if (after <= before) break;
    }
  }
  const attempt = (g: UnitGain[], s: number): Try => ({ gains: g, after: s, lack: once(() => lackOf(units, g.map((x) => x.gainDb), a)) });
  const looser = once(() => {
    const out: Try[] = [];
    for (let r = LEVEL_RANGE[0] + LEVEL_RANGE[2]; r <= LEVEL_RANGE[1]; r += LEVEL_RANGE[2]) {
      const g = planGains(units, levelOptions(r));
      out.push(attempt(g, spread(g)));
    }
    return out;
  });
  return { units, points, before, even: attempt(gains, after), looser };
}

/** 兩段之間花這麼久換過去，音量才不會跳。 */
const RAMP_MS = 20;

/** 補的量 → 整集的音量曲線（成品時間）。播放與輸出都吃這一條。 */
export function levelCurve({ gains, ride }: Pick<LevelPlan, "gains" | "ride">, keeps: readonly Keep[]): GainPoint[] {
  const by = new Map(keeps.map((k) => [k.id, k]));
  const list = gains.map((g) => ({ ms: by.get(g.keepId)!.outStartMs + g.startMs - by.get(g.keepId)!.srcStartMs, db: g.gainDb })).sort((a, b) => a.ms - b.ms);
  const line = list.flatMap((p, i): GainPoint[] => {
    if (!i) return [p];
    const from = Math.max(p.ms - RAMP_MS / 2, i > 1 ? list[i - 1].ms + RAMP_MS / 2 : list[0].ms);
    return list[i - 1].db === p.db ? [] : [{ ms: from, db: list[i - 1].db }, { ms: Math.max(from, p.ms + RAMP_MS / 2), db: p.db }];
  });
  return ride ? addRide(line, ride, keeps) : line;
}
