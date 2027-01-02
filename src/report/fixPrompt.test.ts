// 最後更新：2027-01-02 15:59（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：新增：「自己修 Bug」那段話跟 CONTRIBUTING、AGENTS 對得起來，每種語言都一樣
import { expect, it } from "vitest";
import guide from "../../CONTRIBUTING.md?raw";
import rules from "../../AGENTS.md?raw";
import { TEAM_ISSUES_URL } from "../brand";
import en from "../locales/en";
import ja from "../locales/ja";
import hans from "../locales/zh-Hans";
import { FIX_PROMPT } from "./fixPrompt";

const repo = TEAM_ISSUES_URL.replace("https://github.com/", "").replace("/issues", "");

it.each([["繁中", FIX_PROMPT], ["英文", (en as Record<string, unknown>)[FIX_PROMPT]], ["日文", (ja as Record<string, unknown>)[FIX_PROMPT]], ["簡中", (hans as Record<string, unknown>)[FIX_PROMPT]]])("%s：七步都在，抓的是對的專案，照 AGENTS.md 做", (_, text) => {
  expect(String(text).match(/^\d\. /gm)).toHaveLength(7);
  for (const x of [repo, "AGENTS.md", "localhost:5490", "gh auth status", "PR"]) expect(text).toContain(x);
});

it("試用版的網址、專案名稱跟 CONTRIBUTING、AGENTS 寫的一樣", () => {
  for (const x of [repo, "localhost:5490"]) {
    expect(guide).toContain(x);
    expect(rules).toContain(x);
  }
  expect(guide).toContain("自己修 Bug");
});
