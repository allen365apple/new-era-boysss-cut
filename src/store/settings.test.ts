// 最後更新：2027-01-02 14:39（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：加上共用的 Gemini 付費 API
import { describe, expect, it } from "vitest";
import { SHARED_ID, tidyWord } from "../llm/shared";
import { aiName, aiState, DEFAULT_SETTINGS } from "./settings";

const cli = (installed: boolean, logged_in: boolean) => ({ installed, logged_in, version: null, path: null });
const none = { claude: null, codex: null, agy: null, llm: {}, shared: null };

describe("aiState", () => {
  it("裝了、登入了才算可以用", () => {
    expect(aiState("antigravity", { ...none, agy: cli(true, true) })).toBe("ready");
    expect(aiState("antigravity", { ...none, agy: cli(true, false) })).toBe("login");
    expect(aiState("codex", { ...none, codex: cli(false, false) })).toBe("missing");
    expect(aiState("claude", { ...none, claude: cli(true, false) })).toBe("login");
  });

  it("還沒查到不能說沒安裝", () => {
    expect(aiState("antigravity", { ...none, claude: cli(true, true) })).toBe("checking");
  });

  it("API 看的是設定齊不齊", () => {
    expect(aiState("openai-api", none)).toBe("unset");
    expect(aiState("openai-api", { ...none, llm: { "openai-api": { ready: true } as never } })).toBe("ready");
  });

  it("共用的 API：還沒輸入通行碼、額度用完、這一版沒有接，都不能用", () => {
    const at = (problem: string | null, on = true) => aiState(SHARED_ID, { ...none, shared: { on, problem } as never });
    expect(aiState(SHARED_ID, none)).toBe("checking");
    expect([at(null), at("login"), at("wrong"), at("locked"), at("spent"), at("offline"), at(null, false)]).toEqual(["ready", "login", "login", "login", "blocked", "blocked", "blocked"]);
  });

  it("沒有選過就不會是共用的那個；名稱用大家認得的", () => {
    expect(DEFAULT_SETTINGS.agent_backend).toBe("claude");
    expect(["claude", "codex", "antigravity", "openai-api"].map(aiName)).toEqual(["Claude", "ChatGPT", "Gemini", "API 金鑰"]);
  });
});

it("大家打的通行碼整理成同一個樣子", () => {
  expect(tidyWord(" 甲　乙 \n丙")).toBe("甲乙丙");
  expect(tidyWord("か\u3099")).toBe("が");
});
