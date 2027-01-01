// 最後更新：2027-01-02 06:51（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：新檔：第一次加交叉淡化才說明，練習場不算
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const info = vi.fn();
vi.mock("../ui", () => ({ toast: { info: (m: string) => info(m) } }));

import { usePractice } from "../guide/flag";
import { explainXfadeOnce } from "./xfadeHint";

beforeEach(() => {
  const kept = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) });
  info.mockClear();
  usePractice.setState({ on: false });
});
afterEach(() => vi.unstubAllGlobals());

it("第一次講，之後不再講", () => {
  explainXfadeOnce();
  explainXfadeOnce();
  expect(info).toHaveBeenCalledTimes(1);
});
it("練習場裡不講，回到自己的錄音第一次還是會講", () => {
  usePractice.setState({ on: true });
  explainXfadeOnce();
  expect(info).not.toHaveBeenCalled();
  usePractice.setState({ on: false });
  explainXfadeOnce();
  expect(info).toHaveBeenCalledTimes(1);
});
it("瀏覽器不讓存東西：不講，免得每次都跳", () => {
  vi.stubGlobal("localStorage", { getItem: () => { throw new Error("denied"); } });
  explainXfadeOnce();
  expect(info).not.toHaveBeenCalled();
});
