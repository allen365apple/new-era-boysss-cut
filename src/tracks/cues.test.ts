// 最後更新：2027-01-02 06:52（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：兩份錄音都有開頭配樂、接起來再剪：空白都留著，不蓋到人聲
import { describe, expect, it } from "vitest";
import { joinEdits, type Half } from "../takes/shift";
import { cueOf, cutAt, keepCues, placeBreak, placeOpening, removeCue, single, type CueMusic } from "./cues";
import { endOf, mainOf, newTimeline, type Clip, type CueKind, type Timeline } from "./model";
import * as O from "./ops";

const M = "m";
const c = (id: string, inMs: number, outMs: number, startMs: number, extra: Partial<Clip> = {}): Clip => ({ id, mediaId: M, inMs, outMs, startMs, ...extra });
/** 精華（複製自後面）、正片三段。 */
const base = (autoJoin = true): Timeline => ({
  autoJoin,
  tracks: [
    { id: "main", kind: "main", clips: [c("t", 60_000, 90_000, 0, { name: "精華" }), c("a", 0, 50_000, 30_000), c("b", 52_000, 100_000, 80_000), c("d", 100_000, 140_000, 128_000)] },
    { id: "fx", kind: "audio", name: "音效", clips: [c("x", 0, 1000, 85_000, { mediaId: "fx" })] },
  ],
});
const music: CueMusic = { mediaId: "song", inMs: 0, outMs: 15_000, gainDb: -6, name: "開頭配樂" };
const NONE = { out: null, in: null };
const open = (tl = base()) => placeOpening(tl, 30_000, music, { out: { id: "t", ms: 160 }, in: { id: "a", ms: 100 } }, "配樂");
const mid = (tl = base()) => placeBreak(tl, 128_200, { ...music, name: "中場配樂" }, { out: null, in: { id: "d", ms: 150 } }, "配樂");
const at = (tl: Timeline, id: string) => mainOf(tl).clips.find((x) => x.id === id)!.startMs;
const cue = (tl: Timeline, kind: CueKind) => cueOf(tl, kind)!.clip.startMs;
/** 跟真的一樣：改完走 follow 再走 keepCues。 */
const edit = (tl: Timeline, fn: (x: Timeline) => Timeline) => keepCues(tl, O.follow(tl, fn(tl)));

describe("開頭配樂", () => {
  it("前後各疊一點點，後面的錄音、別的軌一起往後讓", () => {
    const tl = open();
    expect(cue(tl, "opening")).toBe(29_800);
    expect(at(tl, "a")).toBe(44_600);
    expect(at(tl, "d")).toBe(142_600);
    expect(tl.tracks[1].clips[0].startMs).toBe(99_600);
    const { track } = cueOf(tl, "opening")!;
    expect(track).toMatchObject({ name: "配樂" });
    expect(track.duck).toBeUndefined();
    expect(mainOf(tl).clips[0].fadeOutMs).toBe(160);
    expect(mainOf(tl).clips[1].fadeInMs).toBe(100);
  });
  it("自動接合關著也會讓位", () => expect(at(open(base(false)), "a")).toBe(44_600));
  it("前後本來就停頓比較久，音樂蓋過停頓", () => {
    const tl = placeOpening(base(), 30_000, music, NONE, "配樂", { in: 850, out: 650 });
    expect(cue(tl, "opening")).toBe(29_200);
    expect(at(tl, "a")).toBe(43_600);
  });
  it("沒有精華就從 0 開始放", () => {
    const tl = placeOpening(base(), 0, music, NONE, "配樂");
    expect(cue(tl, "opening")).toBe(0);
    expect(at(tl, "t")).toBe(14_800);
  });
  it.each([true, false])("放在試音後面、之後把試音剪掉：配樂變成最前面，不蓋到第一句（自動接合 %s）", (auto) => {
    const tl = edit(open(base(auto)), (x) => O.removeClips(x, ["t"]));
    expect(at(tl, "a") - cue(tl, "opening")).toBe(14_800);
    if (auto) expect(cue(tl, "opening")).toBe(0);
    expect(mainOf(removeCue(tl, "opening")).clips.map((x) => x.id)).toEqual(["a", "b", "d"]);
  });
  it("主軌鎖著不動", () => {
    const tl = O.setTrack(base(), "main", { locked: true });
    expect(open(tl)).toBe(tl);
  });
  it.each([true, false])("前面剪短、後面剪短，空白和音樂都跟著交界（自動接合 %s）", (auto) => {
    const tl = edit(open(base(auto)), (x) => O.trim(x, "t", "tail", -5000, 200_000));
    const end = endOf(mainOf(tl).clips[0]);
    expect(at(tl, "a") - cue(tl, "opening")).toBe(14_800);
    if (auto) expect(cue(tl, "opening")).toBe(end - 200);
    const two = edit(open(base(auto)), (x) => O.cutSource(x, M, [{ startMs: 0, endMs: 3000 }]));
    const first = mainOf(two).clips[1];
    if (auto) expect(first.startMs).toBe(44_600);
    expect(first.startMs - cue(two, "opening")).toBe(14_800);
  });
  it.each([true, false])("拿掉就完全回到原本（自動接合 %s）", (auto) => {
    const tl = removeCue(open(base(auto)), "opening");
    expect(mainOf(tl).clips).toEqual(mainOf(base(auto)).clips);
    expect(tl.tracks[1].clips).toEqual(base(auto).tracks[1].clips);
  });
  it("直接把那段音樂刪掉也一樣收回空白", () => {
    const tl = open();
    const gone = edit(tl, (x) => O.removeClips(x, [cueOf(x, "opening")!.clip.id]));
    expect(mainOf(gone).clips).toEqual(mainOf(base()).clips);
  });
  it("複製出來的那一份只是普通片段", () => {
    const tl = open();
    const { clip, track } = cueOf(tl, "opening")!;
    const two = edit(tl, (x) => ({ ...x, tracks: x.tracks.map((t) => (t.id === track.id ? { ...t, clips: [...t.clips, { ...clip, id: "copy", startMs: 150_000 }] } : t)) }));
    expect(two.tracks.flatMap((t) => t.clips).filter((x) => x.cue)).toHaveLength(1);
    expect(at(two, "a")).toBe(44_600);
  });
});

describe("中場配樂", () => {
  it("比第一句早 1.5 秒進來，不空出時間", () => {
    const tl = mid();
    expect(cue(tl, "break")).toBe(126_700);
    expect(mainOf(tl).clips.map((x) => x.startMs)).toEqual([0, 30_000, 80_000, 128_000]);
    expect(cueOf(tl, "break")!.clip.fadeInMs).toBe(600);
  });
  it("前面剪掉一段、整章往前搬，都還貼著同一句", () => {
    const tl = edit(mid(), (x) => O.cutSource(x, M, [{ startMs: 10_000, endMs: 20_000 }]));
    expect(at(tl, "d") - cue(tl, "break")).toBe(1300);
    const moved = edit(mid(), (x) => O.moveClips(x, ["d"], "d", { track: "main", startMs: 0 }).tl);
    expect(at(moved, "d") - cue(moved, "break")).toBeLessThanOrEqual(1300);
  });
  it("兩首都放：加開頭的時候中場一起往後", () => {
    const before = mid();
    const tl = keepCues(before, open(before));
    expect(at(tl, "d") - cue(tl, "break")).toBe(1300);
    expect(cueOf(tl, "break")!.track.id).toBe(cueOf(tl, "opening")!.track.id);
    const back = keepCues(tl, removeCue(tl, "opening"));
    expect(cue(back, "break")).toBe(126_700);
  });
  it("空的配樂軌直接用，不多開；兩首疊到才有第二條，名字不一樣", () => {
    const old = base();
    const tl = open({ ...old, tracks: [...old.tracks, { id: "e", kind: "audio", name: "配樂", duck: true, clips: [] }] });
    expect(tl.tracks).toHaveLength(3);
    expect(cueOf(tl, "opening")!.track).toMatchObject({ id: "e", name: "配樂" });
    expect(cueOf(tl, "opening")!.track.duck).toBeUndefined();
    const two = placeBreak(tl, 40_000, music, NONE, "配樂");
    expect(two.tracks.map((t) => t.name).slice(2)).toEqual(["配樂", "配樂 2"]);
  });
  it("沒有配樂的時間軸完全不碰", () => {
    const [a, b] = [base(), cutAt(base(), 40_000).tl];
    expect(keepCues(a, b)).toBe(b);
  });
});

describe("兩份錄音都有開頭配樂，接起來", () => {
  const song: CueMusic = { ...music, outMs: 10_000 };
  const half = (id: string, from: number, autoJoin: boolean): Half => ({ timeline: placeOpening({ ...newTimeline(id, 60_000), autoJoin }, 0, { ...song, mediaId: `song-${id}` }, NONE, "配樂"), effects: [], markers: [], sections: [], id, at: from, endMs: from + 60_000 });
  /** ahead：新的那一份接在主要錄音前面。 */
  const joined = (autoJoin: boolean, ahead: boolean) => {
    const [a, b] = ahead ? [half("a", 60_000, autoJoin), half("b", 0, autoJoin)] : [half("a", 0, autoJoin), half("b", 60_000, autoJoin)];
    return single(a.timeline!, joinEdits("a", ahead ? b : a, ahead ? a : b, a).timeline!);
  };
  const songs = (tl: Timeline) => tl.tracks.slice(1).flatMap((t) => t.clips).filter((x) => x.mediaId.startsWith("song")).sort((x, y) => x.startMs - y.startMs);
  /** 每一首響的時候，有多少人聲疊在上面。 */
  const over = (tl: Timeline) => songs(tl).map((x) => mainOf(tl).clips.reduce((s, v) => s + Math.max(0, Math.min(endOf(v), endOf(x)) - Math.max(v.startMs, x.startMs)), 0));
  const cases = [[true, false], [true, true], [false, false], [false, true]] as const;
  const cutIn = (at: number) => (x: Timeline) => O.splitAt(x, at, mainOf(x).clips.filter((v) => v.startMs < at && endOf(v) > at).map((v) => v.id));

  it.each(cases)("切一刀、剪掉一句、刪掉整段，兩首都不會蓋到人聲（自動接合 %s、接在前面 %s）", (auto, ahead) => {
    const tl = joined(auto, ahead);
    expect(songs(tl).map((x) => x.startMs)).toEqual([0, 69_800]);
    expect(over(tl)).toEqual([200, 200]);
    for (const at of [30_000, 100_000]) {
      const cut = edit(tl, cutIn(at));
      expect(mainOf(cut).clips).toHaveLength(3);
      expect([songs(cut).map((x) => x.startMs), over(cut)]).toEqual([[0, 69_800], [200, 200]]);
    }
    // 剪掉前一份的一句、後一份的第一句、前一份的第一句
    for (const r of [[20_000, 25_000], [60_000, 63_000], [0, 3000]]) {
      const cut = edit(tl, (x) => O.cutSource(x, "a", [{ startMs: r[0], endMs: r[1] }], () => true));
      expect(over(edit(cut, cutIn(40_000)))).toEqual([200, 200]);
      if (auto) expect(songs(cut)[1].startMs).toBe(r[0] === 60_000 ? 69_800 : 69_800 - (r[1] - r[0]));
    }
  });
  it.each(cases)("拿掉其中一首：那一塊空白收掉，另一首不動；剩下的那首歸「開頭」管（自動接合 %s、接在前面 %s）", (auto, ahead) => {
    const tl = joined(auto, ahead);
    for (const n of [0, 1]) {
      const gone = edit(tl, (x) => O.removeClips(x, [songs(x)[n].id]));
      expect(songs(gone)).toHaveLength(1);
      expect(over(gone)).toEqual([200]);
      expect(mainOf(gone).clips.reduce((s, v) => Math.max(s, endOf(v)), 0)).toBe(129_800);
      expect(cueOf(gone, "opening")!.clip.id).toBe(songs(gone)[0].id);
      expect(endOf(mainOf(edit(gone, (x) => removeCue(x, "opening"))).clips[1]) - 60_000).toBe(60_000);
    }
  });
  it("整份搬到前面：各自的音樂跟著走", () => {
    const tl = joined(true, false);
    const [first, second] = mainOf(tl).clips;
    const swapped = edit(tl, (x) => O.moveClips(x, [second.id], second.id, { track: "main", startMs: 0 }).tl);
    expect(mainOf(swapped).clips.map((x) => x.id)).toEqual([second.id, first.id]);
    expect(Math.max(...over(swapped))).toBeLessThanOrEqual(400);
  });
  it("複製出來的那一份還是普通片段", () => {
    const tl = joined(true, false);
    const x = songs(tl)[1];
    const two = edit(tl, (y) => ({ ...y, tracks: y.tracks.map((t) => (t.clips.includes(x) ? { ...t, clips: [...t.clips, { ...x, id: "copy", startMs: 110_000 }] } : t)) }));
    expect(songs(two).filter((y) => y.cue).map((y) => y.id)).toEqual(songs(tl).map((y) => y.id));
  });
});
