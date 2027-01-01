// 最後更新：2027-01-02 06:51（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：新檔：每一套主題的錯誤訊息都讀得清楚
import { describe, expect, it } from "vitest";
import { buildAppVars, THEMES } from "./themes";

const rgb = (v: string) => v.split(" ").map(Number);
const over = (top: number[], under: number[], a: number) => top.map((x, i) => x * a + under[i] * (1 - a));
const lum = (c: number[]) => c.map((v) => v / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)).reduce((s, x, i) => s + x * [0.2126, 0.7152, 0.0722][i], 0);
const contrast = (a: number[], b: number[]) => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

describe("錯誤訊息的紅字", () => {
  it.each(THEMES.map((d) => [d.id, d] as const))("%s：在每一種底色上都有 4.5 以上", (_, d) => {
    const v = buildAppVars(d);
    for (const bg of ["--c-well", "--c-inset", "--c-app", "--c-panel", "--c-bar", "--c-elevated"]) {
      expect(contrast(rgb(v["--c-danger-ink"]), rgb(v[bg]))).toBeGreaterThanOrEqual(4.5);
      // 淡紅底的那幾個（對話泡泡、上面的提醒）
      expect(contrast(rgb(v["--c-danger-ink"]), over(rgb(v["--c-danger"]), rgb(v[bg]), 0.1))).toBeGreaterThanOrEqual(4.5);
    }
  });
  it("還是紅的：按鈕、圖示的紅色沒有動", () => {
    for (const d of THEMES) {
      const v = buildAppVars(d);
      const [r, g, b] = rgb(v["--c-danger-ink"]);
      expect(r - Math.max(g, b)).toBeGreaterThan(40);
      expect(d.danger).toBe(d.dark ? "#E5645A" : "#CB3A2A");
    }
  });
});
