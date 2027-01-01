// 最後更新：2027-01-02 06:51（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：新檔：用別的方式復原了，那則「復原」提示就收掉；別的修改不影響
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../api", () => ({ api: {}, errMessage: String }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(), save: vi.fn() }));

import { useEdits } from "../store/edits";
import { useUi } from "../ui";
import { withUndoToast } from "./undoToast";

const edits = useEdits.getState;
const shown = () => useUi.getState().toasts.map((x) => x.text);
const mark = (ms: number) => void edits().addMarker("m", ms);

beforeEach(() => {
  vi.useFakeTimers();
  useEdits.setState({ timelines: {}, effects: {}, markers: {}, sections: {}, past: [], future: [] });
  useUi.setState({ toasts: [] });
});
afterEach(() => vi.useRealTimers());

describe("做完一件事的「復原」提示", () => {
  it("按 ⌘Z 退掉了：提示跟著不見", async () => {
    await withUndoToast("加好了", () => mark(1000));
    expect(shown()).toEqual(["加好了"]);
    edits().undo();
    expect(shown()).toEqual([]);
  });
  it("之後又做了別的事、只退那件事：提示還在", async () => {
    await withUndoToast("加好了", () => mark(1000));
    mark(2000);
    edits().undo();
    expect(shown()).toEqual(["加好了"]);
    edits().undo();
    expect(shown()).toEqual([]);
  });
  it("連做兩件、退一件：只收後面那則", async () => {
    await withUndoToast("第一件", () => mark(1000));
    await withUndoToast("第二件", () => mark(2000));
    edits().undo();
    expect(shown()).toEqual(["第一件"]);
  });
  it("按提示上的「復原」：退一次就好，提示也收掉", async () => {
    await withUndoToast("加好了", () => mark(1000));
    useUi.getState().toasts[0].action!.onClick();
    expect(edits().past).toHaveLength(0);
    expect(shown()).toEqual([]);
  });
  it("沒有人理它：時間到自己不見，也不再盯著剪輯", async () => {
    await withUndoToast("加好了", () => mark(1000));
    vi.advanceTimersByTime(7000);
    expect(shown()).toEqual([]);
    expect(() => edits().undo()).not.toThrow();
  });
  it("什麼都沒改到：不跳提示", async () => {
    await withUndoToast("加好了", () => {});
    expect(shown()).toEqual([]);
  });
});
