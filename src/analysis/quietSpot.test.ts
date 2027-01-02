// 最後更新：2027-01-02 14:12（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：新檔：兩個字中間要從哪裡切
import { describe, expect, it } from "vitest";
import type { LocalAnalysis } from "./peaks";
import { quietSpot } from "./quietSpot";

/** 一格 5 ms 的假波形；loud 是每一格多大聲（0–255）。後面補一大段講話和安靜，量得出這支錄音多小聲算安靜。 */
function wave(at: (ms: number) => number): LocalAnalysis {
  const n = 2000;
  const rmsU8 = Uint8Array.from({ length: n }, (_, i) => (i < 400 ? at(i * 5) : i < 1700 ? 200 : 10));
  return { version: 2, pps: 200, hopMs: 100, sampleRate: 48_000, nBuckets: n, nWin: 0, totalSamples: n * 240, durationMs: n * 5, mins: new Int8Array(n), maxs: new Int8Array(n), rmsU8, win: new Float32Array(), zx: null };
}
const [l, r] = [{ startMs: 200, endMs: 400 }, { startMs: 400, endMs: 600 }];

describe("兩個字中間從哪裡切", () => {
  it("沒有波形：照逐字稿的時間", () => expect(quietSpot(undefined, l, r)).toBe(400));
  it("時間不準：吸到旁邊真的安靜的地方，不吃到字", () => {
    const at = quietSpot(wave((ms) => (ms >= 440 && ms < 480 ? 10 : 200)), l, r);
    expect(at).toBeGreaterThan(440);
    expect(at).toBeLessThan(480);
  });
  it("有兩處安靜的：選離字縫近的", () => {
    const at = quietSpot(wave((ms) => ((ms >= 310 && ms < 340) || (ms >= 420 && ms < 450) ? 10 : 200)), l, r);
    expect(at).toBeGreaterThan(420);
  });
  it("一路都在講話：選最小聲的那一點，不超過字的中間", () => {
    expect(quietSpot(wave((ms) => (ms >= 370 && ms < 385 ? 150 : 200)), l, r)).toBeCloseTo(377.5, 0);
    // 更小聲的在字的中間點外面：不去
    const at = quietSpot(wave((ms) => (ms < 290 ? 10 : 200)), l, r);
    expect(at).toBeGreaterThan(300);
    expect(at).toBeLessThan(500);
  });
  it("逐字稿的字疊在一起：還是切在兩個字的中間點之間", () => {
    const at = quietSpot(wave(() => 200), { startMs: 200, endMs: 520 }, { startMs: 380, endMs: 600 });
    expect(at).toBeGreaterThanOrEqual(360);
    expect(at).toBeLessThanOrEqual(490);
  });
});
