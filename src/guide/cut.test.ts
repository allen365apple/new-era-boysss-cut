// 最後更新：2027-01-02 15:53（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：新增：剪字那一課剪完之後的每一種走法，都走得下去
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useEdits, type Patch } from "../store/edits";
import { usePlayback } from "../store/playback";
import { lessonOf, type Base } from "./lessons";
import { useGuide } from "./progress";

const rect = { left: 10, top: 10, right: 60, bottom: 30, width: 50, height: 20 };
/** 畫面上的東西，只做這一課會看的。 */
const node = (over: object = {}) => ({ getBoundingClientRect: () => rect, closest: () => null, dataset: {}, textContent: "", querySelector: () => null, querySelectorAll: () => [], ...over });
const page = { mark: null as string | null, bar: null as "arrows" | "plain" | null };
const list = (q: string) => {
  if (q === "[data-testid=transcript]") return [node()];
  if (q.endsWith("[data-cut]")) return page.mark === null ? [] : [node({ textContent: page.mark, dataset: { cut: "0" } })];
  if (!q.endsWith("[data-cutbar]") || !page.bar) return [];
  const some = page.bar === "arrows" ? [node(), node()] : [];
  return [node({ dataset: { cutbar: "0" }, querySelector: (x: string) => (x === "[data-hear]" ? node() : (some[0] ?? null)), querySelectorAll: () => some })];
};
vi.stubGlobal("Element", class {});
vi.stubGlobal("document", { querySelectorAll: list, querySelector: (q: string) => list(q)[0] ?? null });

const lesson = lessonOf("cut")!;
const base = (): Base => ({ top: undefined, len: 0, at: 0, note: undefined });
/** 教學就是這樣挑現在這一步的：第一個還沒做到的。 */
const now = () => lesson.steps().find((s) => !useGuide.getState().acks.includes(s.id) && !s.done(base(), 0));
const did = (merge: string) => useEdits.setState((s) => ({ past: [...s.past, { merge, before: { timeline: {} }, after: { timeline: {} } } as unknown as Patch] }));

beforeEach(() => {
  Object.assign(page, { mark: null, bar: null });
  useGuide.setState({ acks: [] });
  useEdits.setState({ past: [] });
  usePlayback.setState({ preview: null });
  lesson.start!();
});
afterEach(() => void now());

it("框字 → 剪掉 → 點開「⋯」→ 聽 → 真的按一次小箭頭才算完成", () => {
  expect(now()?.id).toBe("cut.pick");
  did("cut");
  page.mark = "⋯";
  now();
  expect(now()).toMatchObject({ id: "cut.open", title: "剪掉的字收進「⋯」了", skip: true });
  page.bar = "arrows";
  expect(now()).toMatchObject({ id: "cut.nudge", title: "聽聽看接得順不順", skip: true });
  usePlayback.setState({ preview: { startMs: 0, endMs: 1 } });
  now();
  expect(now()).toMatchObject({ id: "cut.nudge", title: "切到字了，就挪一點", skip: true });
  // 只聽不按，不會自己過去
  usePlayback.setState({ preview: null });
  expect(now()?.next).toBeUndefined();
  did("nudge:1");
  now();
  expect(now()).toMatchObject({ id: "cut.nudge", next: "知道了" });
  useGuide.setState({ acks: ["cut.nudge"] });
  expect(now()).toBeUndefined();
});

it("剪了一整句：記號上是劃掉的字，不說「⋯」", () => {
  did("cut");
  page.mark = "今天天氣很好";
  now();
  expect(now()?.title).toBe("劃掉的字就是剪掉的");
});

it("再做一次：上次挪過的、上次還開著的那一列，都不算這次的", () => {
  did("cut");
  did("nudge:1");
  page.bar = "arrows";
  lesson.start!();
  did("cut");
  page.mark = "⋯";
  now();
  expect(now()?.id).toBe("cut.open");
  // 剪完馬上復原，更早的那一次挪動也不算
  useEdits.setState((s) => ({ past: s.past.slice(0, -1) }));
  page.bar = null;
  now();
  page.bar = "arrows";
  expect(now()).toMatchObject({ id: "cut.nudge", title: "聽聽看接得順不順" });
});

it("不能挪的接點：聽完按「知道了」就過", () => {
  did("cut");
  Object.assign(page, { mark: "⋯", bar: "plain" });
  now();
  expect(now()).toMatchObject({ id: "cut.nudge", next: "知道了" });
});

it("記號捲到外面、或剪掉的又放回來了：講一聲，不卡住", () => {
  did("cut");
  now();
  expect(now()).toMatchObject({ id: "cut.back", next: "知道了" });
  useGuide.setState({ acks: ["cut.back"] });
  expect(now()).toBeUndefined();
});

it("沒點開就跳過：裡面的也不教了", () => {
  did("cut");
  page.mark = "⋯";
  now();
  useGuide.setState({ acks: ["cut.open"] });
  expect(now()).toBeUndefined();
  // 跳過之後記號又不見了，也不會再多一張
  page.mark = null;
  expect(now()).toBeUndefined();
});
