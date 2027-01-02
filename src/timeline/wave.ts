// 最後更新：2027-01-02 17:17（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：波形摘要做得快一倍，開專案比較快
// 波形的預先摘要：每一層把四格併成一格，縮到看整集時一個像素也只要看幾格。
import type { LocalAnalysis } from "../analysis/peaks";

export interface WaveLevel {
  /** 一格多長。 */
  ms: number;
  mins: Int8Array;
  maxs: Int8Array;
}

export interface Wave {
  levels: WaveLevel[];
  /** 畫的時候放大幾倍：錄得小聲的檔案也看得出起伏。 */
  gain: number;
}

const cache = new WeakMap<LocalAnalysis, Wave>();

function halve(src: WaveLevel): WaveLevel {
  const [from, to] = [src.mins, src.maxs];
  const len = from.length;
  const n = Math.ceil(len / 4);
  const mins = new Int8Array(n);
  const maxs = new Int8Array(n);
  for (let i = 0; i < n; i++) {
    let lo = 127;
    let hi = -127;
    const end = Math.min(len, i * 4 + 4);
    for (let k = i * 4; k < end; k++) {
      lo = Math.min(lo, from[k]);
      hi = Math.max(hi, to[k]);
    }
    mins[i] = lo;
    maxs[i] = hi;
  }
  return { ms: src.ms * 4, mins, maxs };
}

/** 開大開小聲之後波形要放大幾倍。頂到軌道的邊就看不出差別了，最多四倍。 */
export const scaleOf = (db: number) => Math.min(4, 10 ** (db / 20));

export function waveOf(a: LocalAnalysis): Wave {
  const hit = cache.get(a);
  if (hit) return hit;
  const levels: WaveLevel[] = [{ ms: 1000 / a.pps, mins: a.mins, maxs: a.maxs }];
  while (levels[levels.length - 1].mins.length > 512) levels.push(halve(levels[levels.length - 1]));
  // 用「大部分時候的最大聲」當基準，一聲爆音不會讓整集都變扁
  const ref = levels[Math.min(3, levels.length - 1)];
  const loud = Int16Array.from(ref.maxs, (v, i) => Math.max(v, -ref.mins[i])).sort();
  const top = loud.length ? loud[Math.floor((loud.length - 1) * 0.98)] : 127;
  const wave = { levels, gain: Math.min(4, Math.max(1, 115 / Math.max(1, top))) };
  cache.set(a, wave);
  return wave;
}

/** 一個像素代表 msPerPx 時該看哪一層。 */
export function levelFor(w: Wave, msPerPx: number): WaveLevel {
  let best = w.levels[0];
  for (const l of w.levels) if (l.ms <= msPerPx) best = l;
  return best;
}

/** [fromMs, toMs) 的最低與最高（-127..127），寫進 out 省得每個像素配一個陣列。 */
export function peakIn(l: WaveLevel, fromMs: number, toMs: number, out: [number, number]): void {
  const last = l.mins.length - 1;
  const a = Math.max(0, Math.min(last, Math.floor(fromMs / l.ms)));
  const b = Math.max(a, Math.min(last, Math.ceil(toMs / l.ms) - 1));
  let lo = 127;
  let hi = -127;
  for (let i = a; i <= b; i++) {
    if (l.mins[i] < lo) lo = l.mins[i];
    if (l.maxs[i] > hi) hi = l.maxs[i];
  }
  out[0] = lo;
  out[1] = hi;
}
