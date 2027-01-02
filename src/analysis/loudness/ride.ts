// 最後更新：2027-01-02 17:43（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：哪裡小聲只看一次；曲線直接合併、不整個排序
// 「小聲拉大」拉到後半段用的：逐段平衡一段最長 15 秒，同一段裡有人大聲有人小聲時整段一起動，
// 小聲的那句反而被帶得更小；壓縮器轉到底又會把換氣聲和底噪一起推上來。
// 這裡改成 50 毫秒看一次，只在有人說話、而且比較小聲的那一刻往上補。
//
// 換氣和小聲說話差不多大聲，光看音量分不出來。分得出來的是分析檔裡「第一個零交越多久才出現」：
// 說話有音高，要等久一點；氣音很快就出現。拿真的錄音對過（用自相關找音高當標準答案），
// 挑對的機會（AUC）是 0.96 到 0.98，只看音量是 0.87 到 0.89。
import type { GainPoint } from "../../engine/duck";
import type { Keep } from "../../tracks/derive";
import type { LocalAnalysis } from "../peaks";
import { nth } from "./nth";
import type { Unit } from "./units";

/** 幾毫秒一格。 */
const CELL_MS = 50;
/** 最多補幾 dB，拉到底。再多量起來沒有差別。 */
export const RIDE_FULL_DB = 20;
/** 起步就補這麼多：比這少會被壓縮器吃掉，聽不出來。 */
export const RIDE_FROM_DB = 6;

/** 每一格（素材時間）往上補幾 dB。 */
export interface Ride {
  cellMs: number;
  db: Float32Array;
}

const POWER = Float64Array.from({ length: 256 }, (_, v) => 10 ** ((-60 + (v / 255) * 60) / 10));
const toDb = (p: number) => 10 * Math.log10(Math.max(p, 1e-9));
/** 從 lo 到 hi 由 0 漸漸變 1。 */
const fade = (v: number, lo: number, hi: number) => Math.max(0, Math.min(1, (v - lo) / (hi - lo)));

/** 前後各 r 格一起平均。 */
function blur(x: Float64Array, r: number): Float64Array {
  const sum = new Float64Array(x.length + 1);
  for (let i = 0; i < x.length; i++) sum[i + 1] = sum[i] + x[i];
  const out = new Float64Array(x.length);
  for (let i = 0; i < x.length; i++) {
    const a = Math.max(0, i - r);
    const b = Math.min(x.length, i + r + 1);
    out[i] = (sum[b] - sum[a]) / (b - a);
  }
  return out;
}

/** 比 min 大的那些；給了 used 就只看用到的格子。 */
function above(x: Float64Array, min: number, used?: Uint8Array): Float64Array {
  const out = new Float64Array(x.length);
  let n = 0;
  for (let i = 0; i < x.length; i++) if (x[i] > min && (!used || used[i])) out[n++] = x[i];
  return out.subarray(0, n);
}

/** 補到說話比較大聲的那一成為止。 */
const LOUD_END = 0.9;
/** 比說話的中間值小這麼多，再小就不當成說話。 */
const FAR_BELOW_DB = 32;
/** 氣音和說話的分界（毫秒）：第一個上升零交越平均多久才出現。 */
const [BREATH_MS, VOICE_MS] = [0.52, 0.94];

/** 每一格原本多大聲（dB）、第一個零交越平均多久才出現（毫秒）。 */
interface Cells {
  plain: Float64Array;
  wait: Float64Array;
}

/** 分析檔量好就不會再變，兩小時有一百四十多萬格：只看一次，之後每剪一刀、每拉一格拉桿都用這一份。 */
const cells = new WeakMap<LocalAnalysis, Cells>();

function cellsOf(a: LocalAnalysis): Cells {
  const had = cells.get(a);
  if (had) return had;
  const per = Math.max(1, Math.round((a.pps * CELL_MS) / 1000));
  const n = Math.ceil(a.nBuckets / per);
  const [power, cross] = [new Float64Array(n), new Float64Array(n)];
  const longest = 1000 / a.pps;
  for (let c = 0; c < n; c++) {
    const [from, to] = [c * per, Math.min(a.nBuckets, (c + 1) * per)];
    for (let i = from; i < to; i++) {
      power[c] += POWER[a.rmsU8[i]] / (to - from);
      // 舊的分析檔沒有零交越：當成說話，只看音量
      cross[c] += (a.zx ? (a.zx[i] === 255 ? longest : (a.zx[i] * 1000) / a.sampleRate) : VOICE_MS) / (to - from);
    }
  }
  const made = { plain: blur(power, 2).map(toDb), wait: blur(cross, 2) };
  cells.set(a, made);
  return made;
}

/** 每一格離大聲的那一成還差幾 dB，還有它像不像在說話（0..1：夠不夠大聲、是不是氣音）。 */
export interface Lack {
  db: Float64Array;
  loud: Float64Array;
  voice: Float64Array;
}

/**
 * 哪裡比較小聲、小多少。gains 是每一小段逐段平衡補的量。沒有人說話、分不出來的時候回 null。
 * 跟最多要補幾 dB 無關，所以拖拉桿時不用重看一次。
 */
export function lackOf(units: readonly Unit[], gains: readonly number[], a: LocalAnalysis): Lack | null {
  if (!a.nBuckets) return null;
  const { plain, wait } = cellsOf(a);
  const n = plain.length;
  const level = new Float64Array(n);
  const used = new Uint8Array(n);
  units.forEach((u, k) => {
    const end = Math.min(n, Math.ceil(u.endMs / CELL_MS));
    for (let c = Math.max(0, Math.floor(u.startMs / CELL_MS)); c < end; c++) {
      const v = plain[c] + gains[k];
      // 同一格會來兩次：這段素材複製過，或剛好在兩小段的交界。照比較大聲的那份算，不會補過頭
      level[c] = used[c] ? Math.max(level[c], v) : v;
      used[c] = 1;
    }
  });
  const all = above(level, -Infinity, used);
  if (!all.length) return null;
  // 說話的樣子：先把底噪那一頭拿掉，再拿掉離中間太遠的
  const floor = nth(all, 0.02);
  const loud = above(all, floor + 15);
  if (!loud.length) return null;
  const mid = nth(loud, 0.5);
  const top = nth(above(loud, mid - 15), LOUD_END);
  const quiet = Math.max(floor, mid - FAR_BELOW_DB);
  const lack = { db: new Float64Array(n), loud: new Float64Array(n), voice: new Float64Array(n) };
  for (let c = 0; c < n; c++) {
    if (!used[c]) continue;
    lack.db[c] = Math.max(0, top - level[c]);
    lack.loud[c] = fade(level[c], quiet + 5, quiet + 10);
    lack.voice[c] = fade(wait[c], BREATH_MS, VOICE_MS);
  }
  return lack;
}

/** 每一格要往上補多少；mostDb 是最多補幾 dB。 */
export function rideFrom({ db, loud, voice }: Lack, mostDb: number): Ride {
  const want = new Float64Array(db.length);
  for (let c = 0; c < want.length; c++) want[c] = Math.min(mostDb, db[c]) * loud[c] * voice[c];
  return { cellMs: CELL_MS, db: new Float32Array(blur(want, 1)) };
}

export function rideOf(units: readonly Unit[], gains: readonly number[], a: LocalAnalysis, mostDb: number): Ride | null {
  const lack = mostDb > 0 ? lackOf(units, gains, a) : null;
  return lack && rideFrom(lack, mostDb);
}

/** 素材的第 ms 毫秒補多少。 */
export const rideAt = (r: Ride, ms: number): number => r.db[Math.max(0, Math.min(r.db.length - 1, Math.floor(ms / r.cellMs)))] ?? 0;

/** 素材這一段平均補多少。 */
export function rideMean(r: Ride, fromMs: number, toMs: number): number {
  const lo = Math.max(0, Math.min(r.db.length - 1, Math.floor(fromMs / r.cellMs)));
  const hi = Math.max(lo + 1, Math.min(r.db.length, Math.ceil(toMs / r.cellMs)));
  let s = 0;
  for (let c = lo; c < hi; c++) s += r.db[c];
  return s / (hi - lo);
}

/** 拉直線接起來跟原本差這麼多以內，中間的點就不用留。 */
const THIN_DB = 0.4;

/** 依時間排好的一條折線。整集十幾萬格，一格一個物件光是造出來再丟掉就要十幾毫秒，所以用數字陣列。 */
interface Line {
  ms: Float64Array;
  db: Float64Array;
  n: number;
}

/** 拿掉落在直線上的點：多半是平的。直接改 line。 */
function thin(line: Line): Line {
  const { ms, db, n } = line;
  if (n < 3) return line;
  /** 上一個留下來的點。 */
  let aMs = ms[0];
  let aDb = db[0];
  let lo = -Infinity;
  let hi = Infinity;
  let kept = 1;
  // 看第 i 點時要留的是第 i - 1 點，那一格可能已經被寫掉了，所以另外記著
  let bMs = aMs;
  let bDb = aDb;
  for (let i = 1; i < n; i++) {
    const cMs = ms[i];
    const cDb = db[i];
    const far = cMs - aMs;
    const slope = far > 0 ? (cDb - aDb) / far : Infinity;
    if (slope < lo || slope > hi) {
      ms[kept] = aMs = bMs;
      db[kept++] = aDb = bDb;
      const w = cMs - aMs;
      lo = w > 0 ? (cDb - THIN_DB - aDb) / w : -Infinity;
      hi = w > 0 ? (cDb + THIN_DB - aDb) / w : Infinity;
    } else if (far > 0) {
      lo = Math.max(lo, (cDb - THIN_DB - aDb) / far);
      hi = Math.min(hi, (cDb + THIN_DB - aDb) / far);
    }
    bMs = cMs;
    bDb = cDb;
  }
  ms[kept] = bMs;
  db[kept++] = bDb;
  return { ms, db, n: kept };
}

/** 每個保留段往上補的量接成一條（成品時間）。 */
function lineOf(ride: Ride, keeps: readonly Keep[]): Line {
  const cell = ride.cellMs;
  const first = (k: Keep) => Math.ceil(k.srcStartMs / cell - 0.5);
  let most = 0;
  for (const k of keeps) most += Math.max(0, Math.ceil(k.srcEndMs / cell + 0.5) - first(k));
  const line = { ms: new Float64Array(most), db: new Float64Array(most), n: 0 };
  let sorted = true;
  for (const k of keeps)
    for (let c = first(k); (c + 0.5) * cell < k.srcEndMs; c++) {
      const ms = k.outStartMs + (c + 0.5) * cell - k.srcStartMs;
      if (line.n && ms < line.ms[line.n - 1]) sorted = false;
      line.ms[line.n] = ms;
      line.db[line.n++] = ride.db[Math.min(ride.db.length - 1, c)];
    }
  if (sorted) return line;
  // 段跟段疊在一起，或沒照成品的順序給
  const order = Array.from({ length: line.n }, (_, i) => i).sort((x, y) => line.ms[x] - line.ms[y]);
  return { ms: Float64Array.from(order, (i) => line.ms[i]), db: Float64Array.from(order, (i) => line.db[i]), n: line.n };
}

/** 逐段音量的曲線（成品時間）再加上往上補的量：兩條一起往後走，任一條有點的地方就留一點。 */
export function addRide(base: readonly GainPoint[], ride: Ride, keeps: readonly Keep[]): GainPoint[] {
  const up = thin(lineOf(ride, keeps));
  const out: GainPoint[] = [];
  /** 兩條線各走到哪：下一個還沒到的點。 */
  let i = 0;
  let j = 0;
  while (i < base.length || j < up.n) {
    const ms = Math.min(i < base.length ? base[i].ms : Infinity, j < up.n ? up.ms[j] : Infinity);
    while (i < base.length && base[i].ms <= ms) i++;
    while (j < up.n && up.ms[j] <= ms) j++;
    const b = between(ms, i ? base[i - 1].ms : NaN, i ? base[i - 1].db : 0, i < base.length ? base[i].ms : NaN, i < base.length ? base[i].db : 0);
    const u = between(ms, j ? up.ms[j - 1] : NaN, j ? up.db[j - 1] : 0, j < up.n ? up.ms[j] : NaN, j < up.n ? up.db[j] : 0);
    out.push({ ms, db: Math.round((b + u) * 100) / 100 });
  }
  return out;
}

/** 前後兩點之間的值；有一邊沒有點（NaN）就維持另一邊的值，兩邊都沒有是 0。 */
function between(ms: number, aMs: number, aDb: number, bMs: number, bDb: number): number {
  if (Number.isNaN(aMs)) return bDb;
  return Number.isNaN(bMs) ? aDb : aDb + ((bDb - aDb) * (ms - aMs)) / (bMs - aMs);
}
