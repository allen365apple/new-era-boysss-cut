// 最後更新：2027-01-02 16:01（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：新增：「遇到問題」那一課：接了 AI、沒接 AI 都走得完，教的時候按送出不會真的送
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "../api";
import { REPORT_SAY } from "../assistant/starters";
import { sendReport } from "../report/send";
import { useChat } from "../store/chat";
import { useDialogs } from "../store/dialogs";
import { useProject } from "../store/project";
import { useSettings } from "../store/settings";
import { useUi } from "../store/ui";
import { lessonOf, lessonsOf, type Base } from "./lessons";
import { ack, useGuide } from "./progress";

const rect = { left: 10, top: 10, right: 60, bottom: 30, width: 50, height: 20 };
let menu = "";
const list = (q: string) => (menu && q === `[data-cmd="${menu}"]` ? [{ getBoundingClientRect: () => rect, closest: () => null }] : []);
vi.stubGlobal("document", { querySelectorAll: list, querySelector: (q: string) => list(q)[0] ?? null });

const lesson = lessonOf("help")!;
const base: Base = { top: undefined, len: 0, at: 0, note: undefined };
const now = () => lesson.steps().find((s) => !useGuide.getState().acks.includes(s.id) && !s.done(base, 0));
const connect = (on: boolean) => {
  useProject.setState({ activeMediaId: "m" });
  useSettings.setState({ claude: { installed: on, logged_in: on } as never });
};

beforeEach(() => {
  menu = "";
  useGuide.setState({ road: "first", lesson: "help", folded: false, acks: [] });
  useUi.setState({ aiOpen: false });
  useChat.setState({ drafts: {} });
  useDialogs.getState().closeAll();
  lesson.start!();
});
afterEach(() => vi.restoreAllMocks());

it("放在輸出後面，是第一集的最後一課", () => {
  expect(lessonsOf("first").slice(-2).map((l) => l.id)).toEqual(["export", "help"]);
});

it("接了 AI：打開 → 常用指令 → 回報 Bug → 看示範卡片 → 自己修", () => {
  connect(true);
  expect(now()?.id).toBe("help.open");
  useUi.setState({ aiOpen: true });
  expect(now()?.id).toBe("help.cmds");
  menu = "ai.report";
  expect(now()?.id).toBe("help.pick");
  // 之前打到一半的字留著，練習放進去的那一段收掉
  useChat.getState().setDraft("m", `先前打的\n${REPORT_SAY}`);
  menu = "";
  expect(now()).toMatchObject({ id: "help.report", sample: true });
  ack("help.report");
  expect(now()).toMatchObject({ id: "help.fix", skip: true });
  now()!.enter!(0);
  expect(useChat.getState().drafts.m).toBe("先前打的");
  useDialogs.getState().open("fixBug");
  expect(now()?.id).toBe("help.copy");
  useDialogs.getState().close("fixBug");
  expect(now()).toBeUndefined();
});

it("沒接 AI：從「說明」回報；自己修跳過就結束", () => {
  connect(false);
  expect(now()?.id).toBe("help.menu");
  useDialogs.getState().open("report");
  expect(now()?.id).toBe("help.report");
  ack("help.report");
  now()!.enter!(0);
  expect(useDialogs.getState().isOpen("report")).toBe(false);
  ack("help.fix");
  expect(now()).toBeUndefined();
});

it("教到回報那一步，按送出不會真的送；收起教學、教完之後照常送", async () => {
  const real = vi.spyOn(api, "reportSend").mockResolvedValue({ result: "ok", number: 1 } as never);
  expect(await sendReport("bug", "a", "b")).toHaveProperty("why");
  expect(real).not.toHaveBeenCalled();
  useGuide.setState({ folded: true });
  expect(await sendReport("bug", "a", "b")).toEqual({ number: 1 });
  useGuide.setState({ folded: false, acks: ["help.report"] });
  expect(await sendReport("bug", "a", "b")).toEqual({ number: 1 });
});
