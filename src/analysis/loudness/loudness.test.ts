// 最後更新：2027-01-02 17:43（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：跟著響度區塊的新寫法改
import { describe, expect, it } from "vitest";
import type { Keep } from "../../tracks/derive";
import { blocksOf, integratedFromBlocks, integratedLufs } from "./gating";
import { levelCurve, planGains, type MeasuredUnit } from "./plan";
import { splitUnits } from "./units";

describe("gating", () => {
  it("ignores silence below the absolute gate and quiet tails below the relative gate", () => {
    expect(integratedFromBlocks([-100, -100])).toBeNull();
    expect(integratedFromBlocks([-20, -20, -20])).toBeCloseTo(-20, 5);
    // 大量 -20 與少量 -40（低於相對閘 -30）→ 結果 ≈ -20
    const v = integratedFromBlocks([-20, -20, -20, -20, -40, -40]);
    expect(v).toBeCloseTo(-20, 1);
  });
  it("integratedLufs slices windows by time", () => {
    const w = blocksOf(Float64Array.from({ length: 30 }, (_, i) => (i < 10 ? -30 : -18)));
    expect(integratedLufs(w, 100, 0, 1000)).toBeCloseTo(-30, 3);
    expect(integratedLufs(w, 100, 1000, 3000)).toBeCloseTo(-18, 3);
    expect(integratedLufs(w, 100, 5000, 6000)).toBeNull();
  });
});

describe("units", () => {
  const keep = (id: number, s: number, e: number): Keep => ({ id, clipId: `c${id}`, srcStartMs: s, srcEndMs: e, outStartMs: 0, outEndMs: 0 });
  it("splits long keeps at silences without crossing keep boundaries", () => {
    const keeps = [keep(0, 0, 40_000), keep(1, 50_000, 52_000)];
    const vad = [{ startMs: 0, endMs: 14_000 }, { startMs: 14_400, endMs: 27_000 }, { startMs: 27_300, endMs: 40_000 }, { startMs: 50_000, endMs: 52_000 }];
    const u = splitUnits(keeps, vad, 15_000);
    expect(u.map((x) => [x.keepId, x.startMs, x.endMs])).toEqual([
      [0, 0, 14_200],
      [0, 14_200, 27_150],
      [0, 27_150, 40_000],
      [1, 50_000, 52_000],
    ]);
  });
  it("hard-splits when there is no silence", () => {
    const u = splitUnits([keep(0, 0, 32_000)], [{ startMs: 0, endMs: 32_000 }], 15_000);
    expect(u.map((x) => x.endMs)).toEqual([15_000, 30_000, 32_000]);
  });
});

describe("planGains", () => {
  const mk = (id: number, keepId: number, lufs: number | null, peakDb = -10): MeasuredUnit => ({ id, keepId, startMs: id * 1000, endMs: id * 1000 + 1000, lufs, peakDb });
  it("pulls units toward target with clamp, peak guard, smoothing and step limit", () => {
    const g = planGains([mk(0, 0, -16), mk(1, 0, -30), mk(2, 0, -16), mk(3, 1, null), mk(4, 1, -10, -1)]);
    expect(g[0].gainDb).toBeCloseTo(0.25 * 8, 1); // 鄰居 +12 被峰值守門壓到 +8，平滑進來 1/4
    expect(g[1].gainDb).toBeLessThanOrEqual(g[0].gainDb + 3); // 階差 ≤ 3
    expect(g[3].gainDb).toBeGreaterThanOrEqual(-3); // 靜音 0，受階差牽制
    expect(g[4].gainDb).toBeLessThanOrEqual(-2 - -1); // 峰值 -1 dB → 最多 -1 dB
  });
  it("never exceeds the peak ceiling", () => {
    const g = planGains([mk(0, 0, -40, -3)]);
    expect(g[0].gainDb).toBeLessThanOrEqual(1);
  });
});

it("跨保留段斷開：前一段的音量不影響下一段", () => {
  const mk = (id: number, keepId: number, lufs: number): MeasuredUnit => ({ id, keepId, startMs: id * 1000, endMs: id * 1000 + 1000, lufs, peakDb: -10 });
  expect(planGains([mk(0, 0, -16), mk(1, 1, -24)])[1].gainDb).toBeCloseTo(8, 1);
});

it("補的量變成整集的音量曲線：照成品時間排，兩段之間 20 毫秒換過去，一樣大的不用換", () => {
  const keep = (id: number, src: number, out: number, len: number): Keep => ({ id, clipId: `c${id}`, srcStartMs: src, srcEndMs: src + len, outStartMs: out, outEndMs: out + len });
  const gain = (id: number, keepId: number, startMs: number, gainDb: number) => ({ id, keepId, startMs, endMs: startMs + 1000, gainDb });
  // 第二段在錄音裡比較前面
  const curve = levelCurve({ gains: [gain(0, 0, 5000, 2), gain(1, 0, 8000, -1), gain(2, 1, 1000, -1), gain(3, 1, 2000, 4)], ride: null }, [keep(0, 5000, 0, 4000), keep(1, 1000, 4000, 2000)]);
  expect(curve).toEqual([{ ms: 0, db: 2 }, { ms: 2990, db: 2 }, { ms: 3010, db: -1 }, { ms: 4990, db: -1 }, { ms: 5010, db: 4 }]);
  expect(levelCurve({ gains: [], ride: null }, [])).toEqual([]);
});
