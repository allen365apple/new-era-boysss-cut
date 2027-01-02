// 最後更新：2027-01-02 14:20（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：新檔：認得同一首音樂
import { describe, expect, it } from "vitest";
import type { LocalAnalysis } from "./peaks";
import { sameSong } from "./sameSong";

/** 14 秒的假音樂：seed 不一樣就是別首，都是淡入、淡出。 */
function song(seed: number, { ms = 14_000, late = 0, db = 0 } = {}): LocalAnalysis {
  const n = ms / 5;
  const rmsU8 = Uint8Array.from({ length: n }, (_, i) => {
    const t = (i - late / 5) / 200;
    const beat = 25 * Math.sin(t * (3 + seed)) + 20 * Math.sin(t * (7.3 * seed + 1)) + 10 * Math.sin(t * 17.1 * seed);
    return Math.max(0, Math.min(255, 180 + beat - 120 * Math.max(0, 1 - t) - 120 * Math.max(0, t - ms / 1000 + 1) + db * 4.25));
  });
  return { version: 2, pps: 200, hopMs: 100, sampleRate: 48_000, nBuckets: n, nWin: 0, totalSamples: n * 240, durationMs: ms, mins: new Int8Array(n), maxs: new Int8Array(n), rmsU8, win: new Float32Array(), zx: null };
}

describe("是不是同一首", () => {
  it("重新存過：前面多一點空白、整首大小聲不同，還是同一首", () => {
    expect(sameSong(song(1), song(1))).toBe(true);
    expect(sameSong(song(1), song(1, { late: 60, db: -5 }))).toBe(true);
  });
  it("一樣長的別首、同一首剪短的：不是", () => {
    expect(sameSong(song(1), song(2))).toBe(false);
    expect(sameSong(song(1), song(1, { ms: 11_000 }))).toBe(false);
  });
});
