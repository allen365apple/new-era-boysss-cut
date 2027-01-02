// 最後更新：2027-01-02 14:12（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：新檔：按住「搬移」拖到字縫
import { beforeEach, describe, expect, it, vi } from "vitest";

const info = vi.fn();
let at = 0;
vi.mock("../api", () => ({ api: {}, errMessage: String }));
vi.mock("../ui", () => ({ toast: { error: vi.fn(), info: (m: string) => info(m), success: vi.fn(), undo: vi.fn() } }));
vi.mock("../engine/player", () => ({ heardMs: () => at, seek: (ms: number) => void (at = ms), seekSrc: vi.fn() }));

import type { Sentence, Transcript, Word } from "../analysis/types";
import type { CutRange } from "../analysis/cuts";
import { useEdits } from "../store/edits";
import { useProject } from "../store/project";
import { useTimeline } from "../store/timeline";
import { useTranscript } from "../store/transcript";
import { derivedOf } from "../tracks/current";
import { blocksOf, shownOf } from "../transcript/copies";
import { deleteSelected, duplicateSelected, markedInText } from "./actions";
import { dropGaps } from "./dropGap";
import { moveSelected, movingHead, movingRuns } from "./moveTo";

const M = "m";
/** 12 句，一句 5 個字，句子中間停 1 秒。 */
const words = Array.from({ length: 60 }, (_, i): Word => ({ id: i, segId: 0, text: String.fromCharCode(0x4e00 + i), norm: "", startMs: i * 1000 + Math.floor(i / 5) * 1000, endMs: i * 1000 + Math.floor(i / 5) * 1000 + 800, prob: 1 }));
const sentences = Array.from({ length: 12 }, (_, i): Sentence => ({ id: i, wordIds: [0, 1, 2, 3, 4].map((x) => i * 5 + x), startMs: words[i * 5].startMs, endMs: words[i * 5 + 4].endMs, endsWithQuestion: false }));
const TR = { words, sentences, segments: [], vad: [], durationMs: 72_000, language: "zh", model: "" } as Transcript;
const sel = useTimeline.getState;
const pick = (from: number, to = from) => sel().setWords({ startMs: sentences[from].startMs, endMs: sentences[to].endMs });
const blocks = () => blocksOf(TR, shownOf(TR, derivedOf(M)), derivedOf(M));
const piece = (i: number) => blocks().flatMap((p) => p.sentences).find((s) => s.id === i)!;
const order = () => blocks().flatMap((p) => p.sentences.map((s) => s.id));

beforeEach(() => {
  info.mockClear();
  useEdits.setState({ timelines: {}, effects: {}, markers: {}, sections: {}, past: [], future: [] });
  useProject.setState({ activeMediaId: M, media: [{ id: M, name: M, path: "/m", probe: { duration_ms: 72_000 } }] as never });
  useTranscript.setState({ byMedia: { [M]: TR } });
  sel().clearSelection();
});

/** 聽得到的字，照成品的先後。 */
const heard = () => {
  const d = derivedOf(M);
  return words.flatMap((w) => d.keeps.filter((k) => (w.startMs + w.endMs) / 2 >= k.srcStartMs && (w.startMs + w.endMs) / 2 < k.srcEndMs).map((k) => ({ id: w.id, at: k.outStartMs + w.startMs - k.srcStartMs, whole: w.startMs >= k.srcStartMs && w.endMs <= k.srcEndMs }))).sort((a, b) => a.at - b.at);
};
const ids = () => heard().map((x) => x.id);
const range = (a: number, b: number) => Array.from({ length: b - a }, (_, i) => a + i);
/** 拖到這個字縫放開。回有沒有搬。 */
const drop = (gap: number) => {
  const to = dropGaps(M, movingRuns() as CutRange[])(gap);
  return !!to && moveSelected(to(), { quiet: true });
};

describe("拖到字縫", () => {
  it("放到一句話中間：那句分成兩半，字都完整，長度不變；還選著它，一次復原就回來", () => {
    const was = derivedOf(M).outMs;
    pick(8);
    expect(drop(12)).toBe(true);
    expect(ids()).toEqual([...range(0, 12), ...range(40, 45), ...range(12, 40), ...range(45, 60)]);
    expect(heard().every((x) => x.whole)).toBe(true);
    expect(order()).toEqual([0, 1, 2, 8, 2 + 1e11, 3, 4, 5, 6, 7, 9, 10, 11]);
    expect(derivedOf(M).outMs).toBe(was);
    expect(markedInText()).toEqual({ startMs: sentences[8].startMs, endMs: sentences[8].endMs });
    expect(useEdits.getState().past).toHaveLength(1);
    useEdits.getState().undo();
    expect(ids()).toEqual(range(0, 60));
  });
  it("第 n 個字的後面，跟下一個字的前面是同一個地方", () => {
    pick(8);
    drop(11.5);
    const a = derivedOf(M).keeps.map((k) => [k.srcStartMs, k.srcEndMs]);
    useEdits.getState().undo();
    pick(8);
    drop(12);
    expect(derivedOf(M).keeps.map((k) => [k.srcStartMs, k.srcEndMs])).toEqual(a);
  });
  it("放到兩句之間：跟點那一句一模一樣", () => {
    pick(8);
    moveSelected(piece(2));
    const a = derivedOf(M).keeps.map((k) => [k.srcStartMs, k.srcEndMs]);
    for (const gap of [10, 9.5]) {
      useEdits.getState().undo();
      pick(8);
      expect(drop(gap)).toBe(true);
      expect(derivedOf(M).keeps.map((k) => [k.srcStartMs, k.srcEndMs])).toEqual(a);
    }
  });
  it("放回原處、放在自己中間：沒有動，也不用講", () => {
    pick(3, 4);
    for (const gap of [15, 14.5, 17, 19.5, 20, 22, 24.5, 25]) expect(drop(gap)).toBe(false);
    expect(info).not.toHaveBeenCalled();
    expect(useEdits.getState().past).toHaveLength(0);
  });
  it("最前面、最後面", () => {
    pick(8);
    drop(0);
    expect(order()[0]).toBe(8);
    drop(59.5);
    expect(order()[11]).toBe(8);
  });
  it("半句話也能搬到別句中間；搬過之後再搬，照畫面上的先後", () => {
    sel().setWords({ startMs: words[21].startMs, endMs: words[22].endMs });
    expect(drop(3)).toBe(true);
    expect(ids().slice(0, 7)).toEqual([0, 1, 2, 21, 22, 3, 4]);
    pick(8);
    // 第 22 個字的後面現在是第 3 個字，不是第 23 個
    expect(drop(22.5)).toBe(true);
    expect(ids().slice(0, 12)).toEqual([0, 1, 2, 21, 22, 40, 41, 42, 43, 44, 3, 4]);
    expect(heard().every((x) => x.whole)).toBe(true);
    expect(derivedOf(M).outMs).toBe(72_000);
  });
  it("放在剪掉的字旁邊：放在接起來的地方", () => {
    sel().setWords({ startMs: words[11].startMs, endMs: words[12].endMs });
    deleteSelected();
    const was = derivedOf(M).outMs;
    for (const gap of [10.5, 12, 13]) {
      pick(8);
      expect(drop(gap)).toBe(true);
      expect(ids().slice(9, 18)).toEqual([9, 10, 40, 41, 42, 43, 44, 13, 14]);
      expect(derivedOf(M).outMs).toBe(was);
      useEdits.getState().undo();
    }
  });
  it("複製出來的那一份裡面也放得進去", () => {
    pick(8);
    duplicateSelected();
    const d = derivedOf(M);
    const shown = shownOf(TR, d);
    expect(shown.copies).toHaveLength(1);
    pick(1);
    expect(drop(shown.copies[0].from + 2)).toBe(true);
    const at = ids().indexOf(5);
    expect(ids().slice(at - 2, at + 8)).toEqual([40, 41, 5, 6, 7, 8, 9, 42, 43, 44]);
  });
  it("一章被隔成好幾段：放在其中一段旁邊，別段過來接上", () => {
    pick(8);
    moveSelected(piece(3));
    pick(2, 4); // 中間夾著別章的第 8 句
    expect(movingRuns()).toHaveLength(2);
    expect(drop(12)).toBe(false);
    expect(drop(25)).toBe(true);
    expect(order()).toEqual([0, 1, 8, 2, 3, 4, 5, 6, 7, 9, 10, 11]);
  });
  it("滑鼠旁邊寫前幾個字", () => {
    pick(8, 9);
    expect(movingHead()).toBe(words.slice(40, 50).map((w) => w.text).join(""));
    pick(7, 9);
    expect([...movingHead()]).toHaveLength(12);
    expect(movingHead().endsWith("…")).toBe(true);
  });
});
