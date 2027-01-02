// 最後更新：2027-01-02 17:43（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：每格峰值只整理一次，估壓縮器快一倍
// 大小聲差距：每一秒看一次「最近 3 秒多大聲」，只看有人說話的地方，取最大聲減最小聲。
// 逐段平衡是一段一段（最長 15 秒）補的，拿它自己的那幾段來量會以為都拉齊了；
// 這把尺比較細，一段裡面的忽大忽小也看得到 —— 那一部分要靠壓縮器。
import type { LocalAnalysis } from "../peaks";
import { RIDE_FROM_DB, RIDE_FULL_DB, type Ride } from "./ride";
import { nth } from "./nth";
import type { Unit } from "./units";

const pick = (sorted: ArrayLike<number>, p: number) => sorted[Math.round((sorted.length - 1) * p)];

/**
 * 最小聲和最大聲差多少（dB）。頭尾各 5% 不算：一聲咳嗽、一句氣音不該代表整集。
 * 少於兩個回 0。
 */
export function spreadDb(lufs: ArrayLike<number>): number {
  if (lufs.length < 2) return 0;
  const s = Float64Array.from(lufs);
  return nth(s, 0.95) - nth(s, 0.05);
}

/** 尺上的一點：第 sec 秒往前 3 秒多大聲（LUFS），算在第幾個小段。 */
export interface Point {
  sec: number;
  unit: number;
  lufs: number;
}

/** 比這小聲算沒人說話。 */
const QUIET_LUFS = -45;
/** 比中間值小這麼多的也不算：換氣、遠遠的笑聲。 */
const FAR_BELOW_DB = 20;

/** 有人說話的每一點。units 是留下來的小段（素材時間）。 */
export function voiced(units: readonly Unit[], a: LocalAnalysis): Point[] {
  const all: Point[] = [];
  units.forEach((u, unit) => {
    // 一點看的是它前面 3 秒，算在中間那一刻所在的小段
    for (let sec = Math.ceil((u.startMs + 1500) / 1000); sec * 1000 - 1500 < u.endMs; sec++) {
      const lufs = a.win[Math.min(a.nWin - 1, Math.floor((sec * 1000) / a.hopMs)) * 3 + 1];
      if (Number.isFinite(lufs) && lufs > QUIET_LUFS) all.push({ sec, unit, lufs });
    }
  });
  if (!all.length) return all;
  const mid = nth(Float64Array.from(all, (p) => p.lufs), 0.5);
  return all.filter((p) => p.lufs > mid - FAR_BELOW_DB);
}

/** 壓縮器的四個旋鈕。 */
export interface Squeeze {
  threshold: number;
  ratio: number;
  attackMs: number;
  releaseMs: number;
}

const KNEE_DB = 6;

/** 這個音量進壓縮器該壓幾 dB（0 或負值）。跟 src-tauri/sound-dsp/src/comp.rs 的 curve 是同一條式子。 */
export function squeezeDb(level: number, threshold: number, ratio: number): number {
  const slope = 1 / ratio - 1;
  const over = level - threshold;
  if (over <= -KNEE_DB / 2) return 0;
  if (over < KNEE_DB / 2) return (slope * (over + KNEE_DB / 2) ** 2) / (2 * KNEE_DB);
  return slope * over;
}

/** 波形的一格（−128..127 取絕對值）→ dBFS。 */
const PEAK_DB = Float64Array.from({ length: 129 }, (_, v) => (v ? 20 * Math.log10(v / 127) : -120));
/** 一格的音量（0..255 ↔ −60..0 dBFS）→ 能量。 */
const POWER = Float64Array.from({ length: 256 }, (_, v) => 10 ** ((-60 + (v / 255) * 60) / 10));
const PER_DB = Math.LN10 / 10;
/**
 * 壓縮器實際反應到的音量，比 5 毫秒一格的峰值低這麼多（dB）。
 * 壓縮器是一個樣本一個樣本看的，說話的波形只有一瞬間在峰值上，來不及壓到峰值該壓的量。
 * 這個數是拿真的錄音對出來的：兩段各 10 分鐘的對談、16 組固定的臨界值與壓縮比，一個樣本一個樣本壓過再量，
 * 跟這裡估的平均差 0.0 dB、最多差 0.5 dB（不扣的話平均少估 1.4 dB）。
 * 換成 aimSqueeze 自己挑的設定（臨界值比較低），用 app 的分析檔再對一次：差 0.1 到 0.9 dB，多半是估得比實際小一點。
 */
export const SEEN_BELOW_PEAK_DB = 5;

/** 每一格的峰值（0..128，查 PEAK_DB 用）。分析檔量好就不會再變，只整理一次：估一次壓縮器要把整集跑過一遍，找它該多用力要跑二三十遍。 */
const tops = new WeakMap<LocalAnalysis, Uint8Array>();
function topsOf(a: LocalAnalysis): Uint8Array {
  let t = tops.get(a);
  if (!t) {
    const { mins, maxs } = a;
    t = new Uint8Array(a.nBuckets);
    for (let i = 0; i < t.length; i++) t[i] = Math.max(Math.abs(mins[i]), Math.abs(maxs[i]));
    tops.set(a, t);
  }
  return t;
}

/** 小段是哪幾格。 */
const cellsIn = (u: Unit, a: LocalAnalysis) => [Math.max(0, Math.floor((u.startMs / 1000) * a.pps)), Math.min(a.nBuckets, Math.ceil((u.endMs / 1000) * a.pps))];
const secondsOf = (a: LocalAnalysis) => Math.ceil(a.nBuckets / a.pps) + 4;

/** 每一秒壓縮器看到最大多少（dBFS）。 */
function loudest(units: readonly Unit[], gains: readonly number[], a: LocalAnalysis): Float64Array {
  const peak = topsOf(a);
  const { pps } = a;
  const top = new Float64Array(secondsOf(a)).fill(-120);
  units.forEach((u, k) => {
    const [lo, hi] = cellsIn(u, a);
    for (let i = lo; i < hi; ) {
      const s = Math.floor(i / pps);
      const end = Math.min(hi, Math.ceil((s + 1) * pps));
      let most = 0;
      for (; i < end; i++) most = Math.max(most, peak[i]);
      top[s] = Math.max(top[s], PEAK_DB[most] - SEEN_BELOW_PEAK_DB + gains[k]);
    }
  });
  return top;
}

/** 每一秒原本的能量、往上補再壓過之後的能量。 */
function energies(units: readonly Unit[], gains: readonly number[], a: LocalAnalysis, c: Squeeze | null, ride: Ride | null) {
  const peak = topsOf(a);
  const { pps, rmsU8 } = a;
  const was = new Float64Array(secondsOf(a));
  const now = new Float64Array(was.length);
  const step = 1000 / pps;
  const attack = c ? Math.exp(-step / c.attackMs) : 0;
  const release = c ? Math.exp(-step / c.releaseMs) : 0;
  const perCell = ride ? (ride.cellMs * pps) / 1000 : 1;
  /** 這一小段裡，每一種峰值該壓多少。峰值只有 129 種，一小段有上千格，先算好再查。 */
  const wants = new Float64Array(PEAK_DB.length);
  let gr = 0;
  for (let k = 0; k < units.length; k++) {
    const gain = gains[k];
    const [lo, hi] = cellsIn(units[k], a);
    if (c && !ride) for (let v = 0; v < wants.length; v++) wants[v] = squeezeDb(PEAK_DB[v] - SEEN_BELOW_PEAK_DB + gain, c.threshold, c.ratio);
    for (let i = lo; i < hi; ) {
      const s = Math.floor(i / pps);
      const end = Math.min(hi, Math.ceil((s + 1) * pps));
      let before = was[s];
      let after = now[s];
      for (; i < end; i++) {
        const up = ride ? ride.db[Math.min(ride.db.length - 1, Math.floor(i / perCell))] : 0;
        // 跟運算核心一樣：該壓多少 → 要壓更多用啟動的速度、要放開用釋放的速度
        const want = c && ride ? squeezeDb(PEAK_DB[peak[i]] - SEEN_BELOW_PEAK_DB + gain + up, c.threshold, c.ratio) : wants[peak[i]];
        gr = want + (gr - want) * (want < gr ? attack : release);
        const p = POWER[rmsU8[i]];
        before += p;
        after += p * Math.exp((gr + up) * PER_DB);
      }
      was[s] = before;
      now[s] = after;
    }
  }
  return { was, now };
}

/**
 * 壓縮器會讓尺上每一點小聲多少（dB，0 或負值）。gains 是每一小段逐段平衡補的量。
 * 給了 ride 就連往上補的一起算（可能是正的）；c = null 是壓縮器沒開。
 *
 * 照運算核心的做法在 5 毫秒一格的峰值上跑一遍，再照每一格的能量平均回 3 秒。
 * 是估的：降噪、齒音、EQ 沒算進去，一格裡面波形的起伏用 SEEN_BELOW_PEAK_DB 概括。
 */
export function squeezed(units: readonly Unit[], gains: readonly number[], a: LocalAnalysis, c: Squeeze | null, points: readonly Point[], ride: Ride | null = null): number[] {
  // 沒有壓也沒有補：一點都不會變
  if (!c && !ride) return points.map(() => 0);
  const { was, now } = energies(units, gains, a, c, ride);
  return points.map(({ sec }) => {
    let [b, q] = [0, 0];
    for (let s = Math.max(0, sec - 3); s < sec; s++) [b, q] = [b + was[s], q + now[s]];
    return b > 0 && q > 0 ? 10 * Math.log10(q / b) : 0;
  });
}

/** 逐段平衡離想要的差距在這以內，就不必動用壓縮器。 */
const CLOSE_DB = 0.5;
/** 壓縮比到這裡還算自然；要更大才夠的話，先試試把臨界值往下放。 */
const GENTLE_RATIO = 3;
/** 臨界值一次往下放多少、最多放幾次。 */
const LOWER_DB = 3;
const LOWER_TIMES = 3;

type Range = readonly [min: number, max: number, step: number];

/** 說話的大小聲差在這以內就算平穩：不用一直調音量，又不到死板。 */
export const COMFY_DB = 6;
/** 壓縮比超過這個就聽得出在壓：寧可差距放寬一點。 */
const HEAVY_RATIO = 4;
/** 最多放寬到這裡。 */
const LOOSEST_DB = 8;

/**
 * 自動調整挑的大小聲差距。nowDb：不指定時調完差多少；ratioFor：指定某個差距時壓縮器要用多大的比（null = 用不到壓縮器）。
 * 已經夠平回 0（不指定）；不夠就指定 6，要壓很兇才到得了的放寬到 7、8。
 */
export function comfyRange(nowDb: number, ratioFor: (wantDb: number) => number | null): number {
  if (nowDb <= COMFY_DB + CLOSE_DB) return 0;
  for (let want = COMFY_DB; want < LOOSEST_DB; want++) {
    const ratio = ratioFor(want);
    if (ratio === null || ratio <= HEAVY_RATIO) return want;
  }
  return LOOSEST_DB;
}

/** 小聲那一頭在壓縮器看來多大聲：臨界值從這裡開始找。level 是尺上每一點補完之後的響度。 */
function quietEnd(units: readonly Unit[], gains: readonly number[], a: LocalAnalysis, points: readonly Point[], level: readonly number[]): number {
  // 壓縮器看的不是響度：整集「它看到的比響度高多少」的中間值，加到小聲那一頭的響度上
  const top = loudest(units, gains, a);
  const above = points.map((p, i) => (top[Math.max(0, p.sec - 3)] + top[Math.max(0, p.sec - 2)] + top[Math.max(0, p.sec - 1)]) / 3 - level[i]).sort((x, y) => x - y);
  return pick([...level].sort((x, y) => x - y), 0.05) + pick(above, 0.5);
}

/** 壓縮器轉到底，大小聲最平能收到差幾 dB：aimSqueeze 找不到更平的了。 */
export function flattestDb(units: readonly Unit[], gains: readonly number[], a: LocalAnalysis, points: readonly Point[], c: Pick<Squeeze, "attackMs" | "releaseMs">, limits: { threshold: Range; ratio: Range }): number {
  const level = points.map((p) => p.lufs + gains[p.unit]);
  if (level.length < 2) return 0;
  const threshold = Math.max(limits.threshold[0], Math.min(limits.threshold[1], quietEnd(units, gains, a, points, level) - LOWER_TIMES * LOWER_DB));
  const cut = squeezed(units, gains, a, { ...c, threshold, ratio: limits.ratio[1] }, points);
  return spreadDb(level.map((v, i) => v + cut[i]));
}

/**
 * 壓縮器要多用力，說話的大小聲才會只差 wantDb。逐段平衡自己就到了回 null。
 *
 * 臨界值先放在小聲那一頭（那裡幾乎不壓），找剛好夠的壓縮比；比要到很大才夠，就把臨界值往下放再找，
 * 寧可壓得廣一點、輕一點。轉到底還不夠就用最接近的那一組。
 */
export function aimSqueeze(
  units: readonly Unit[],
  gains: readonly number[],
  a: LocalAnalysis,
  wantDb: number,
  c: Pick<Squeeze, "attackMs" | "releaseMs">,
  limits: { threshold: Range; ratio: Range },
): Pick<Squeeze, "threshold" | "ratio"> | null {
  const points = voiced(units, a);
  const level = points.map((p) => p.lufs + gains[p.unit]);
  if (points.length < 2 || spreadDb(level) <= wantDb + CLOSE_DB) return null;
  const quiet = quietEnd(units, gains, a, points, level);
  const [tLo, tHi, tStep] = limits.threshold;
  const [rLo, rHi, rStep] = limits.ratio;
  const last = Math.round((rHi - rLo) / rStep);
  let best: { threshold: number; ratio: number; left: number } | null = null;
  for (let n = 0; n <= LOWER_TIMES; n++) {
    const threshold = Math.max(tLo, Math.min(tHi, Math.round((quiet - n * LOWER_DB) / tStep) * tStep));
    const after = (ratio: number) => {
      const cut = squeezed(units, gains, a, { ...c, threshold, ratio }, points);
      return spreadDb(level.map((v, i) => v + cut[i]));
    };
    // 壓縮比越大差距越小：對半找最小的那一格
    let [lo, hi] = [1, last];
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (after(rLo + mid * rStep) <= wantDb + CLOSE_DB / 2) hi = mid;
      else lo = mid + 1;
    }
    const ratio = rLo + lo * rStep;
    const left = after(ratio);
    // 比小的優先；都轉到底了就挑剩下差距最小的
    if (!best || ratio < best.ratio || (ratio === best.ratio && left < best.left)) best = { threshold, ratio, left };
    if (ratio <= GENTLE_RATIO) break;
  }
  return best && { threshold: best.threshold, ratio: best.ratio };
}

/** 小聲的地方補到底時，壓縮比放輕到這裡。 */
const EASED_RATIO = 3;

/**
 * 小聲的地方已經一個字一個字補上來了，壓縮器就不用再壓那麼兇：臨界值跟著往上、壓縮比慢慢放輕。
 * 換氣聲和底噪是被它推上來的，放輕之後就退回去。hard 是不補的時候該用的力，rideDb 是最多補幾 dB。
 */
export function easeOff(hard: Pick<Squeeze, "threshold" | "ratio">, rideDb: number, limits: { threshold: Range; ratio: Range }): Pick<Squeeze, "threshold" | "ratio"> {
  const part = Math.max(0, Math.min(1, (rideDb - RIDE_FROM_DB) / (RIDE_FULL_DB - RIDE_FROM_DB)));
  const snap = (v: number, [lo, hi, step]: Range) => Math.max(lo, Math.min(hi, Math.round(v / step) * step));
  const slope = (r: number) => 1 - 1 / r;
  const ratio = hard.ratio <= EASED_RATIO ? hard.ratio : 1 / (1 - (slope(hard.ratio) * (1 - part) + slope(EASED_RATIO) * part));
  return { threshold: snap(hard.threshold + rideDb / 2, limits.threshold), ratio: snap(ratio, limits.ratio) };
}
