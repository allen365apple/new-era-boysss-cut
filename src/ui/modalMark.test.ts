// 最後更新：2027-01-02 14:07（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：新增：蓋住整個畫面的視窗都要標 aria-modal，教學卡才會讓開
import { expect, it } from "vitest";

const files = import.meta.glob("../**/*.tsx", { query: "?raw", import: "default", eager: true }) as Record<string, string>;

it("鋪黑底的視窗都走 ui/Modal（或自己標 aria-modal），不然教學卡會蓋在上面", () => {
  const bare = Object.entries(files).filter(([, s]) => /fixed inset-0[^"`]*bg-black/.test(s) && !/aria-modal="true"/.test(s));
  expect(bare.map(([f]) => f)).toEqual([]);
});
