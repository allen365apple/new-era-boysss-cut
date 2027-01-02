// 最後更新：2027-01-02 13:54（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：中場配樂空出時間：音樂墊著前一句的尾巴進來、自己播一段、快播完新話題淡進來；以前墊著放的不動
import { describe, expect, it } from "vitest";
import { joinEdits, type Half } from "../takes/shift";
import { cueOf, cutAt, keepCues, placeMusic, removeCue, single, type CueMusic, type CueRoom } from "./cues";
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
const placeOpening = (tl: Timeline, at: number, m: CueMusic, room: CueRoom, name: string, hush?: { in: number; out: number }) => placeMusic(tl, "opening", at, m, room, name, hush);
const open = (tl = base()) => placeOpening(tl, 30_000, music, { out: { id: "t", ms: 160 }, in: { id: "a", ms: 100 } }, "配樂");
const mid = (tl = base()) => placeMusic(tl, "break", mainOf(tl).clips.find((x) => x.id === "d")!.startMs, { ...music, outMs: 14_000, name: "中場配樂" }, { out: { id: "b", ms: 160 }, in: { id: "d", ms: 100 } }, "配樂");
/** 以前的放法：墊在講話下面，不空時間。 */
const under = (tl = base()): Timeline => ({ ...tl, tracks: [...tl.tracks, { id: "old", kind: "audio", name: "配樂", clips: [c("song", 0, 14_000, 126_700, { mediaId: "song", cue: { kind: "break", leadMs: 1500 } })] }] });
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
  /** 音樂響的時候疊到多少人聲：前面 2 秒、後面 1.5 秒，中間沒有。 */
  const voice = (tl: Timeline) => {
    const x = cueOf(tl, "break")!.clip;
    return mainOf(tl).clips.reduce((s, v) => s + Math.max(0, Math.min(endOf(v), endOf(x)) - Math.max(v.startMs, x.startMs)), 0);
  };
  const gone = (x: Timeline) => O.removeClips(x, [cueOf(x, "break")!.clip.id]);

  it.each([true, false])("音樂墊著前一段的最後 2 秒進來、自己播 10.5 秒、剩 1.5 秒時新話題開始；後面和別的軌一起往後（自動接合 %s）", (auto) => {
    const from = base(auto);
    from.tracks[1].clips.push(c("y", 0, 1000, 130_000, { mediaId: "fx" }));
    const tl = mid(from);
    expect(cue(tl, "break")).toBe(126_000);
    expect(mainOf(tl).clips.map((x) => x.startMs)).toEqual([0, 30_000, 80_000, 138_500]);
    expect(tl.tracks[1].clips.map((x) => x.startMs)).toEqual([85_000, 140_500]);
    expect(voice(tl)).toBe(3500);
    expect(cueOf(tl, "break")!.clip.fadeInMs).toBe(600);
  });
  it.each([true, false])("拿掉、直接刪掉那段音樂：完全回到原本（自動接合 %s）", (auto) => {
    const tl = mid(base(auto));
    for (const back of [removeCue(tl, "break"), edit(tl, gone)]) {
      expect(mainOf(back).clips).toEqual(mainOf(base(auto)).clips);
      expect(back.tracks[1].clips).toEqual(base(auto).tracks[1].clips);
    }
  });
  it.each([true, false])("之後再剪前面、剪後面、切一刀，空白跟著接點（自動接合 %s）", (auto) => {
    const cuts = [(x: Timeline) => O.cutSource(x, M, [{ startMs: 10_000, endMs: 20_000 }]), (x: Timeline) => O.cutSource(x, M, [{ startMs: 100_000, endMs: 103_000 }]), (x: Timeline) => O.splitAt(x, 100_000, ["b"])];
    for (const fn of cuts) {
      const tl = edit(mid(base(auto)), fn);
      expect(voice(tl)).toBeLessThanOrEqual(3500);
      if (auto) expect(voice(tl)).toBe(3500);
      if (auto) expect(mainOf(edit(tl, gone)).clips.every((x, i, l) => !i || x.startMs === endOf(l[i - 1]))).toBe(true);
    }
  });
  it("整段新話題搬到前面：音樂和空白跟著接點", () => {
    const tl = edit(mid(), (x) => O.moveClips(x, ["d"], "d", { track: "main", startMs: 0 }).tl);
    expect(voice(tl)).toBeLessThanOrEqual(3500);
  });
  it.each([true, false])("換成長一點的音樂：空白跟著變長（自動接合 %s）", (auto) => {
    const tl = edit(mid(base(auto)), (x) => ({ ...x, tracks: x.tracks.map((t) => ({ ...t, clips: t.clips.map((y) => (y.cue ? { ...y, outMs: 20_000 } : y)) })) }));
    expect([at(tl, "d"), voice(tl)]).toEqual([144_500, 3500]);
  });
  it.each([true, false])("兩首都放，不管先放哪首、先拿掉哪首，位置都對（自動接合 %s）", (auto) => {
    const first = mid(base(auto));
    const other = open(base(auto));
    for (const tl of [keepCues(first, open(first)), keepCues(other, mid(other))]) {
      expect([cue(tl, "opening"), at(tl, "a"), cue(tl, "break"), at(tl, "d")]).toEqual([29_800, 44_600, 140_600, 153_100]);
      expect(cueOf(tl, "break")!.track.id).toBe(cueOf(tl, "opening")!.track.id);
      const noOpen = keepCues(tl, removeCue(tl, "opening"));
      expect([cue(noOpen, "break"), at(noOpen, "d")]).toEqual([126_000, 138_500]);
      const noMid = keepCues(tl, removeCue(tl, "break"));
      expect([cue(noMid, "opening"), at(noMid, "a"), at(noMid, "d")]).toEqual([29_800, 44_600, 142_600]);
    }
  });
  it.each([true, false])("兩首硬放在同一個接點：只讓一份空白，拿掉一首另一首的還在（自動接合 %s）", (auto) => {
    const from = mid(base(auto));
    const tl = keepCues(from, placeMusic(from, "opening", at(from, "d"), music, NONE, "配樂"));
    expect(at(tl, "d")).toBe(142_600);
    expect(voice(tl)).toBeLessThanOrEqual(3500);
    for (const kind of ["opening", "break"] as const) {
      const left = keepCues(tl, removeCue(tl, kind));
      const x = cueOf(left, kind === "opening" ? "break" : "opening")!.clip;
      expect(at(left, "d")).toBeGreaterThanOrEqual(138_500);
      expect(endOf(x) - at(left, "d")).toBeLessThanOrEqual(kind === "opening" ? 1500 : 200);
    }
  });
  it("很短的音樂：頭尾少疊一點，至少一半是自己播", () => {
    const from = base();
    const tl = placeMusic(from, "break", 128_000, { ...music, outMs: 4000 }, NONE, "配樂");
    expect([cue(tl, "break"), at(tl, "d"), voice(tl)]).toEqual([127_000, 130_000, 2000]);
  });
  it("主軌鎖著不動", () => {
    const tl = O.setTrack(base(), "main", { locked: true });
    expect(mid(tl)).toBe(tl);
  });
  it("以前墊在講話下面的：打開、再剪都還是墊著，不會自己空出時間；拿掉重放才用新的", () => {
    const old = under();
    expect(O.tidy(old)).toBe(old);
    const tl = edit(old, (x) => O.cutSource(x, M, [{ startMs: 10_000, endMs: 20_000 }]));
    expect(at(tl, "d") - cue(tl, "break")).toBe(1300);
    expect(mainOf(tl).clips.every((x, i, l) => !i || x.startMs === endOf(l[i - 1]))).toBe(true);
    expect(cueOf(tl, "break")!.cue.next).toBeUndefined();
    const both = keepCues(old, open(old));
    expect(at(both, "d") - cue(both, "break")).toBe(1300);
    const off = removeCue(old, "break");
    expect(mainOf(off).clips).toEqual(mainOf(base()).clips);
    expect(voice(mid(off))).toBe(3500);
  });
  it("空的配樂軌直接用，不多開；兩首疊到才有第二條，名字不一樣", () => {
    const old = base();
    const tl = open({ ...old, tracks: [...old.tracks, { id: "e", kind: "audio", name: "配樂", duck: true, clips: [] }] });
    expect(tl.tracks).toHaveLength(3);
    expect(cueOf(tl, "opening")!.track).toMatchObject({ id: "e", name: "配樂" });
    expect(cueOf(tl, "opening")!.track.duck).toBeUndefined();
    const two = { ...tl, tracks: placeMusic({ ...tl, autoJoin: false }, "break", 30_000, music, NONE, "配樂").tracks };
    expect(two.tracks.map((t) => t.name).slice(2)).toEqual(["配樂", "配樂 2"]);
  });
  it("沒有配樂的時間軸完全不碰", () => {
    const [a, b] = [base(), cutAt(base(), 40_000).tl];
    expect(keepCues(a, b)).toBe(b);
  });
});

describe.each(["opening", "break"] as const)("兩份錄音都有配樂（%s），接起來", (kind) => {
  const song: CueMusic = { ...music, outMs: 10_000 };
  const half = (id: string, from: number, autoJoin: boolean): Half => ({ timeline: placeMusic({ ...newTimeline(id, 60_000), autoJoin }, kind, 0, { ...song, mediaId: `song-${id}` }, NONE, "配樂"), effects: [], markers: [], sections: [], id, at: from, endMs: from + 60_000 });
  /** ahead：新的那一份接在主要錄音前面。 */
  const joined = (autoJoin: boolean, ahead: boolean) => {
    const [a, b] = ahead ? [half("a", 60_000, autoJoin), half("b", 0, autoJoin)] : [half("a", 0, autoJoin), half("b", 60_000, autoJoin)];
    return single(a.timeline!, joinEdits("a", ahead ? b : a, ahead ? a : b, a).timeline!);
  };
  /** 只有這麼多疊在後面那一段的開頭，是故意的。 */
  const lap = kind === "break" ? 1500 : 200;
  const songs = (tl: Timeline) => tl.tracks.slice(1).flatMap((t) => t.clips).filter((x) => x.mediaId.startsWith("song")).sort((x, y) => x.startMs - y.startMs);
  /** 每一首響的時候，有多少人聲疊在上面。 */
  const over = (tl: Timeline) => songs(tl).map((x) => mainOf(tl).clips.reduce((s, v) => s + Math.max(0, Math.min(endOf(v), endOf(x)) - Math.max(v.startMs, x.startMs)), 0));
  const cases = [[true, false], [true, true], [false, false], [false, true]] as const;
  const cutIn = (at: number) => (x: Timeline) => O.splitAt(x, at, mainOf(x).clips.filter((v) => v.startMs < at && endOf(v) > at).map((v) => v.id));

  it.each(cases)("切一刀、剪掉一句、刪掉整段，兩首都不會多蓋到人聲（自動接合 %s、接在前面 %s）", (auto, ahead) => {
    const tl = joined(auto, ahead);
    expect(songs(tl).map((x) => x.startMs)).toEqual([0, 70_000 - lap]);
    expect(over(tl)).toEqual([lap, lap]);
    for (const at of [30_000, 100_000]) {
      const cut = edit(tl, cutIn(at));
      expect(mainOf(cut).clips).toHaveLength(3);
      expect([songs(cut).map((x) => x.startMs), over(cut)]).toEqual([[0, 70_000 - lap], [lap, lap]]);
    }
    // 剪掉前一份的一句、後一份的第一句、前一份的第一句
    for (const r of [[20_000, 25_000], [60_000, 63_000], [0, 3000]]) {
      const cut = edit(tl, (x) => O.cutSource(x, "a", [{ startMs: r[0], endMs: r[1] }], () => true));
      expect(over(edit(cut, cutIn(40_000)))).toEqual([lap, lap]);
      if (auto) expect(songs(cut)[1].startMs).toBe(r[0] === 60_000 ? 70_000 - lap : 70_000 - lap - (r[1] - r[0]));
    }
  });
  it.each(cases)("拿掉其中一首：那一塊空白收掉，另一首不動；剩下的那首歸按鈕管（自動接合 %s、接在前面 %s）", (auto, ahead) => {
    const tl = joined(auto, ahead);
    for (const n of [0, 1]) {
      const gone = edit(tl, (x) => O.removeClips(x, [songs(x)[n].id]));
      expect(songs(gone)).toHaveLength(1);
      expect(over(gone)).toEqual([lap]);
      expect(mainOf(gone).clips.reduce((s, v) => Math.max(s, endOf(v)), 0)).toBe(130_000 - lap);
      expect(cueOf(gone, kind)!.clip.id).toBe(songs(gone)[0].id);
      expect(endOf(mainOf(edit(gone, (x) => removeCue(x, kind))).clips[1]) - 60_000).toBe(60_000);
    }
  });
  it("整份搬到前面：各自的音樂跟著走", () => {
    const tl = joined(true, false);
    const [first, second] = mainOf(tl).clips;
    const swapped = edit(tl, (x) => O.moveClips(x, [second.id], second.id, { track: "main", startMs: 0 }).tl);
    expect(mainOf(swapped).clips.map((x) => x.id)).toEqual([second.id, first.id]);
    expect(Math.max(...over(swapped))).toBeLessThanOrEqual(2 * lap);
  });
  it("複製出來的那一份還是普通片段", () => {
    const tl = joined(true, false);
    const x = songs(tl)[1];
    const two = edit(tl, (y) => ({ ...y, tracks: y.tracks.map((t) => (t.clips.includes(x) ? { ...t, clips: [...t.clips, { ...x, id: "copy", startMs: 110_000 }] } : t)) }));
    expect(songs(two).filter((y) => y.cue).map((y) => y.id)).toEqual(songs(tl).map((y) => y.id));
  });
});
