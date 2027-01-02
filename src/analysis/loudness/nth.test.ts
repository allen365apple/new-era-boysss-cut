// 最後更新：2027-01-02 17:43（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：新增：跟整個排序挑到的一樣
import { describe, expect, it } from "vitest";
import { nth } from "./nth";

describe("nth：不整個排序也要挑到同一個數", () => {
  it("各種長度、有重複的數、已經排好的都一樣", () => {
    let seed = 1;
    const rand = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    for (let n = 1; n <= 200; n++) {
      const x = Float64Array.from({ length: n }, (_, i) => (n % 3 === 0 ? i : n % 3 === 1 ? Math.floor(rand() * 5) : rand()));
      const sorted = Float64Array.from(x).sort();
      for (const p of [0, 0.02, 0.05, 0.5, 0.9, 0.95, 1]) expect(nth(Float64Array.from(x), p)).toBe(sorted[Math.round((n - 1) * p)]);
    }
  });
});
