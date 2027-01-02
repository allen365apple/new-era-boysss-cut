// 最後更新：2027-01-02 14:19（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：照開始時的模型估時間，還不知道模型就不估
import { afterEach, describe, expect, it } from "vitest";
import type { SpeechModel } from "../api";
import { useSpeech } from "../store/speech";
import { paceText } from "./pace";

const job = { phase: "transcribe" as const, phaseAt: 1000, pct: null };
const HOUR = 3_600_000;
const row = (name: string): SpeechModel => ({ name, path: `/m/${name}`, size_mb: 1, partial_mb: 0, known: true });
afterEach(() => useSpeech.setState({ models: null }));

describe("辨識跑了多久", () => {
  it("寫跑了多久、大約要多久；跑到一半換別的模型，還是照開始時的那個", () => {
    useSpeech.setState({ models: { rows: [row("large-v3"), row("small")], active: 0, foreign: [], device: "apple" } });
    expect(paceText(job, HOUR, 81_000)).toBe("已經跑 1:20，大約要 12 分鐘");
    expect(paceText({ ...job, model: "small" }, HOUR, 81_000)).toBe("已經跑 1:20，大約要 4 分鐘");
  });
  it("還不知道用哪個模型：只寫跑了多久", () => expect(paceText(job, HOUR, 81_000)).toBe("已經跑 1:20"));
  it("比預計久就說還在跑", () => {
    useSpeech.setState({ models: { rows: [row("large-v3")], active: 0, foreign: [], device: "apple" } });
    expect(paceText(job, HOUR, 1000 + 13 * 60_000)).toBe("已經跑 13:00，比預計久一點，還在跑");
  });
  it("匯入逐字稿、不知道音檔多長：只寫跑了多久", () => {
    expect(paceText({ ...job, imported: true }, HOUR, 6000)).toBe("已經跑 0:05");
    expect(paceText(job, undefined, 6000)).toBe("已經跑 0:05");
  });
  it("有百分比、還在準備：不寫", () => {
    expect(paceText({ ...job, pct: 30 }, HOUR, 6000)).toBe("");
    expect(paceText({ ...job, phase: "prepare" }, HOUR, 6000)).toBe("");
  });
});
