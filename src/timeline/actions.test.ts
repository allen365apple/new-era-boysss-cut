// 最後更新：2027-01-02 17:03（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：拉章節邊界放開才寫進專案
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const info = vi.fn();
let action: { label: string; onClick: () => void } | undefined;
let at = 0;
vi.mock("../api", () => ({ api: {}, errMessage: String }));
vi.mock("../ui", () => ({ toast: { error: vi.fn(), info: (m: string, a?: typeof action) => (info(m), (action = a)), success: vi.fn(), undo: vi.fn() } }));
vi.mock("../engine/player", () => ({ heardMs: () => at, seek: (ms: number) => void (at = ms), seekSrc: vi.fn() }));

import type { Transcript } from "../analysis/types";
import { useEdits } from "../store/edits";
import { shownSections, useSectionTrial } from "../store/trial";
import { useProject } from "../store/project";
import { useTimeline } from "../store/timeline";
import { useTranscript } from "../store/transcript";
import { derivedOf, timelineOf } from "../tracks/current";
import { COPY_AT } from "../transcript/copies";
import * as T from "./actions";
import { planMedia } from "./mediaPlan";

const M = "m";

/** 把一個檔案放進時間軸並存起來，跟從媒體清單拖進來走同一條路。 */
function placeMedia(id: string, ms: number, track: string | null): void {
  const tl = timelineOf(M);
  const placed = planMedia(tl, { id, ms: id === "bgm" ? 30_000 : 2000 }, ms, track);
  if (placed) T.commitMedia(tl, placed);
}
const words = Array.from({ length: 60 }, (_, i) => ({ id: i, startMs: i * 1000, endMs: i * 1000 + 800, text: "字", prob: 1 }));
const TR = { words, sentences: [], vad: [], durationMs: 60_000 } as unknown as Transcript;
const media = (id: string, duration_ms: number) => ({ id, name: id, path: `/${id}`, probe: { duration_ms } });
const rows = () => timelineOf(M).tracks.map((t) => t.clips.map((c) => `${c.mediaId === M ? "" : `${c.mediaId}:`}${c.inMs}-${c.outMs}@${c.startMs}`).join(" "));
const ids = (row = 0) => timelineOf(M).tracks[row].clips.map((c) => c.id);
const sel = useTimeline.getState;
const undos = () => useEdits.getState().past.length;

beforeEach(() => {
  at = 0;
  info.mockClear();
  useEdits.setState({ timelines: {}, effects: {}, markers: {}, sections: {}, past: [], future: [] });
  useProject.setState({ activeMediaId: M, media: [media(M, 60_000), media("bgm", 30_000), media("ding", 2000)] as never });
  useTranscript.setState({ byMedia: { [M]: TR } });
  sel().clearSelection();
});

describe("分割、刪除、修剪", () => {
  const split = (...ms: number[]) => ms.forEach((x) => ((at = x), T.splitAtPlayhead()));

  it("切兩刀、點中間那段、Delete：後面自動接上，一次復原就回來", () => {
    split(10_000, 20_000);
    sel().setClips([ids()[1]]);
    expect(T.deleteSelected()).toBe(true);
    expect(rows()[0]).toBe("0-10000@0 20000-60000@10000");
    expect(sel().clips).toEqual([]);
    useEdits.getState().undo();
    expect(ids()).toHaveLength(3);
  });

  it("切在已經切過的地方：什麼都不做", () => {
    split(10_000, 10_000);
    expect(undos()).toBe(1);
  });

  it("剪到播放線：頭、尾", () => {
    split(10_000, 20_000);
    at = 13_000;
    T.trimToPlayhead("before");
    expect(rows()[0]).toBe("0-10000@0 13000-20000@10000 20000-60000@17000");
    at = 12_000;
    T.trimToPlayhead("after");
    expect(rows()[0]).toBe("0-10000@0 13000-15000@10000 20000-60000@12000");
  });

  it("剪到播放線：關著自動接合也補上，拉邊緣才留空白", () => {
    split(10_000, 20_000);
    T.toggleAutoJoin();
    at = 13_000;
    T.trimToPlayhead("before");
    expect(rows()[0]).toBe("0-10000@0 13000-20000@10000 20000-60000@17000");
    at = 12_000;
    T.trimToPlayhead("after");
    expect(rows()[0]).toBe("0-10000@0 13000-15000@10000 20000-60000@12000");
  });

  it("只保留選到的範圍；選字就剪字，前後的停頓一起處理", () => {
    sel().setRange({ startMs: 10_000, endMs: 20_000 });
    T.keepOnly();
    expect(rows()[0]).toBe("10000-20000@0");
    useEdits.getState().undo();
    sel().setWords({ startMs: 5000, endMs: 5800 });
    T.deleteSelected();
    expect(rows()[0]).toBe("0-4960@0 5860-60000@4960");
  });

  it("鎖住的軌道：講一聲，什麼都不動", () => {
    T.setTrack("main", { locked: true }, "鎖定");
    const n = undos();
    split(10_000);
    T.cutWords(M, { startMs: 5000, endMs: 5800 });
    sel().setClips(ids());
    T.deleteSelected();
    expect(undos()).toBe(n);
    expect(info).toHaveBeenCalledTimes(3);
  });
});

describe("放回來", () => {
  it("剪掉一個字，再從記號放回來：跟沒剪過一樣", () => {
    T.cutWords(M, words[7]);
    expect(derivedOf(M).cuts).toHaveLength(1);
    T.restoreRange(M, words[7], { words: true });
    expect(rows()[0]).toBe("0-60000@0");
  });

  describe("章節：放回來要跟剪掉之前一樣", () => {
    const block = { startMs: 10_000, endMs: 20_000 };
    const back = (b = block) => T.restoreRange(M, b, { asBefore: true });

    it("裡面的切點、音量都留著；原本就剪掉的不跟著回來", () => {
      for (const ms of [12_000, 15_000]) (at = ms), T.splitAtPlayhead();
      sel().setClips([ids()[1]]);
      T.gainSelected(-6);
      T.cutRanges(M, [{ startMs: 18_000, endMs: 25_000 }]);
      const before = rows();
      T.cutRanges(M, [block]);
      expect(rows()[0]).toBe("0-10000@0 25000-60000@10000");
      expect(back()).toBe(true);
      expect(rows()).toEqual(before);
      expect(timelineOf(M).tracks[0].clips.map((c) => c.gainDb)).toEqual([undefined, -6, undefined, undefined]);
    });

    it("切在章節邊界上的刀還在；沒切過的地方不會多一刀", () => {
      at = 10_000;
      T.splitAtPlayhead();
      T.cutRanges(M, [block]);
      back();
      expect(rows()[0]).toBe("0-10000@0 10000-60000@10000");
      expect(timelineOf(M).removed).toBeUndefined();
    });

    it("兩章都剪掉，各自放回來：先放的不會帶到旁邊那章，都放回來就跟原本一樣", () => {
      const next = { startMs: 19_900, endMs: 30_000 };
      T.cutRanges(M, [block]);
      T.cutRanges(M, [next]);
      back();
      expect(rows()[0]).toBe("0-20000@0 30000-60000@20000");
      back(next);
      expect(rows()[0]).toBe("0-60000@0");
    });

    it("先剪小重點再剪整章：放回整章時小重點還是剪著，再放一次小重點就全部回來", () => {
      const point = { startMs: 12_000, endMs: 14_000 };
      T.cutRanges(M, [point]);
      T.cutRanges(M, [block]);
      back();
      expect(derivedOf(M).cuts).toMatchObject([point]);
      T.cutRanges(M, [block]);
      // 整章剪著的時候直接放回小重點
      back(point);
      expect(rows()[0]).toBe("0-10000@0 12000-14000@10000 20000-60000@12000");
    });

    it("右鍵接點放回來：整個空隙都回來，切點照舊", () => {
      at = 12_000;
      T.splitAtPlayhead();
      T.cutRanges(M, [{ startMs: 18_000, endMs: 25_000 }]);
      T.cutRanges(M, [block]);
      T.restoreRange(M, derivedOf(M).cuts[0]);
      expect(rows()[0]).toBe("0-12000@0 12000-60000@12000");
    });
  });

  it("接順過的只放回一部分：剩下的不再算 AI 接的那一刀", () => {
    T.cutRanges(M, [{ startMs: 10_000, endMs: 20_000 }]);
    T.applyJoin(M, derivedOf(M).cuts[0], { range: { startMs: 9000, endMs: 22_000 }, reason: "順", same: false });
    expect(derivedOf(M).cuts[0]).toMatchObject({ startMs: 9000, endMs: 22_000, join: { base: { startMs: 10_000, endMs: 20_000 } } });
    T.restoreRange(M, { startMs: 14_000, endMs: 15_000 });
    expect(derivedOf(M).cuts.map((c) => [c.startMs, c.endMs, c.join])).toEqual([[10_000, 14_000, undefined], [15_000, 20_000, undefined]]);
  });
});

describe("剪接處的微調", () => {
  const cutWord = () => T.cutWords(M, words[7]);
  let now = 1_000_000;
  /** 每一下隔 gap 毫秒；預設是連著按。 */
  const nudge = (side: "start" | "end", dir: 1 | -1, r: { startMs: number; endMs: number } = words[7], gap = 200) => {
    now += gap;
    return T.nudgeCut(M, r, side, dir);
  };
  beforeEach(() => {
    now += 60_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    info.mockClear();
  });
  afterEach(() => void vi.restoreAllMocks());

  it("開頭早一點就多剪、結尾早一點就少剪，後面跟著接上；連著按一次復原", () => {
    cutWord();
    const [one] = rows();
    const n = undos();
    const [was] = derivedOf(M).cuts;
    expect(nudge("start", -1)).toMatchObject({ startMs: was.startMs - 50, endMs: was.endMs, wordIds: [7] });
    expect(derivedOf(M).outMs).toBe(60_000 - (was.endMs - was.startMs) - 50);
    expect(nudge("end", -1)).toMatchObject({ startMs: was.startMs - 50, endMs: was.endMs - 50, wordIds: [7] });
    expect(undos()).toBe(n + 1);
    useEdits.getState().undo();
    expect(rows()[0]).toBe(one);
  });
  it("聽一聽再按、或換一刀按：各自復原", () => {
    cutWord();
    T.cutWords(M, words[20]);
    const seen = [rows()[0]];
    nudge("start", -1);
    seen.push(rows()[0]);
    nudge("start", -1, words[7], 3000);
    seen.push(rows()[0]);
    nudge("start", -1, words[20]);
    seen.push(rows()[0]);
    nudge("start", -1, words[7]);
    for (const x of seen.reverse()) {
      useEdits.getState().undo();
      expect(rows()[0]).toBe(x);
    }
  });
  it("一直往外按：旁邊的字跟著剪掉，照實告訴畫面；放回來跟沒剪過一樣", () => {
    cutWord();
    let cut = derivedOf(M).cuts[0];
    for (let i = 0; i < 14; i++) cut = nudge("end", 1, cut)!;
    expect(cut.wordIds).toEqual([7, 8]);
    T.restoreRange(M, { startMs: words[7].startMs, endMs: words[8].endMs }, { words: true });
    expect(rows()[0]).toBe("0-60000@0");
  });
  it("一直往裡按：至少留一個剪掉的字，講一聲", () => {
    cutWord();
    let steps = 0;
    while (nudge("end", -1) && ++steps < 100);
    expect(steps).toBeLessThan(20);
    expect(derivedOf(M).cuts[0].wordIds).toEqual([7]);
    expect(info).toHaveBeenCalledWith("不能再移了");
  });
  it.each(["開", "關"])("碰到隔壁那一刀：併成一刀，還能接著調（主軌自動接合%s著）", (on) => {
    if (on === "關") T.toggleAutoJoin();
    for (const [first, side, dir] of [[7, "end", 1], [9, "start", -1]] as const) {
      useEdits.setState({ timelines: on === "關" ? { [M]: { ...timelineOf(M), autoJoin: false, tracks: timelineOf(M).tracks.map((x, i) => (i ? x : { ...x, clips: [{ id: "all", mediaId: M, inMs: 0, outMs: 60_000, startMs: 0 }] })) } } : {} });
      T.cutWords(M, words[7]);
      T.cutWords(M, words[9]);
      let cut = derivedOf(M).cuts.find((c) => c.wordIds[0] === first)!;
      for (let i = 0; i < 20 && derivedOf(M).cuts.length > 1; i++) cut = nudge(side, dir, cut)!;
      expect(derivedOf(M).cuts.map((c) => c.wordIds)).toEqual([[7, 8, 9]]);
      expect(rows()[0]).toBe("0-6960@0 9860-60000@6960");
      expect(nudge("end", 1, cut)).toMatchObject({ startMs: 6960, endMs: 9910 });
      expect(nudge("start", 1, cut)).toMatchObject({ startMs: 7010, endMs: 9910 });
      T.restoreRange(M, { startMs: words[7].startMs, endMs: words[9].endMs }, { words: true });
      expect(rows()[0]).toBe("0-60000@0");
    }
    expect(info).not.toHaveBeenCalled();
  });
  it.each([100, 160, 300, 600])("兩刀中間留著的字 %i 毫秒、前後沒有空隙：都併得起來", (len) => {
    const tight = words.map((w) => (w.id === 7 ? { ...w, endMs: 8000 } : w.id === 8 ? { ...w, endMs: 8000 + len } : w.id === 9 ? { ...w, startMs: 8000 + len } : w));
    for (const [first, side, dir] of [[7, "end", 1], [9, "start", -1]] as const) {
      useEdits.setState({ timelines: {} });
      useTranscript.setState({ byMedia: { [M]: { ...TR, words: tight } } } as never);
      T.cutWords(M, tight[7]);
      T.cutWords(M, tight[9]);
      let steps = 0;
      while (derivedOf(M).cuts.length > 1 && ++steps < 20) expect(nudge(side, dir, tight[first])).not.toBeNull();
      expect(derivedOf(M).cuts.map((c) => c.wordIds)).toEqual([[7, 8, 9]]);
      expect(rows()[0].split(" ")).toHaveLength(2);
    }
  });
  it("兩刀中間有一段沒寫出來的聲音：不會順便剪掉，停在那裡講一聲", () => {
    const far = words.map((w) => (w.id > 8 ? { ...w, startMs: w.startMs + 4000, endMs: w.endMs + 4000 } : w));
    useTranscript.setState({ byMedia: { [M]: { ...TR, words: far } } } as never);
    T.cutWords(M, far[7]);
    T.cutWords(M, far[9]);
    let steps = 0;
    while (nudge("end", 1, far[7]) && ++steps < 100);
    expect(derivedOf(M).cuts.map((c) => c.wordIds)).toEqual([[7], [9]]);
    expect(info).toHaveBeenCalledWith("不能再移了");
  });
  it("同一段錄音在別的地方還有一份：調不了就不動、講一聲，留著的字不會不見", () => {
    T.cutWords(M, words[5]);
    cutWord();
    const tl = timelineOf(M);
    const copy = { id: "copy", mediaId: M, inMs: 6000, outMs: 6960, startMs: 100 };
    useEdits.getState().commit(M, "複製", { timeline: { ...tl, tracks: [tl.tracks[0], { ...tl.tracks[1], clips: [copy] }] } });
    const was = rows();
    const n = undos();
    expect(nudge("start", -1)).toBeNull();
    expect(rows()).toEqual(was);
    expect(undos()).toBe(n);
    expect(info).toHaveBeenCalledWith("不能再移了");
  });
  describe("調過之後放回來", () => {
    const block = { startMs: 7000, endMs: 12_000 };
    it("章節放回來：整段乾淨回來，不留一小截", () => {
      T.cutRanges(M, [block]);
      nudge("start", -1, block);
      nudge("start", -1, block);
      nudge("end", 1, block);
      nudge("end", 1, block);
      expect(rows()[0]).toBe("0-6900@0 12100-60000@6900");
      T.restoreRange(M, block, { asBefore: true });
      expect(rows()[0]).toBe("0-60000@0");
    });
    it("AI 接順過又微調：理由留著，還原與放回來都回到原本", () => {
      T.cutRanges(M, [block]);
      T.applyJoin(M, derivedOf(M).cuts[0], { range: { startMs: 6700, endMs: 12_300 }, reason: "順", same: false });
      nudge("end", -1, block);
      expect(derivedOf(M).cuts[0].join).toEqual({ base: block, reason: "順", hand: true });
      const [at] = rows();
      T.restoreRange(M, block, { asBefore: true });
      expect(rows()[0]).toBe("0-60000@0");
      useEdits.getState().undo();
      expect(rows()[0]).toBe(at);
      T.revertJoin(M, derivedOf(M).cuts[0]);
      expect(derivedOf(M).cuts[0]).toMatchObject(block);
      expect(derivedOf(M).cuts[0].join).toBeUndefined();
    });
    it("只放回其中幾個字：另一頭調好的不動", () => {
      T.cutWords(M, { startMs: words[7].startMs, endMs: words[11].endMs });
      const [was] = derivedOf(M).cuts;
      nudge("start", -1, block);
      T.restoreRange(M, words[11], { words: true });
      expect(derivedOf(M).cuts.map((c) => [c.startMs, c.wordIds])).toEqual([[was.startMs - 50, [7, 8, 9, 10]]]);
    });
    it("只放回原本那個字：調的時候多剪的鄰字不跟著回來", () => {
      cutWord();
      for (let i = 0; i < 14; i++) nudge("end", 1);
      expect(derivedOf(M).cuts[0].wordIds).toEqual([7, 8]);
      T.restoreRange(M, words[7], { words: true });
      expect(derivedOf(M).cuts.map((c) => c.wordIds)).toEqual([[8]]);
    });
    it("調回原來的位置：跟沒調過一樣", () => {
      cutWord();
      nudge("start", -1);
      expect(derivedOf(M).cuts[0].join).toBeDefined();
      nudge("start", 1);
      expect(derivedOf(M).cuts[0].join).toBeUndefined();
    });
  });
  it("主軌自動接合關著：一樣接得起來不留空白，別的空白不動", () => {
    T.toggleAutoJoin();
    at = 40_000;
    T.splitAtPlayhead();
    const tl = timelineOf(M);
    const [main, ...rest] = tl.tracks;
    const clips = main.clips.map((c, i) => (i ? { ...c, startMs: c.startMs + 2000 } : c));
    useEdits.getState().commit(M, "移開", { timeline: { ...tl, tracks: [{ ...main, clips }, ...rest] } });
    cutWord();
    const [one] = rows();
    expect(one).toBe("0-6960@0 7860-40000@6960 40000-60000@41100");
    nudge("start", 1);
    expect(rows()[0]).toBe("0-7010@0 7860-40000@7010 40000-60000@41150");
    nudge("end", 1);
    expect(rows()[0]).toBe("0-7010@0 7910-40000@7010 40000-60000@41100");
    nudge("start", -1);
    nudge("start", -1);
    expect(rows()[0]).toBe("0-6910@0 7910-40000@6910 40000-60000@41000");
    useEdits.getState().undo();
    expect(rows()[0]).toBe(one);
  });
  it("主軌鎖住：講一聲，不動", () => {
    cutWord();
    T.setTrack(timelineOf(M).tracks[0].id, { locked: true }, "鎖定");
    const [one] = rows();
    expect(nudge("start", 1)).toBeNull();
    expect(info).toHaveBeenCalledWith("這一軌鎖住了");
    expect(rows()[0]).toBe(one);
  });
});

describe("交叉淡化：DaVinci 加得了的接點都加得了", () => {
  it("只是切開的接點：加得上、講一聲聽起來一樣，總長不變；復原一次就沒了", () => {
    at = 10_000;
    T.splitAtPlayhead();
    sel().setSeam(ids()[1]);
    T.addXfadeWithToast();
    expect(timelineOf(M).tracks[0].clips[1].xfade).toEqual({ src: M, out: 10_000, in: 10_000, ms: 200 });
    expect(rows()[0]).toBe("0-10000@0 10000-60000@10000");
    expect(info).toHaveBeenLastCalledWith("加好了。這裡只是切開、沒剪掉東西，聽起來會一樣");
    useEdits.getState().undo();
    expect(timelineOf(M).tracks[0].clips[1].xfade).toBeUndefined();
  });
  it("剪掉過的接點：照舊，不多講話", () => {
    at = 10_000;
    T.splitAtPlayhead();
    at = 20_000;
    T.splitAtPlayhead();
    sel().setClips([ids()[1]]);
    T.deleteSelected();
    expect(T.addXfadeAt(ids()[1])).toBe(true);
    expect(info).not.toHaveBeenCalled();
  });
  it("兩個檔案頭尾相接：後面那段往前疊 0.2 秒，一次復原回來；疊著的再按一次不動", () => {
    const c = (id: string, mediaId: string, inMs: number, outMs: number, startMs: number) => ({ id, mediaId, inMs, outMs, startMs });
    useEdits.setState({ timelines: { [M]: { autoJoin: true, tracks: [{ id: "main", kind: "main", clips: [c("a", "ding", 0, 2000, 0), c("b", M, 0, 60_000, 2000)] }] } } as never });
    sel().setSeam("b");
    T.addXfadeWithToast();
    expect(rows()[0]).toBe("ding:0-2000@0 0-60000@1800");
    T.addXfadeWithToast();
    expect(undos()).toBe(1);
    expect(info).not.toHaveBeenCalled();
    useEdits.getState().undo();
    expect(rows()[0]).toBe("ding:0-2000@0 0-60000@2000");
  });
  it("往前疊的時候，別條軌的音效跟著底下的內容一起往前 0.2 秒", () => {
    const c = (id: string, mediaId: string, inMs: number, outMs: number, startMs: number) => ({ id, mediaId, inMs, outMs, startMs });
    useEdits.setState({ timelines: { [M]: { autoJoin: true, tracks: [{ id: "main", kind: "main", clips: [c("a", "ding", 0, 2000, 0), c("b", M, 0, 60_000, 2000)] }, { id: "t2", kind: "audio", clips: [c("x", "bgm", 0, 5000, 10_000)] }] } } as never });
    expect(T.addXfadeAt("b")).toBe(true);
    expect(rows()).toEqual(["ding:0-2000@0 0-60000@1800", "bgm:0-5000@9800"]);
  });
  it("真的加不了：講是哪一種原因", () => {
    const c = (id: string, inMs: number, outMs: number, startMs: number, o = {}) => ({ id, mediaId: M, inMs, outMs, startMs, ...o });
    const set = (o: object, len = 5000) => {
      useEdits.setState({ timelines: { [M]: { autoJoin: true, tracks: [{ id: "main", kind: "main", clips: [c("a", 0, 5000, 0), c("b", 9000, 9000 + len, 5000, o)] }] } } as never });
      sel().setSeam("b");
      T.addXfadeWithToast();
    };
    set({ muted: true });
    expect(info).toHaveBeenLastCalledWith("接點旁邊有一段是靜音的，加不了交叉淡化");
    set({ fadeInMs: 300 });
    expect(info).toHaveBeenLastCalledWith("這裡已經有淡入或淡出，先拉掉才能加交叉淡化");
    set({}, 20);
    expect(info).toHaveBeenLastCalledWith("接點旁邊的片段太短，或中間只剪掉一點點，放不下交叉淡化");
    expect(undos()).toBe(0);
  });
});

describe("複製、貼上、換軌", () => {
  it("複製一份接在後面；貼在播放線", () => {
    sel().setRange({ startMs: 1000, endMs: 3000 });
    expect(T.copySelected()).toBe(true);
    at = 10_000;
    T.pasteAtPlayhead();
    expect(rows()[0]).toBe("0-10000@0 1000-3000@10000 10000-60000@12000");
    expect(sel().clips).toHaveLength(1);
    T.duplicateSelected();
    expect(rows()[0]).toBe("0-10000@0 1000-3000@10000 1000-3000@12000 10000-60000@14000");
  });

  it("移到下一條軌：主軌補上；沒有軌道了就多開一條，一次復原全部回來", () => {
    at = 10_000;
    T.splitAtPlayhead();
    sel().setClips([ids()[0]]);
    T.moveToTrack(1);
    expect(rows()).toEqual(["10000-60000@0", "0-10000@0"]);
    T.moveToTrack(1);
    expect(rows()).toEqual(["10000-60000@0", "", "0-10000@0"]);
    useEdits.getState().undo();
    expect(rows()).toHaveLength(2);
    expect(T.moveToTrack(-1)).toBe(true);
  });
});

describe("音量、淡化、靜音", () => {
  it("選範圍就先切開，只動那一段", () => {
    sel().setRange({ startMs: 10_000, endMs: 20_000 });
    T.gainSelected(-6);
    expect(timelineOf(M).tracks[0].clips.map((c) => c.gainDb)).toEqual([undefined, -6, undefined]);
    expect(undos()).toBe(1);
  });
  it("淡入再按一次就拿掉；靜音也是", () => {
    sel().setClips(ids());
    T.fadeSelected("in");
    expect(timelineOf(M).tracks[0].clips[0].fadeInMs).toBe(1500);
    T.fadeSelected("in");
    expect(timelineOf(M).tracks[0].clips[0].fadeInMs).toBeFalsy();
    T.muteSelected();
    expect(timelineOf(M).tracks[0].clips[0].muted).toBe(true);
    T.muteSelected();
    expect(timelineOf(M).tracks[0].clips[0].muted).toBeFalsy();
  });
});

describe("放進音檔", () => {
  it("長的當配樂：小聲、有淡化、說話時變小聲；短的當音效", () => {
    placeMedia("bgm", 1000, null);
    placeMedia("ding", 5000, null);
    const [, a, b] = timelineOf(M).tracks;
    expect(a).toMatchObject({ name: "配樂", duck: true });
    expect(a.clips[0]).toMatchObject({ startMs: 1000, gainDb: -18, fadeInMs: 2000, fadeOutMs: 2000 });
    expect(b).toMatchObject({ name: "音效" });
    expect(b.clips[0]).toMatchObject({ startMs: 5000, gainDb: -6 });
  });
  it("放在主軌：插進去，後面往後推", () => {
    placeMedia("ding", 10_000, "main");
    expect(rows()[0]).toBe("0-10000@0 ding:0-2000@10000 10000-60000@12000");
  });
  it("指到的是空的軌道：就放那一條，不會跑去前面那條空的，也不會因為名字不同多開一條", () => {
    T.addTrack();
    const [, a, b] = timelineOf(M).tracks;
    placeMedia("ding", 5000, b.id);
    expect(rows().slice(1)).toEqual(["", "ding:0-2000@5000"]);
    expect(timelineOf(M).tracks[2]).toMatchObject({ name: "音效" });
    T.setTrack(a.id, { name: "音效" }, "改名");
    placeMedia("bgm", 1000, a.id);
    expect(rows().slice(1)).toEqual(["bgm:0-30000@1000", "ding:0-2000@5000"]);
    // 自己取的名字不動；放配樂進來，有人說話時一樣會變小聲
    expect(timelineOf(M).tracks[1].name).toBe("音效");
    expect(timelineOf(M).tracks[1].duck).toBe(true);
  });
  it("指到的地方已經有東西：不疊上去，另外找一條", () => {
    placeMedia("ding", 5000, "t1");
    placeMedia("ding", 6000, "t1");
    expect(rows().slice(1)).toEqual(["ding:0-2000@5000", "ding:0-2000@6000"]);
  });
});

it("主軌自動接合打開時收掉空白，並講一聲", () => {
  at = 10_000;
  T.splitAtPlayhead();
  T.toggleAutoJoin();
  sel().setClips([ids()[0]]);
  T.deleteSelected();
  expect(rows()[0]).toBe("10000-60000@10000");
  T.toggleAutoJoin();
  expect(rows()[0]).toBe("10000-60000@0");
  expect(info).toHaveBeenCalledWith("主軌的空白收掉了");
});

describe("塗顏色分章節", () => {
  const list = () => T.sectionsOf(M).map((s) => [s.startMs, s.endMs, s.title]);

  it("沒選東西：從上一個章節的結尾塗到播放線，顏色自動換", () => {
    at = 10_000;
    T.paintSelected();
    at = 25_000;
    T.paintSelected();
    expect(list()).toEqual([[0, 10_000, ""], [10_000, 25_000, ""]]);
    const [a, b] = T.sectionsOf(M);
    expect(a.color).not.toBe(b.color);
    expect(sel().naming).toBe(b.id);
    useEdits.getState().undo();
    expect(list()).toHaveLength(1);
  });

  it("播放線在章節裡：打開那一個，不會多塗", () => {
    at = 10_000;
    T.paintSelected();
    const { id } = T.sectionsOf(M)[0];
    sel().setNaming(null);
    at = 5000;
    T.paintSelected();
    expect(sel().naming).toBe(id);
    expect(undos()).toBe(1);
  });

  it("選幾段一起塗；剪掉中間、放回來，顏色都跟著內容", () => {
    at = 10_000;
    T.splitAtPlayhead();
    at = 20_000;
    T.splitAtPlayhead();
    sel().setClips(ids().slice(0, 2));
    T.paintSelected(3);
    T.setSection(M, [T.sectionsOf(M)[0].id], { title: "自介" });
    expect(list()).toEqual([[0, 20_000, "自介"]]);
    T.cutRanges(M, [{ startMs: 5000, endMs: 8000 }]);
    T.selectSection(M, T.sectionsOf(M)[0].id);
    expect(sel().range).toEqual({ startMs: 0, endMs: 17_000 });
    T.restoreRange(M, { startMs: 5000, endMs: 8000 });
    T.selectSection(M, T.sectionsOf(M)[0].id);
    expect(sel().range).toEqual({ startMs: 0, endMs: 20_000 });
  });

  it("選不相連的幾段一起塗：取名的時候一起改", () => {
    for (const x of [10_000, 20_000, 30_000]) {
      at = x;
      T.splitAtPlayhead();
    }
    sel().setClips([ids()[0], ids()[2]]);
    T.paintSelected(3);
    const { naming, mates } = sel();
    T.setSection(M, [naming!, ...mates], { title: "閒聊" });
    expect(list()).toEqual([[0, 10_000, "閒聊"], [20_000, 30_000, "閒聊"]]);
  });

  it("拿掉顏色；選的是配樂就講一聲", () => {
    sel().setRange({ startMs: 0, endMs: 30_000 });
    T.paintSelected(1);
    sel().setRange({ startMs: 10_000, endMs: 20_000 });
    T.paintSelected(null);
    expect(list()).toEqual([[0, 10_000, ""], [20_000, 30_000, ""]]);
    placeMedia("ding", 1000, null);
    const ding = timelineOf(M).tracks.flatMap((x) => x.clips).find((c) => c.mediaId === "ding")!;
    sel().setClips([ding.id]);
    info.mockClear();
    T.paintSelected(2);
    expect(info).toHaveBeenCalledOnce();
    expect(list()).toHaveLength(2);
  });

  it("拉邊界：貼著的兩段一起動，整次拖曳一步復原", () => {
    at = 10_000;
    T.paintSelected();
    at = 25_000;
    T.paintSelected();
    const n = undos();
    for (const ms of [11_000, 12_000, 13_000]) T.dragSectionEdge(M, T.sectionsOf(M)[0].id, "end", ms);
    // 拉的時候只有畫面上的那一份在動，放開才寫進專案
    expect(list()).toEqual([[0, 10_000, ""], [10_000, 25_000, ""]]);
    expect(shownSections(M).map((s) => s.endMs)).toEqual([13_000, 25_000]);
    expect(undos()).toBe(n);
    T.dropSectionEdge();
    expect(useSectionTrial.getState().now).toBeNull();
    expect(list()).toEqual([[0, 13_000, ""], [13_000, 25_000, ""]]);
    expect(undos()).toBe(n + 1);
  });

  it("邊界拉到一半，專案的章節被換掉：手上那一份不算，放開也不會蓋回去", () => {
    at = 10_000;
    T.paintSelected();
    at = 25_000;
    T.paintSelected();
    const id = T.sectionsOf(M)[0].id;
    T.dragSectionEdge(M, id, "end", 12_000);
    T.setSection(M, [id], { title: "新名字" });
    expect(shownSections(M)[0]).toMatchObject({ title: "新名字", endMs: 10_000 });
    T.dropSectionEdge();
    expect(list()).toEqual([[0, 10_000, "新名字"], [10_000, 25_000, ""]]);
    // 換掉之後還繼續拉：從新的那一份接著拉
    T.dragSectionEdge(M, id, "end", 12_000);
    T.setSection(M, [id], { title: "再換" });
    T.dragSectionEdge(M, id, "end", 14_000);
    T.dropSectionEdge();
    expect(list()).toEqual([[0, 14_000, "再換"], [14_000, 25_000, ""]]);
  });
});

describe("精華有自己的逐字稿", () => {
  beforeEach(() => {
    const sentences = Array.from({ length: 12 }, (_, i) => ({ id: i, wordIds: [0, 1, 2, 3, 4].map((x) => i * 5 + x), startMs: i * 5000, endMs: i * 5000 + 4800 }));
    useTranscript.setState({ byMedia: { [M]: { ...TR, sentences } as unknown as Transcript } });
    T.copyToFront(M, [{ startMs: 40_000, endMs: 45_000 }], "精華");
  });

  it("精華自己一個顏色；選起來按 C 只換精華，正片的章節不動；再放一段進來同名同色", () => {
    const clips = () => timelineOf(M).tracks[0].clips;
    const first = clips()[0].color;
    expect(first).toBeTypeOf("number");
    expect(clips()[1].color).toBeUndefined();
    const chapters = JSON.stringify(T.sectionsOf(M));
    sel().setClips([clips()[0].id]);
    T.paintSelected();
    expect(clips()[0].color).not.toBe(first);
    T.paintSelected(0);
    expect(clips()[0].color).toBe(0);
    expect(JSON.stringify(T.sectionsOf(M))).toBe(chapters);
    T.copyToFront(M, [{ startMs: 10_000, endMs: 15_000 }]);
    expect(clips().map((c) => [c.name, c.color])).toEqual([["精華", 0], ["精華", 0], [undefined, undefined]]);
    T.namePart(M, clips().slice(0, 2).map((c) => c.id), "");
    expect(clips().every((c) => c.color === undefined)).toBe(true);
  });

  it("在精華選字按 Delete：正片不動，也沒有字算剪掉；復原一次就回來", () => {
    const was = rows()[0];
    expect(was).toBe("40000-45000@0 0-60000@5000");
    sel().setRange({ startMs: 2000, endMs: 2800 }, true);
    expect(T.markedInText()).toEqual({ startMs: COPY_AT + 2000, endMs: COPY_AT + 2800 });
    expect(T.deleteSelected()).toBe(true);
    const [head, tail, body] = timelineOf(M).tracks[0].clips;
    expect([body.inMs, body.outMs]).toEqual([0, 60_000]);
    expect(head.outMs).toBeLessThanOrEqual(42_000);
    expect(tail.inMs).toBeGreaterThanOrEqual(42_800);
    expect(derivedOf(M).cuts).toEqual([]);
    expect(sel().range).toBeNull();
    useEdits.getState().undo();
    expect(rows()[0]).toBe(was);
  });

  it("點精華那一段：只標精華的字；點正片：只標正片的", () => {
    sel().setClips([ids()[0]]);
    expect(T.markedInText()).toEqual({ startMs: COPY_AT, endMs: COPY_AT + 5000 });
    sel().setClips([ids()[1]]);
    expect(T.markedInText()).toEqual({ startMs: 0, endMs: 60_000 });
    sel().setRange({ startMs: 3000, endMs: 8000 });
    expect(T.markedInText()).toEqual({ startMs: 0, endMs: 3000, also: { startMs: COPY_AT + 3000, endMs: COPY_AT + 8000 } });
  });

  it("選著精華按「放回來」不會動到正片剪掉的地方", () => {
    sel().setRange({ startMs: 47_000, endMs: 48_000 });
    T.deleteSelected();
    const was = rows()[0];
    sel().setClips([ids()[0]]);
    expect(T.selectionHasCut()).toBe(false);
    expect(T.restoreSelected()).toBe(false);
    expect(rows()[0]).toBe(was);
  });

  it("主軌鎖住：講一聲，不剪", () => {
    T.setTrack(timelineOf(M).tracks[0].id, { locked: true }, "鎖住");
    sel().setRange({ startMs: 2000, endMs: 2800 }, true);
    expect(T.deleteSelected()).toBe(false);
    expect(info).toHaveBeenCalledOnce();
  });
});

describe("選取播放線前後的所有片段", () => {
  const locks = (row: number, locked: boolean) => T.setTrack(timelineOf(M).tracks[row].id, { locked }, "鎖定音軌");
  beforeEach(() => {
    for (const ms of [10_000, 20_000]) (at = ms), T.splitAtPlayhead();
    placeMedia("ding", 2000, null);
    placeMedia("ding", 30_000, timelineOf(M).tracks[1].id);
    sel().clearSelection();
    info.mockClear();
  });

  it("每一條軌都算，播放線壓著的那一段前後都算", () => {
    const [main, fx] = [ids(0), ids(1)];
    at = 15_000;
    T.selectFromPlayhead(1);
    expect([...sel().clips].sort()).toEqual([main[1], main[2], fx[1]].sort());
    T.selectFromPlayhead(-1);
    expect([...sel().clips].sort()).toEqual([main[0], main[1], fx[0]].sort());
  });

  it("播放線剛好在接點上：只選那一邊", () => {
    at = 10_000;
    T.selectFromPlayhead(-1);
    expect(sel().clips).toContain(ids(0)[0]);
    expect(sel().clips).not.toContain(ids(0)[1]);
    T.selectFromPlayhead(1);
    expect(sel().clips).not.toContain(ids(0)[0]);
  });

  it("鎖住的軌不選，搬的時候留在原地；全部鎖住就說一聲", () => {
    const fx = ids(1);
    at = 15_000;
    locks(0, true);
    T.selectFromPlayhead(1);
    expect(sel().clips).toEqual([fx[1]]);
    const main = rows()[0];
    T.dropClips(timelineOf(M), sel().clips, fx[1], { track: timelineOf(M).tracks[1].id, startMs: 32_000 }, false);
    expect(rows()[1]).toContain("@32000");
    expect(rows()[0]).toBe(main);
    expect(info).not.toHaveBeenCalled();
    locks(1, true);
    sel().clearSelection();
    T.selectFromPlayhead(1);
    expect(sel().clips).toEqual([]);
    expect(info).toHaveBeenCalledWith("這一軌鎖住了");
  });

  it("從某一段往後、往前：含那一段，別軌橫跨過來的不選", () => {
    placeMedia("bgm", 5000, null);
    const [main, fx, bgm] = [ids(0), ids(1), ids(2)];
    expect(rows()[2]).toBe("bgm:0-30000@5000");
    T.selectFromClip(main[1], 1);
    expect([...sel().clips].sort()).toEqual([main[1], main[2], fx[1]].sort());
    T.selectFromClip(main[1], -1);
    expect([...sel().clips].sort()).toEqual([main[0], main[1], fx[0]].sort());
    T.selectFromClip(bgm[0], 1);
    expect([...sel().clips].sort()).toEqual([bgm[0], main[1], main[2], fx[1]].sort());
  });

  it("整群往右搬：自動接合開著就都不動，按「關掉再搬」一起搬，一次復原全部回來", () => {
    const main = ids(0);
    T.selectFromClip(main[1], 1);
    const before = timelineOf(M);
    const shown = rows();
    expect(T.moveGroup(before, sel().clips, main[1], 5000)).toMatchObject({ tl: before, stuck: true });
    expect(T.dropGroup(before, sel().clips, main[1], 5000)).toBe(false);
    expect(rows()).toEqual(shown);
    const n = undos();
    action?.onClick();
    expect(rows()).toEqual(["0-10000@0 10000-20000@15000 20000-60000@25000", "ding:0-2000@2000 ding:0-2000@35000"]);
    expect(timelineOf(M).autoJoin).toBe(false);
    expect(sel().clips).toHaveLength(3);
    expect(undos()).toBe(n + 1);
    useEdits.getState().undo();
    expect(rows()).toEqual(shown);
    expect(timelineOf(M).autoJoin).toBe(true);
  });

  it("整群搬：從別軌的片段抓也一樣；主軌鎖住時別軌照搬", () => {
    const fx = ids(1);
    T.selectFromClip(fx[0], 1);
    expect(T.moveGroup(timelineOf(M), sel().clips, fx[0], 3000).stuck).toBe(true);
    locks(0, true);
    T.selectFromClip(fx[0], 1);
    expect(T.dropGroup(timelineOf(M), sel().clips, fx[0], 3000)).toBe(true);
    expect(rows()[1]).toBe("ding:0-2000@5000 ding:0-2000@33000");
  });

  it("點的那一段在鎖住的軌上：說一聲，選取不動", () => {
    locks(0, true);
    T.selectFromClip(ids(0)[1], 1);
    expect(sel().clips).toEqual([]);
    expect(info).toHaveBeenCalledWith("這一軌鎖住了");
    T.selectFromClip(ids(1)[0], 1);
    expect(sel().clips).toEqual(ids(1));
  });

  it("那一邊沒有東西：原本選的不動", () => {
    at = 60_000;
    sel().setClips([ids(0)[0]]);
    T.selectFromPlayhead(1);
    expect(sel().clips).toEqual([ids(0)[0]]);
  });
});
