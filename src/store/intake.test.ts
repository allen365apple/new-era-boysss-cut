// 最後更新：2027-01-02 14:07（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：新增：進度視窗何時開關、講哪一件、剩多久、失敗在哪裡講
import { beforeEach, describe, expect, it, vi } from "vitest";

const error = vi.hoisted(() => vi.fn());
vi.mock("../ui", () => ({ toast: { error } }));

import { CLOSED, intake, jobNow, leftMs, nextWin, sayFailed, useIntake, type Win } from "./intake";
import type { Job } from "./jobs";

/** 照時間一格一格走，回每個時間點開著沒有。 */
function play(at: (ms: number) => { busy: boolean; asking?: boolean }, end: number): number[][] {
  let w: Win = CLOSED;
  const spans: number[][] = [];
  for (let ms = 0; ms <= end; ms += 50) {
    const was = w.open;
    w = nextWin(w, { asking: false, ...at(ms) }, 1000 + ms);
    if (w.open && !was) spans.push([ms]);
    if (!w.open && was) spans[spans.length - 1].push(ms);
  }
  return spans;
}

describe("什麼時候跳出來", () => {
  it("半秒就做完的不跳", () => expect(play((ms) => ({ busy: ms < 550 }), 3000)).toEqual([]));
  it("要等的才跳，做完就收", () => {
    const [[on, off]] = play((ms) => ({ busy: ms < 5000 }), 8000);
    expect(on).toBe(600);
    expect(off).toBeGreaterThanOrEqual(5000);
    expect(off).toBeLessThan(6000);
  });
  it("幾個步驟中間有空檔：同一個視窗接著走，不會關掉再跳", () => {
    expect(play((ms) => ({ busy: ms < 9000 && !(ms > 3000 && ms < 3400) && !(ms > 6000 && ms < 6300) }), 12_000)).toHaveLength(1);
  });
  it("剛跳出來就做完：留一下子，不要一閃就過", () => {
    const [[on, off]] = play((ms) => ({ busy: ms < 650 }), 4000);
    expect(off - on).toBeGreaterThanOrEqual(800);
  });
  it("問問題的時間不算：答完之後還要等才跳", () => {
    expect(play((ms) => ({ busy: ms < 10_300, asking: ms > 200 && ms < 10_000 }), 12_000)).toEqual([]);
  });
});

describe("講哪一件", () => {
  const job = (kind: Job["kind"], mediaId = "", status: Job["status"] = "running") => ({ id: kind + mediaId, kind, mediaId, status }) as Job;
  it("分軌、接錄音先講，再來是主要錄音的聽寫、波形", () => {
    const all = [job("waveform", "m"), job("analyze", "m"), job("stems")];
    expect(jobNow(all, "m")?.kind).toBe("stems");
    expect(jobNow(all.slice(0, 2), "m")?.kind).toBe("analyze");
  });
  it("配樂、各支麥克風的波形，輸出，做完的：都不講", () => {
    expect(jobNow([job("waveform", "bgm"), job("render", "m"), job("waveform", "m", "done")], "m")).toBeNull();
  });
});

it("剛開始、沒有百分比、快做完了：不講還要多久", () => {
  expect([leftMs(1000, 50), leftMs(60_000, null), leftMs(60_000, 3), leftMs(60_000, 95)]).toEqual([null, null, null, null]);
  expect(leftMs(30_000, 25)).toBe(90_000);
});

describe("沒做成", () => {
  beforeEach(() => {
    error.mockClear();
    useIntake.setState({ running: 0, open: false, folded: false, stopped: false, failed: [] });
  });
  it("視窗開著就在裡面講，沒開才跳提示", () => {
    sayFailed("空間不夠");
    expect([error.mock.calls.length, useIntake.getState().failed.length]).toEqual([1, 0]);
    useIntake.setState({ open: true });
    sayFailed("空間不夠");
    expect([error.mock.calls.length, useIntake.getState().failed]).toEqual([1, [{ what: "add", why: "空間不夠" }]]);
  });
  it("重新放一次：上次收起來、按過取消都不算；失敗了也會算做完", async () => {
    useIntake.setState({ folded: true, stopped: true });
    await expect(
      intake(async () => {
        expect(useIntake.getState()).toMatchObject({ running: 1, folded: false, stopped: false });
        throw new Error("壞了");
      }),
    ).rejects.toThrow("壞了");
    expect(useIntake.getState().running).toBe(0);
  });
});
