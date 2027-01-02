// 最後更新：2027-01-02 14:51（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：測說話對準、配樂拉低平均時的說法
import { describe, expect, it } from "vitest";
import { loudnessNote, type LoudnessInput } from "./compliance";

const note = (o: Partial<LoudnessInput> = {}) => loudnessNote({ outputLufs: -16.2, outputTp: -2.1, targetLufs: -16, ...o });

describe("輸出完的音量說明", () => {
  it("對準了：只有一句，不用解釋", () => {
    expect(note()).toEqual({ cause: "ok", title: "音量對準了（{lufs} LUFS）", vars: { lufs: "−16.2", target: "−16.0" } });
  });
  it("差一點、差不少，說法不一樣", () => {
    expect(note({ outputLufs: -17 }).title).toContain("小聲一點");
    expect(note({ outputLufs: -19 }).title).toContain("小聲不少");
    expect(note({ outputLufs: -15 }).title).toContain("大聲一點");
    expect(note({ outputLufs: -13 }).title).toContain("大聲不少");
  });
  it("偏小聲又貼著峰值上限 = 再拉會破音；峰值還有空間就是另一回事", () => {
    expect(note({ outputLufs: -17.3, outputTp: -2 }).cause).toBe("headroom");
    expect(note({ outputLufs: -19, outputTp: -8 }).cause).toBe("quiet");
    expect(note({ outputLufs: -19, outputTp: null }).cause).toBe("quiet");
  });
  it("上限可以調", () => {
    expect(note({ outputLufs: -25, outputTp: -2.1, targetLufs: -23, truePeakDbtp: -2 }).cause).toBe("headroom");
    expect(note({ outputLufs: -25, outputTp: -2.1, targetLufs: -23, truePeakDbtp: -1 }).cause).toBe("quiet");
  });
  it("總音量是自己調的：不怪到別的頭上", () => {
    expect(note({ outputLufs: -17.04, outputTp: -2, targetLufs: -14, manual: true })).toMatchObject({ cause: "manual", title: "成品是 {lufs}，比 {target} 小聲（總音量是手動的）", vars: { lufs: "−17", target: "−14" } });
    expect(note({ outputLufs: -12.4, outputTp: -2, targetLufs: -14, manual: true })).toMatchObject({ title: expect.stringContaining("大聲"), vars: { lufs: "−12.4" } });
    expect(note({ outputLufs: -14.2, outputTp: -2, targetLufs: -14, manual: true }).cause).toBe("ok");
  });
  it("說話對準了、只是配樂拉低平均：不講成沒調好", () => {
    expect(note({ outputLufs: -15.9, targetLufs: -14, voiceLufs: -14.04 })).toMatchObject({ cause: "music", title: "說話的音量對準了（{voice} LUFS）", vars: { voice: "−14.0", lufs: "−15.9" } });
    // 整集差不多就照平常說；比較大聲的還是要提醒看看配樂
    expect(note({ outputLufs: -14.3, targetLufs: -14, voiceLufs: -14 }).cause).toBe("ok");
    expect(note({ outputLufs: -12, targetLufs: -14, voiceLufs: -14 }).cause).toBe("loud");
  });
  it("超過 0 dBTP：響度對準了也要講", () => {
    expect(note({ outputTp: 0.4 }).cause).toBe("peak");
  });
  it("沒量到就說沒量到，不猜", () => {
    expect(note({ outputLufs: null, outputTp: null }).cause).toBe("unknown");
  });
  it("除了對準了，每一種都講得出可以怎麼辦", () => {
    for (const o of [{ outputLufs: null }, { outputTp: 1 }, { outputLufs: -19 }, { outputLufs: -12 }]) expect(note(o).detail).toBeTruthy();
  });
});
