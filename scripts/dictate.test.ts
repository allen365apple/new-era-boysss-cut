// 最後更新：2027-01-02 15:13（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：新增：麥克風聽到的文字怎麼整理
import { execFileSync } from "node:child_process";
import { expect, it } from "vitest";

const PY = process.env.AICUT_PYTHON || (process.platform === "win32" ? "python" : "python3");
const PROMPT = "以下是繁體中文。請 AI 幫忙剪節目：往前播五秒、剪掉第三段、復原。";

it("沒人說話時模型自己講的話不算；標點整理好", () => {
  const said = ["往前播五秒,再剪掉", " ", "請不吝點贊訂閱", "字幕由某某社群提供", PROMPT.slice(8), "剪掉第三段", "cut it, please"];
  const code = `import sys, json; sys.path.insert(0, "src-tauri/src")
import dictate as D
print(json.dumps([D.neat(x, ${JSON.stringify(PROMPT)}) for x in json.loads(${JSON.stringify(JSON.stringify(said))})]))`;
  const got = JSON.parse(execFileSync(PY, ["-B", "-c", code], { encoding: "utf8", env: { ...process.env, PYTHONIOENCODING: "utf-8", PYTHONUTF8: "1" } }));
  // 「剪掉第三段」剛好也寫在提示裡，不能當成在唸提示
  expect(got).toEqual(["往前播五秒，再剪掉", "", "", "", "", "剪掉第三段", "cut it, please"]);
});
