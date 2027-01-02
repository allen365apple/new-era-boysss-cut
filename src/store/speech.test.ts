// 最後更新：2027-01-02 14:29（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：加上選單順序
import { describe, expect, it } from "vitest";
import type { SpeechModel } from "../api";
import { byAdvice, HOUR_MS, waitFor, waitText } from "./speech";

const m = (name: string, more: Partial<SpeechModel> = {}): SpeechModel => ({ name, path: null, size_mb: 1, partial_mb: 0, known: true, ...more });
const MIN = 60_000;

describe("選單的順序", () => {
  const rows = [m("large-v3"), m("large-v3-turbo"), m("medium"), m("small"), m("my-zh", { known: false })];
  const names = (suggested?: string) => byAdvice({ rows, active: 0, foreign: [], suggested }).map((x) => x.name);
  it("照推薦排，跟有沒有下載無關；自己的放最後", () => expect(names("large-v3-turbo")).toEqual(["large-v3-turbo", "large-v3", "small", "medium", "my-zh"]));
  it("這台電腦建議別的，那一個在最前面", () => expect(names("small")).toEqual(["small", "large-v3-turbo", "large-v3", "medium", "my-zh"]));
});

describe("辨識要多久", () => {
  it("這台電腦量過就用量過的，不管用什麼跑", () => {
    for (const d of ["apple", "nvidia", "cpu", undefined] as const) expect(waitFor(HOUR_MS, m("large-v3", { pace: 7.2 }), d)).toEqual({ ms: 8 * MIN, basis: "here" });
  });
  it("Mac 的 GPU 用實測的表；medium 沒量過，是粗估", () => {
    expect(waitFor(HOUR_MS, m("large-v3"), "apple")).toEqual({ ms: 12 * MIN, basis: "measured" });
    expect(waitFor(HOUR_MS, m("medium", { pace: null }), "apple")?.basis).toBe("rough");
  });
  it("別的電腦一律是粗估；只有處理器的慢很多", () => {
    expect(waitFor(HOUR_MS, m("small"), "nvidia")?.basis).toBe("rough");
    expect(waitFor(HOUR_MS, m("small"), undefined)?.basis).toBe("rough");
    for (const n of ["small", "medium", "large-v3-turbo", "large-v3"]) {
      const cpu = waitFor(HOUR_MS, m(n), "cpu")!;
      expect(cpu.basis).toBe("rough");
      expect(cpu.ms).toBeGreaterThan(2 * waitFor(HOUR_MS, m(n), "apple")!.ms);
    }
  });
  it("照錄音長度算，最少一分鐘", () => {
    expect(waitFor(1.5 * HOUR_MS, m("large-v3"), "apple")?.ms).toBe(18 * MIN);
    expect(waitFor(5000, m("small"), "apple")?.ms).toBe(MIN);
  });
  it("不知道的就不寫：自己的模型還沒跑過、沒有模型、沒有長度", () => {
    expect(waitFor(HOUR_MS, m("my-zh", { known: false }), "apple")).toBeNull();
    expect(waitFor(HOUR_MS, m("my-zh", { known: false, pace: 3 }), "apple")?.ms).toBe(3 * MIN);
    expect(waitFor(HOUR_MS, null, "apple")).toBeNull();
    expect(waitFor(0, m("small"), "apple")).toBeNull();
  });
  it("寫成看得懂的時間", () => expect([5, 60, 80].map((n) => waitText(n * MIN))).toEqual(["5 分鐘", "1 小時", "1 小時 20 分鐘"]));
});
