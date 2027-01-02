// 最後更新：2027-01-02 15:03（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：卡片講那句話的字，不講第幾句
import { beforeEach, describe, expect, it, vi } from "vitest";

const claudeSend = vi.fn(async (..._a: unknown[]) => {});
const claudeCancel = vi.fn(async (..._a: unknown[]) => {});
const claudeStructured = vi.fn();
const mcpToolResult = vi.fn(async (..._a: unknown[]) => true);
const mcpSetTools = vi.fn(async (..._a: unknown[]) => 0);
const heard: Record<string, (e: { payload: unknown }) => void> = {};
// 測試環境沒有瀏覽器的儲存空間
const kept = new Map<string, string>();
vi.stubGlobal("localStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k), clear: () => kept.clear() });

vi.mock("../api", () => ({
  api: {
    claudeSend: (...a: unknown[]) => claudeSend(...a),
    claudeCancel: (...a: unknown[]) => claudeCancel(...a),
    claudeStructured: (...a: unknown[]) => claudeStructured(...a),
    mcpToolResult: (...a: unknown[]) => mcpToolResult(...a),
    mcpSetTools: (...a: unknown[]) => mcpSetTools(...a),
  },
  errMessage: (e: unknown) => (e instanceof Error ? e.message : String(e)),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (name: string, cb: (e: { payload: unknown }) => void) => {
    heard[name] = cb;
    return () => {};
  },
}));
vi.mock("../ui", () => ({ toast: { error: vi.fn(), info: vi.fn(), success: vi.fn() } }));
vi.mock("../engine/player", () => ({ heardMs: () => 0, seek: vi.fn(), seekSrc: vi.fn() }));

import type { Transcript } from "../analysis/types";
import { textOf } from "../assistant/record";
import { derivedOf } from "../tracks/current";
import { useWebLink } from "../web/env";
import { canRedo, canUndo, installChat, joinLabels, offerOf, spotsOf, useChat } from "./chat";
import { useEdits } from "./edits";
import { useOutline } from "./outline";
import { useProject } from "./project";
import { DEFAULT_SETTINGS, useSettings } from "./settings";
import { useTranscript } from "./transcript";

const M = "m1";
const tr = (): Transcript => {
  const words = Array.from({ length: 10 }, (_, i) => ({ id: i, segId: 0, startMs: i * 1000, endMs: i * 1000 + 800, text: `字${i}`, norm: `字${i}`, prob: 1 }));
  return { words, segments: [], vad: [], language: "zh", model: "", sentences: words.map((w) => ({ id: w.id, wordIds: [w.id], startMs: w.startMs, endMs: w.endMs, endsWithQuestion: false })), durationMs: 10_000 };
};
const use = (agent_backend: string) => useSettings.setState({ s: { ...DEFAULT_SETTINGS, agent_backend } });
const chat = () => useChat.getState();
const msgs = () => chat().threads[M]?.messages ?? [];
const req = () => chat().running!.reqId;
const ev = (p: Record<string, unknown>) => heard["claude-stream"]({ payload: { req_id: req(), ...p } });
const tool = (name: string, args: unknown, id = "call1") => heard["mcp-tool-call"]({ payload: { id, name, args } });
/** 最近一次送給 AI 的那一段話、帶的記憶編號。 */
const sent = () => claudeSend.mock.calls[claudeSend.mock.calls.length - 1] as [string, string, string | null, string | null, string, string];
/** 回一句就結束。 */
const answer = (text: string, session = "s1") => {
  ev({ kind: "system", session_id: session });
  ev({ kind: "text", text });
  ev({ kind: "result", session_id: session, text });
  ev({ kind: "done", code: 0 });
};

describe("AI 對話", () => {
  beforeEach(() => {
    localStorage.clear();
    for (const f of [claudeSend, claudeCancel, claudeStructured, mcpToolResult]) f.mockClear();
    claudeStructured.mockReset();
    useChat.setState({ threads: {}, running: null, queue: {} });
    useWebLink.setState({ boots: 0 });
    useOutline.setState({ byMedia: {}, free: {}, view: {}, past: {} });
    useEdits.setState({ past: [], future: [] });
    useEdits.getState().load(M, {});
    useEdits.getState().clear(M);
    useTranscript.setState({ byMedia: { [M]: tr() } });
    useProject.setState({ activeMediaId: M, media: [{ id: M, path: "/x/a.wav", name: "a.wav", fingerprint: "", probe: null, analysis: "idle" }] } as never);
    use("claude");
    installChat();
  });

  it("啟動時登記工具，只聽一份", () => {
    installChat();
    installChat();
    expect(mcpSetTools).toHaveBeenCalledTimes(1);
    expect((mcpSetTools.mock.calls[0][0] as { name: string }[]).map((x) => x.name)).toContain("cut_sentences");
  });

  it("送出、逐字回來、記住它的記憶編號", () => {
    chat().send(M, "  這集在講什麼  ");
    expect(msgs().map((m) => m.role)).toEqual(["user", "assistant"]);
    expect(sent()[1]).toMatch(/這集在講什麼$/);
    expect(sent()[1]).toContain("〔畫面〕");
    expect(sent()[2]).toBeNull();
    expect(sent()[4]).toBe("agent");
    ev({ kind: "system", session_id: "s1" });
    ev({ kind: "text", text: "在講" });
    ev({ kind: "text", text: "貓" });
    expect(textOf(msgs()[1])).toBe("在講貓");
    ev({ kind: "result", session_id: "s1", text: "在講貓" });
    ev({ kind: "done", code: 0 });
    expect(chat().running).toBeNull();
    expect(textOf(msgs()[1])).toBe("在講貓");
    expect(msgs()[1].by).toContain("Claude");
    // 下一句帶著同一個記憶，不重複交接
    chat().send(M, "再說一次");
    expect(sent()[2]).toBe("s1");
    expect(sent()[1]).not.toContain("先前的紀錄");
  });

  it("別的對話的事件不理", () => {
    chat().send(M, "嗨");
    heard["claude-stream"]({ payload: { req_id: "別人的", kind: "text", text: "亂入" } });
    expect(textOf(msgs()[1])).toBe("");
  });

  it("AI 用工具：真的剪下去，對話裡多一行，結果回給它", () => {
    chat().send(M, "剪掉第 1 到 2 句");
    ev({ kind: "system", session_id: "s1" });
    tool("mcp__aicut__cut_sentences", { ranges: [{ from: 2, to: 3 }] });
    expect(derivedOf(M).outMs).toBeLessThan(10_000);
    expect(mcpToolResult.mock.calls[0][0]).toBe("call1");
    expect(mcpToolResult.mock.calls[0][1]).toContain("剪掉了第 2–3 句");
    expect(mcpToolResult.mock.calls[0][2]).toBeNull();
    expect(msgs()[1].parts).toMatchObject([{ kind: "step", ok: true, edit: true }]);
    ev({ kind: "text", text: "剪好了" });
    ev({ kind: "done", code: 0 });
    expect(msgs()[1].parts.map((p) => p.kind)).toEqual(["step", "text"]);
  });

  it("工具做不成：原因回給 AI，對話裡看得到，不留下復原紀錄", () => {
    chat().send(M, "剪");
    tool("cut_sentences", { ranges: [{ from: 51, to: 61 }] });
    expect(mcpToolResult.mock.calls[0][1]).toBeNull();
    expect(mcpToolResult.mock.calls[0][2]).toContain("1 到 10");
    expect(msgs()[1].parts).toMatchObject([{ kind: "step", ok: false }]);
    expect(useEdits.getState().past).toHaveLength(0);
  });

  it("沒有人在問的時候進來的工具不執行", () => {
    tool("cut_sentences", { ranges: [{ from: 2, to: 3 }] });
    expect(derivedOf(M).outMs).toBe(10_000);
    expect(mcpToolResult.mock.calls[0][2]).toContain("沒有進行中的對話");
  });

  it("一句話改了好幾處：做完併成一筆，⌘Z 一次就回來；中間夾著使用者改的不併", () => {
    const { undo } = useEdits.getState();
    const past = () => useEdits.getState().past.length;
    chat().send(M, "剪兩段");
    tool("cut_sentences", { ranges: [{ from: 2, to: 3 }] }, "a");
    tool("cut_sentences", { ranges: [{ from: 7, to: 8 }] }, "b");
    expect(past()).toBe(2);
    answer("好了");
    expect(past()).toBe(1);
    undo();
    expect(derivedOf(M).outMs).toBe(10_000);
    chat().send(M, "再剪兩段");
    tool("cut_sentences", { ranges: [{ from: 2, to: 3 }] }, "c");
    useEdits.getState().addMarker(M, 5000);
    tool("cut_sentences", { ranges: [{ from: 7, to: 8 }] }, "d");
    answer("好了");
    expect(past()).toBe(3);
  });

  it("按停：那件事到此為止，下一句告訴它哪些已經做了、不要接著做", () => {
    chat().send(M, "把贅字全部剪掉");
    ev({ kind: "system", session_id: "s1" });
    tool("cut_sentences", { ranges: [{ from: 2, to: 3 }] }, "a");
    chat().stop();
    // 停了之後才到的不做
    tool("cut_sentences", { ranges: [{ from: 7, to: 8 }] }, "late");
    expect(useEdits.getState().past).toHaveLength(1);
    chat().send(M, "中間那邊怪怪的");
    expect(sent()[1]).toMatch(/〔上一句「把贅字全部剪掉」做到一半.*不要接著做.*已經做了：.*「字1」到「字2」/);
    expect(sent()[1]).toContain("〔現在〕成品長 0:08");
    answer("哪裡怪？");
    chat().send(M, "開頭");
    expect(sent()[1]).not.toContain("做到一半");
  });

  it("只退一步：不放「全部復原」；他要全部退、中間夾著他自己改的，才列出來讓他按，按了還拿得回來", () => {
    const { getState: ed } = useEdits;
    chat().send(M, "剪");
    tool("cut_sentences", { ranges: [{ from: 2, to: 3 }] }, "a");
    answer("好了");
    ed().addMarker(M, 5000);
    chat().send(M, "再剪");
    tool("cut_sentences", { ranges: [{ from: 7, to: 8 }] }, "b");
    answer("好了");
    chat().send(M, "剛剛的復原");
    tool("undo_last", {}, "c");
    answer("退了");
    const id = () => msgs()[msgs().length - 1].id;
    const card = () => msgs()[msgs().length - 1].parts.find((p) => p.kind === "undo");
    const can = () => offerOf(id(), ed().past);
    expect([card(), can()]).toEqual([undefined, null]);
    chat().send(M, "你做的全部退掉");
    tool("undo_last", { scope: "conversation" }, "d");
    answer("中間有你自己改的");
    expect(card()).toMatchObject({ steps: [{ label: expect.stringContaining("「字1」到「字2」") }, { label: "新增標記", yours: true }] });
    expect(can()).toBe("undo");
    chat().undoMore(M, id());
    expect([ed().past.length, derivedOf(M).outMs, can(), card()]).toMatchObject([0, 10_000, "redo", { done: true }]);
    chat().undoMore(M, id());
    expect([ed().past.length, can()]).toEqual([2, "undo"]);
    ed().addMarker(M, 6000);
    expect(can()).toBeNull();
    ed().undo();
    chat().undoMore(M, id());
    chat().send(M, "嗨");
    expect(sent()[1]).toContain("退掉了 2 步");
    expect(sent()[1]).not.toContain("拿回來");
  });

  it("復原紀錄寫出做了什麼；一句話做好幾件併成一筆，也看得出是哪幾件", () => {
    chat().send(M, "剪兩段");
    tool("cut_sentences", { ranges: [{ from: 2, to: 3 }] }, "a");
    tool("cut_sentences", { ranges: [{ from: 7, to: 8 }] }, "b");
    answer("好了");
    const { past } = useEdits.getState();
    expect(past).toHaveLength(1);
    expect(past[0].label).toMatch(/「字1」到「字2」.*、.*「字6」到「字7」/);
    expect(joinLabels(["一二三四五六七八九十".repeat(4), "一二三四五六七八九十".repeat(3), "三"])).toMatch(/^一.*…等 3 個?處$/);
  });

  it("用 ⌘Z 退掉：那張卡片也標成已復原，重做就拿掉", () => {
    chat().send(M, "剪");
    tool("cut_sentences", { ranges: [{ from: 2, to: 3 }] }, "a");
    answer("好了");
    const undone = () => msgs()[1].parts.flatMap((p) => (p.kind === "step" && p.edit ? [!!p.undone] : []));
    useEdits.getState().undo();
    expect(undone()).toEqual([true]);
    useEdits.getState().redo();
    expect(undone()).toEqual([false]);
    useEdits.getState().undo();
    useEdits.getState().addMarker(M, 5000);
    expect(undone()).toEqual([true]);
  });

  it("整則復原：它做的兩個修改一次回去，下一句會告訴它", () => {
    chat().send(M, "剪兩段");
    ev({ kind: "system", session_id: "s1" });
    tool("cut_sentences", { ranges: [{ from: 2, to: 3 }] }, "a");
    tool("cut_sentences", { ranges: [{ from: 7, to: 8 }] }, "b");
    ev({ kind: "text", text: "好了" });
    ev({ kind: "done", code: 0 });
    const id = msgs()[1].id;
    expect(canUndo(id, useEdits.getState().past)).toBe(true);
    chat().undo(M, id);
    expect(derivedOf(M).outMs).toBe(10_000);
    expect(msgs()[1].parts.filter((p) => p.kind === "step").every((p) => p.kind === "step" && p.undone)).toBe(true);
    expect(canUndo(id, useEdits.getState().past)).toBe(false);
    chat().send(M, "嗯");
    expect(sent()[1]).toContain("使用者把你上一次做的修改復原了");
  });

  it("復原了又反悔：再套用回去，跟 AI 說的那句復原就不講了；之後又改過就不能再套用", () => {
    chat().send(M, "剪掉第 1 句和第 5 句");
    tool("cut_sentences", { ranges: [{ from: 2, to: 2 }] });
    tool("cut_sentences", { ranges: [{ from: 6, to: 6 }] }, "call2");
    answer("剪好了");
    const id = msgs()[1].id;
    const len = derivedOf(M).outMs;
    expect(spotsOf(M, id).length).toBeGreaterThan(0);
    chat().undo(M, id);
    expect(spotsOf(M, id)).toEqual([]);
    expect(canRedo(id, useEdits.getState().past)).toBe(true);
    chat().redo(M, id);
    expect(derivedOf(M).outMs).toBe(len);
    expect(canRedo(id, useEdits.getState().past)).toBe(false);
    expect(canUndo(id, useEdits.getState().past)).toBe(true);
    expect(msgs()[1].parts.some((p) => p.kind === "step" && p.undone)).toBe(false);
    chat().undo(M, id);
    useEdits.getState().addMarker(M, 100, "x");
    expect(canRedo(id, useEdits.getState().past)).toBe(false);
    chat().redo(M, id);
    expect(derivedOf(M).outMs).toBe(10_000);
    chat().send(M, "嗯");
    expect(sent()[1].match(/復原了/g)).toHaveLength(1);
  });

  it("打到一半的字記在對話裡：窗格收起來也不會不見", () => {
    chat().setDraft(M, "打到一半");
    expect(chat().drafts[M]).toBe("打到一半");
  });

  it("精華清單：勾好按下去是複製到最前面，不是剪掉；下一句告訴它", () => {
    chat().send(M, "挑精華");
    ev({ kind: "system", session_id: "s1" });
    tool("suggest_highlights", { items: [{ from: 2, to: 3, title: "開場" }, { from: 6, to: 6, title: "講狗" }] }, "a");
    ev({ kind: "done", code: 0 });
    const id = msgs()[1].id;
    chat().pick(M, id, [1]);
    chat().send(M, "嗯");
    expect(sent()[1]).toContain("還沒放到最前面的：第 6–6 句");
    answer("好");
    chat().cutPicked(M, id);
    expect(derivedOf(M).outMs).toBeGreaterThan(10_000);
    expect(derivedOf(M).cuts).toHaveLength(0);
    chat().cutPicked(M, id); // 已經在前面了：不會再放一次
    expect(useEdits.getState().past).toHaveLength(1);
    chat().send(M, "然後呢");
    expect(sent()[1]).toMatch(/勾了：第 6–6 句「講狗」；沒勾：第 2–3 句「開場」。勾的已經複製到最前面了/);
  });

  it("勾選清單：列出來不動手，勾好按下去才剪，一筆復原；下一句告訴它勾了哪些", () => {
    chat().send(M, "縮到五秒");
    ev({ kind: "system", session_id: "s1" });
    tool("suggest_cuts", { items: [{ from: 1, to: 1, title: "舊的" }] }, "a");
    tool("suggest_cuts", { items: [{ from: 2, to: 3, title: "開場" }, { from: 6, to: 6, title: "離題" }, { from: 8, to: 8, title: "重複" }] }, "b");
    ev({ kind: "text", text: "列好了" });
    const id = msgs()[1].id;
    const card = () => msgs()[1].parts.filter((p) => p.kind === "pick");
    expect(card()).toHaveLength(1);
    chat().pick(M, id, [0, 2]);
    chat().cutPicked(M, id); // 還在回：不剪
    expect(derivedOf(M).outMs).toBe(10_000);
    ev({ kind: "done", code: 0 });

    chat().send(M, "嗯");
    expect(sent()[1]).toContain("目前勾著、還沒剪的：第 2–3 句、第 8–8 句");
    answer("好");
    const past = useEdits.getState().past.length;
    chat().cutPicked(M, id);
    expect(useEdits.getState().past.length).toBe(past + 1);
    expect(derivedOf(M).outMs).toBeLessThan(8_000);
    expect(canUndo(id, useEdits.getState().past)).toBe(true);
    chat().cutPicked(M, id); // 都剪了：再按沒事
    expect(useEdits.getState().past.length).toBe(past + 1);
    // 重新整理還在
    expect(localStorage.getItem("aicut:chat")).toContain("\"picked\":[0,2]");
    chat().send(M, "然後呢");
    expect(sent()[1]).toMatch(/勾了：第 2–3 句「開場」、第 8–8 句「重複」；沒勾：第 6–6 句「離題」。勾的已經剪掉了/);
    expect(sent()[1]).not.toContain("還沒剪的");
    answer("好");
    // 剪完又自己 ⌘Z：不能跟它說已經剪掉了
    useEdits.getState().undo();
    chat().cutPicked(M, id);
    useEdits.getState().undo();
    chat().send(M, "再來");
    expect(sent()[1]).not.toContain("已經剪掉了");
    expect(sent()[1]).toContain("還沒剪的");
  });

  it("回報卡片：重放換掉還沒決定的那張；決定之後留著，重新整理還在，換 AI 也知道結果", () => {
    const args = { kind: "bug", title: "分割沒反應", text: "按了沒切開" };
    const cards = () => msgs()[1].parts.flatMap((p) => (p.kind === "report" ? [p] : []));
    chat().send(M, "我要回報");
    tool("report_bug", args);
    tool("report_bug", { ...args, title: "按分割沒反應" }, "call2");
    expect(cards().map((x) => [x.title, x.status])).toEqual([["按分割沒反應", "pending"]]);
    chat().report(M, msgs()[1].id, cards()[0].id, { status: "sent", number: 12 });
    tool("report_bug", args, "call3");
    expect(cards().map((x) => x.status)).toEqual(["sent", "pending"]);
    chat().report(M, msgs()[1].id, cards()[1].id, { status: "declined" });
    answer("放好了");
    expect(canUndo(msgs()[1].id, useEdits.getState().past)).toBe(false);
    expect(localStorage.getItem("aicut:chat")).toContain('"number":12');
    use("api");
    chat().send(M, "然後呢");
    expect(sent()[1]).toContain("使用者送出了");
    expect(sent()[1]).toContain("使用者選了不送");
  });

  it("使用者自己又改了東西之後，不能整則復原（會動到他做的）", () => {
    chat().send(M, "剪");
    tool("cut_sentences", { ranges: [{ from: 2, to: 3 }] });
    ev({ kind: "text", text: "好" });
    ev({ kind: "done", code: 0 });
    useEdits.getState().addMarker(M, 5000);
    expect(canUndo(msgs()[1].id, useEdits.getState().past)).toBe(false);
  });

  it("中途從 Claude 換成 API 金鑰：整份紀錄交給它，包含做過的修改", () => {
    chat().send(M, "來賓叫小安");
    ev({ kind: "system", session_id: "s1" });
    tool("cut_sentences", { ranges: [{ from: 2, to: 3 }] });
    ev({ kind: "text", text: "記下了，也剪了" });
    ev({ kind: "done", code: 0 });
    use("openai-api");
    chat().send(M, "來賓叫什麼");
    expect(sent()[2]).toBeNull();
    expect(sent()[3]).toBeNull();
    expect(sent()[1]).toContain("你現在接手");
    expect(sent()[1]).toContain("使用者：來賓叫小安");
    expect(sent()[1]).toContain("〔已經做了〕剪掉「字1」到「字2」");
    expect(sent()[1]).toMatch(/來賓叫什麼$/);
    answer("小安", "h1");
    // 換回 Claude：它原本的記憶還在，只補它不在的那一段
    use("claude");
    chat().send(M, "回來了");
    expect(sent()[2]).toBe("s1");
    expect(sent()[1]).toContain("這些你可能沒看到");
    expect(sent()[1]).toContain("使用者：來賓叫什麼");
    expect(sent()[1]).not.toContain("使用者：來賓叫小安");
  });

  it("API 金鑰那邊的記憶在後端重開後就沒了：整份重新交接，不會假裝它還記得", () => {
    use("anthropic-api");
    chat().send(M, "第一句");
    answer("好", "h1");
    chat().send(M, "第二句");
    expect(sent()[2]).toBe("h1");
    answer("好", "h1");
    useWebLink.setState({ boots: 1 });
    chat().send(M, "第三句");
    expect(sent()[2]).toBeNull();
    expect(sent()[1]).toContain("使用者：第一句");
  });

  it("講了為什麼錯，後面那句籠統的結束不會蓋掉", () => {
    chat().send(M, "第一句");
    ev({ kind: "error", text: "連不上轉送口。" });
    ev({ kind: "result", is_error: true });
    ev({ kind: "done", code: 1 });
    expect(msgs()[1].error).toBe("連不上轉送口。");
  });

  it("Claude 的記憶過期（帶著舊編號卻什麼都沒回）：丟掉，整份重新交接一次", () => {
    chat().send(M, "第一句");
    answer("好", "s1");
    chat().send(M, "第二句");
    expect(sent()[2]).toBe("s1");
    ev({ kind: "error", text: "No conversation found" });
    ev({ kind: "done", code: 1 });
    expect(claudeSend).toHaveBeenCalledTimes(3);
    expect(sent()[2]).toBeNull();
    expect(sent()[1]).toContain("使用者：第一句");
    expect(sent()[1]).toMatch(/第二句$/);
    expect(msgs().map((m) => m.role)).toEqual(["user", "assistant", "user", "assistant"]);
    // 第二次還是失敗就講出來，不再重試
    ev({ kind: "error", text: "壞了" });
    ev({ kind: "done", code: 1 });
    expect(claudeSend).toHaveBeenCalledTimes(3);
    expect(msgs()[3].error).toBe("壞了");
    expect(chat().running).toBeNull();
  });

  it("按停：取消後端那一次，訊息標成已停止；下次把那一段補給它", () => {
    chat().send(M, "第一句");
    answer("好", "s1");
    chat().send(M, "講很久");
    ev({ kind: "text", text: "講到一半" });
    const id = req();
    chat().stop();
    expect(claudeCancel).toHaveBeenCalledWith(id);
    expect(chat().running).toBeNull();
    expect(msgs()[3]).toMatchObject({ stopped: true });
    chat().send(M, "換個問題");
    expect(sent()[2]).toBe("s1");
    expect(sent()[1]).toContain("使用者：講很久");
    expect(sent()[1]).not.toContain("使用者：第一句");
  });

  it("還在回的時候再送：排著，回完自動送；按停就不自動送", () => {
    chat().send(M, "一");
    chat().send(M, "二");
    chat().send(M, "三");
    expect(chat().queue[M]).toEqual(["二", "三"]);
    expect(claudeSend).toHaveBeenCalledTimes(1);
    chat().unqueue(M, 1);
    answer("好");
    expect(claudeSend).toHaveBeenCalledTimes(2);
    expect(sent()[1]).toMatch(/二$/);
    chat().send(M, "四");
    chat().stop();
    expect(claudeSend).toHaveBeenCalledTimes(2);
    expect(chat().queue[M]).toEqual(["四"]);
  });

  it("ChatGPT：一輪一輪問，工具由這裡替它跑，不走 Claude 那條路", async () => {
    use("codex");
    claudeStructured.mockResolvedValueOnce({ reply: "我先剪", calls: [{ tool: "cut_sentences", args: '{"ranges":[{"from":2,"to":3}]}' }] }).mockResolvedValueOnce({ reply: "剪好了", calls: [] });
    chat().send(M, "剪掉第 1 到 2 句");
    await vi.waitFor(() => expect(chat().running).toBeNull());
    expect(claudeSend).not.toHaveBeenCalled();
    expect(claudeStructured).toHaveBeenCalledTimes(2);
    expect(claudeStructured.mock.calls[0][5]).toBe("codex");
    expect(claudeStructured.mock.calls[0][0]).toContain("使用者：剪掉第 1 到 2 句");
    expect(claudeStructured.mock.calls[1][0]).toContain("▶ cut_sentences");
    expect(claudeStructured.mock.calls[1][0]).toContain("剪掉了第 2–3 句");
    expect(derivedOf(M).outMs).toBeLessThan(10_000);
    expect(msgs()[1].parts.map((p) => p.kind)).toEqual(["step", "text"]);
    expect(msgs()[1].by).toContain("ChatGPT");
    // 下一句：前面聊的、查到的都帶著
    claudeStructured.mockResolvedValueOnce({ reply: "對", calls: [] });
    chat().send(M, "剛剛剪了什麼");
    await vi.waitFor(() => expect(chat().running).toBeNull());
    expect(claudeStructured.mock.calls[2][0]).toContain("〔已經做了〕剪掉「字1」到「字2」");
    expect(claudeStructured.mock.calls[2][0]).toContain("之前幾次對話查到的資料");
  });

  it("Gemini 沒照格式回、或中途出錯：講出來，不卡住", async () => {
    use("antigravity");
    claudeStructured.mockResolvedValueOnce({ nope: 1 });
    chat().send(M, "嗨");
    await vi.waitFor(() => expect(chat().running).toBeNull());
    expect(msgs()[1].error).toContain("沒有照格式");
    claudeStructured.mockRejectedValueOnce(new Error("quota exceeded"));
    chat().send(M, "再一次");
    await vi.waitFor(() => expect(chat().running).toBeNull());
    expect(msgs()[3].error).toBe("quota exceeded");
  });

  it("從 ChatGPT 換到 Claude：前面跟 ChatGPT 聊的交給 Claude", async () => {
    use("codex");
    claudeStructured.mockResolvedValueOnce({ reply: "這集講貓", calls: [] });
    chat().send(M, "這集講什麼");
    await vi.waitFor(() => expect(chat().running).toBeNull());
    use("claude");
    chat().send(M, "你同意嗎");
    expect(sent()[1]).toContain("AI（ChatGPT");
    expect(sent()[1]).toContain("這集講貓");
  });

  it("對話存在這台電腦，重新整理還在；Claude 的記憶編號也在，別家的不留", () => {
    chat().send(M, "嗨");
    answer("哈囉", "s1");
    use("openai-api");
    chat().send(M, "嗨");
    answer("哈囉", "h1");
    const saved = JSON.parse(localStorage.getItem("aicut:chat")!) as Record<string, { messages: unknown[]; sessions: Record<string, { id: string }> }>;
    expect(saved[M].messages).toHaveLength(4);
    expect(Object.keys(saved[M].sessions)).toEqual(["claude"]);
    expect(saved[M].sessions.claude.id).toBe("s1");
  });

  it("預設不讓它用電腦上的工具；打開之後提示跟著改，而且開一個新的記憶", () => {
    chat().send(M, "嗨");
    expect(sent()[5]).toContain("不要執行指令");
    answer("哈囉", "s1");
    useSettings.setState({ s: { ...DEFAULT_SETTINGS, agent_backend: "claude", ai_open_tools: true } });
    chat().send(M, "幫我看桌面有什麼");
    // 關著的時候它記得「這裡不能用」，所以不接那個記憶，整份紀錄重新交接
    expect(sent()[2]).toBeNull();
    expect(sent()[1]).toContain("先前的紀錄");
    expect(sent()[5]).not.toContain("不要執行指令");
    answer("好", "s2");
    // 關回去：開著時的記憶裡它以為可以用，所以也是重新交接
    use("claude");
    chat().send(M, "再來");
    expect(sent()[5]).toContain("不要執行指令");
    expect(sent()[2]).toBeNull();
  });

  it("它用了剪輯台以外的工具：對話裡列一行，被擋下來的標成沒做成，不算能復原的修改", () => {
    useSettings.setState({ s: { ...DEFAULT_SETTINGS, agent_backend: "claude", ai_open_tools: true } });
    chat().send(M, "看一下桌面");
    ev({ kind: "system", session_id: "s1" });
    ev({ kind: "tool", tool: "Bash" }); // 開頭那一下還不知道它要做什麼，不列
    ev({ kind: "tool", tool: "Bash", text: "ls ~/Desktop", call_id: "t1" });
    ev({ kind: "tool", tool: "Read", text: "/etc/hosts", call_id: "t2" });
    ev({ kind: "tool_result", call_id: "t1", text: "a.txt" });
    ev({ kind: "tool_result", call_id: "t2", text: "denied", is_error: true });
    ev({ kind: "text", text: "有 a.txt" });
    ev({ kind: "done", code: 0 });
    const steps = msgs()[1].parts.filter((p) => p.kind === "step");
    expect(steps).toMatchObject([
      { label: "Bash：ls ~/Desktop", ok: true, outside: true },
      { label: "Read：/etc/hosts", ok: false, outside: true },
    ]);
    expect(canUndo(msgs()[1].id, useEdits.getState().past)).toBe(false);
  });

  it("ChatGPT 的模型清單還沒載入：只講哪一家，不猜是哪個模型", async () => {
    use("codex");
    claudeStructured.mockResolvedValueOnce({ reply: "嗨", calls: [] });
    chat().send(M, "嗨");
    await vi.waitFor(() => expect(chat().running).toBeNull());
    expect(msgs()[1].by).toBe("ChatGPT");
  });

  it("新對話：清掉這一串和它的記憶", () => {
    chat().send(M, "嗨");
    answer("哈囉", "s1");
    chat().clear(M);
    expect(msgs()).toEqual([]);
    expect(localStorage.getItem("aicut:chat")).toBe("{}");
    chat().send(M, "重新來");
    expect(sent()[2]).toBeNull();
    expect(sent()[1]).not.toContain("先前的紀錄");
  });
});
