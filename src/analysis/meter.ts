// 最後更新：2027-01-02 17:43（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：整集平均響度只算一次
// 響度數字的判斷：離目標多遠、選取的這段跟整集差多少。
//
// 即時的數字由播放器量（engine/player 的 heardLevels），這裡只管怎麼解讀。

import type { LocalAnalysis } from "./peaks";

/** LUFS 的無聲下限。ffmpeg 對全靜音會回 -inf / -70 以下，畫面上一律當「靜音」。 */
export const SILENCE_LUFS = -70;

export type MeterVerdict = "silent" | "quiet" | "ok" | "loud";

/**
 * 最近 3 秒的響度離目標多遠。
 *
 * 用 3 秒不用瞬間值：瞬間值每 100 ms 就跳好幾 dB，會一直在紅黃綠之間閃。
 */
export function verdict(lufs: number, targetLufs: number, tolerance = 3): MeterVerdict {
  if (!(lufs > SILENCE_LUFS)) return "silent";
  const d = lufs - targetLufs;
  if (d < -tolerance) return "quiet";
  if (d > tolerance) return "loud";
  return "ok";
}

/** 一段範圍的平均（能量平均，不是 dB 直接平均 —— 後者會被安靜的部分拉低太多）。 */
export function meanLufs(a: LocalAnalysis | null | undefined, fromMs: number, toMs: number): number {
  if (!a || a.nWin === 0 || toMs <= fromMs) return SILENCE_LUFS;
  const lo = Math.max(0, Math.floor(fromMs / a.hopMs));
  // toMs 是**開區間**的右端：用 floor(toMs/hop) 會把「起點剛好在 toMs」的那個視窗
  // 也算進來，等於多讀了範圍外的一格。短選取上這一格足以改變結論。
  // （loudness/gating.ts 的 integratedLufs 本來就是這樣寫的，兩邊要一致。）
  const hi = Math.min(a.nWin - 1, Math.floor((toMs - 1) / a.hopMs));
  let sum = 0;
  let n = 0;
  for (let i = lo; i <= hi; i++) {
    const v = a.win[i * 3];
    if (!Number.isFinite(v) || v <= SILENCE_LUFS) continue;
    sum += Math.pow(10, v / 10);
    n++;
  }
  return n === 0 ? SILENCE_LUFS : 10 * Math.log10(sum / n);
}

/** 整集的平均。分析檔量好就不會再變，只算一次：選字的時候每動一格都要拿來比。 */
const episodes = new WeakMap<LocalAnalysis, number>();
function episodeLufs(a: LocalAnalysis): number {
  let v = episodes.get(a);
  if (v === undefined) episodes.set(a, (v = meanLufs(a, 0, a.durationMs)));
  return v;
}

/** 給表格 / 條狀圖用：把 LUFS 映到 0–1（−40 LUFS 以下都當 0）。 */
export function meterFraction(lufs: number, floor = -40, ceil = -5): number {
  if (!Number.isFinite(lufs) || lufs <= floor) return 0;
  return Math.min(1, Math.max(0, (lufs - floor) / (ceil - floor)));
}

export interface RangeLoudness {
  /** 這段的平均響度（LUFS）；量不到回 SILENCE_LUFS。 */
  lufs: number;
  /** 跟整集比差幾 LU（正數＝比整集大聲）。整集量不到時是 null。 */
  vsEpisodeLu: number | null;
  /** 跟目標比差幾 LU。 */
  vsTargetLu: number;
  silent: boolean;
}

/**
 * 選取範圍的響度，以及它跟整集、跟目標的差距。
 *
 * **重點是「差多少」不是絕對值。** 剪的時候會問的是「來賓這段是不是比整集小聲」——
 * 一個 −22 LUFS 的數字本身回答不了那個問題，要跟整集比才知道。
 *
 * 整集的基準用同一支 `meanLufs` 算（能量平均、跳過靜音），兩邊定義一致才比得起來。
 */
export function rangeLoudness(
  a: LocalAnalysis | null | undefined,
  fromMs: number,
  toMs: number,
  targetLufs: number,
): RangeLoudness {
  const lufs = meanLufs(a, fromMs, toMs);
  const whole = a ? episodeLufs(a) : SILENCE_LUFS;
  const silent = lufs <= SILENCE_LUFS;
  return {
    lufs,
    vsEpisodeLu: silent || whole <= SILENCE_LUFS ? null : lufs - whole,
    vsTargetLu: silent ? 0 : lufs - targetLufs,
    silent,
  };
}
