// 最後更新：2027-01-02 14:45（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：新檔：練快捷鍵：按對、按錯、複習錯兩次就給看答案
import { beforeEach, describe, expect, it } from "vitest";
import { capsOf } from "../commands/shortcut";
import { BASIC_KEYS, shortcutOf } from "../commands/basicKeys";
import { CORE_COMMANDS } from "../commands/core";
import { registerCommands } from "../commands/registry";
import { judge, missed, nextRep, setDrill, useDrill } from "./drill";
import { lessonsOf } from "./lessons";

const key = (key: string, code: string, mods: Partial<KeyboardEvent> = {}) => ({ key, code, isComposing: false, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...mods }) as KeyboardEvent;
const blade = { key: "Ctrl+B", times: 2 };

describe("按對了沒", () => {
  it("⌘B 和 Ctrl+B 都對；單獨按 B 算按錯，會講按到哪一顆", () => {
    expect(judge(key("b", "KeyB", { metaKey: true }), blade)).toBe("ok");
    expect(judge(key("b", "KeyB", { ctrlKey: true }), blade)).toBe("ok");
    expect(judge(key("b", "KeyB"), blade)).toEqual(["B"]);
  });
  it("只壓著 ⌘ 還沒按完、按 Esc 關視窗：都不算按錯", () => {
    expect(judge(key("Meta", "MetaLeft", { metaKey: true }), blade)).toBe("mod");
    expect(judge(key("Escape", "Escape"), blade)).toBe("skip");
  });
  it("注音輸入法開著也認得", () => {
    expect(judge(key("ㄠ", "KeyL"), { key: "L", times: 1 })).toBe("ok");
  });
  it("複習停下來：K 和空白鍵都對", () => {
    const stop = { key: "K", or: ["Space"], times: 1, quiz: true };
    expect([judge(key("k", "KeyK"), stop), judge(key(" ", "Space"), stop)]).toEqual(["ok", "ok"]);
  });
});

describe("提醒", () => {
  beforeEach(() => setDrill({ ...blade, quiz: true }));
  it("複習錯兩次就給看答案；換下一次提醒就收掉", () => {
    missed({ by: "key", caps: ["X"] });
    expect(useDrill.getState().shown).toBe(false);
    missed({ by: "mouse" });
    expect(useDrill.getState().shown).toBe(true);
    nextRep(1);
    expect(useDrill.getState()).toMatchObject({ rep: 1, miss: null });
  });
});

describe("鍵帽", () => {
  it("Mac 和 Windows 各寫各的", () => {
    expect(capsOf("Ctrl+B", true)).toEqual(["⌘", "B"]);
    expect(capsOf("Ctrl+B", false)).toEqual(["Ctrl", "B"]);
    expect(capsOf("Ctrl+Shift+Z", true)).toEqual(["⇧", "⌘", "Z"]);
    expect(capsOf("Space", true)).toEqual(["Space"]);
  });
  it("最常用的八個都找得到鍵，而且練習場每一個都教到、至少按兩次", () => {
    registerCommands(CORE_COMMANDS);
    const all = BASIC_KEYS.map(shortcutOf);
    expect(all.every(Boolean)).toBe(true);
    const keys = lessonsOf("practice").find((l) => l.id === "keys")!.steps();
    expect(keys.map((s) => s.drill?.key).sort()).toEqual([...all].sort());
    expect(keys.every((s) => (s.drill!.taps?.of ?? s.drill!.times) >= 2)).toBe(true);
    expect(all).toContain("Ctrl+B");
  });
  it("小複習不把答案寫在題目裡", () => {
    const quiz = lessonsOf("practice").find((l) => l.id === "review")!.steps();
    expect(quiz.length).toBeGreaterThanOrEqual(5);
    for (const s of quiz) expect([s.drill?.quiz, /⟦/.test(s.title + s.text)]).toEqual([true, false]);
  });
});
