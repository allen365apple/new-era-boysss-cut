// 最後更新：2027-01-02 14:49（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：時間軸下面那一區改叫「音效」
import { beforeEach, describe, expect, it, vi } from "vitest";

const played = vi.fn();
vi.mock("../engine/player", () => ({ heardMs: () => 0, seek: vi.fn(), seekSrc: vi.fn(), pause: vi.fn(), playRange: (...a: unknown[]) => played(...a) }));

import type { Transcript } from "../analysis/types";
import { api } from "../api";
import { chapterHints } from "../analysis/shownotes";
import { installCommands } from "../commands";
import { noteTrouble } from "../report/log";
import { useEdits } from "../store/edits";
import { outlineOf, useOutline } from "../store/outline";
import { useProject } from "../store/project";
import { useTimeline } from "../store/timeline";
import { useTranscript } from "../store/transcript";
import { derivedOf, timelineOf } from "../tracks/current";
import { endOf, type Timeline } from "../tracks/model";
import { COLORS } from "../tracks/colors";
import { clock, timeOf } from "./kit";
import { runTool, ToolError, TOOLS, toolsFor } from "./tools";

const M = "m1";
const WORDS = ["大家好", "今天", "來聊", "貓", "還有", "狗", "然後", "報稅", "最後", "再見"];
const tr = (): Transcript => {
  const words = WORDS.map((text, i) => ({ id: i, segId: 0, startMs: i * 1000, endMs: i * 1000 + 800, text, norm: text, prob: 1 }));
  return { words, segments: [], vad: [], language: "zh", model: "", sentences: words.map((w) => ({ id: w.id, wordIds: [w.id], startMs: w.startMs, endMs: w.endMs, endsWithQuestion: false })), durationMs: 10_000 };
};
const run = (name: string, args: unknown = {}) => runTool(M, name, args);
const past = () => useEdits.getState().past.length;
const undo = () => useEdits.getState().undo();
const fails = (name: string, args: unknown, why: RegExp) => {
  const n = past();
  expect(() => run(name, args)).toThrowError(why);
  expect(() => run(name, args)).toThrowError(ToolError);
  expect(past()).toBe(n);
};
/** 做一件事：一定是一筆復原，按一次就完全回去。 */
const once = (name: string, args: unknown) => {
  const [n, was] = [past(), JSON.stringify([timelineOf(M), useEdits.getState().effects[M] ?? [], useEdits.getState().sounds[M] ?? null, useEdits.getState().stems[M] ?? null])];
  const out = run(name, args);
  expect(out.edit).toBe(true);
  expect(past()).toBe(n + 1);
  undo();
  expect(JSON.stringify([timelineOf(M), useEdits.getState().effects[M] ?? [], useEdits.getState().sounds[M] ?? null, useEdits.getState().stems[M] ?? null])).toBe(was);
  useEdits.getState().redo();
  return out;
};
const main = () => timelineOf(M).tracks[0].clips;
/** 成品依序聽到錄音的哪幾段。 */
const heard = () => main().filter((c) => !c.muted).map((c) => [c.inMs, c.outMs]);
const joined = (tl: Timeline) => tl.tracks[0].clips.every((c, i, a) => c.startMs === (i ? endOf(a[i - 1]) : 0));
const media = (id: string, name: string, ms: number) => ({ id, path: `/x/${name}`, name, fingerprint: "", probe: { duration_ms: ms, channels: 2 }, analysis: "idle" });

describe("AI 用整個剪輯台", () => {
  beforeEach(() => {
    installCommands();
    played.mockClear();
    useOutline.setState({ byMedia: {}, free: {}, view: {}, past: {} });
    useEdits.setState({ past: [], future: [] });
    useEdits.getState().load(M, {});
    useEdits.getState().clear(M);
    useTimeline.getState().clearSelection();
    useTranscript.setState({ byMedia: { [M]: tr() }, local: {} });
    useProject.setState({ activeMediaId: M, targetLufs: -16, leveling: false, media: [media(M, "a.wav", 10_000), media("song", "片頭曲.mp3", 30_000), media("ding", "叮.wav", 500)] } as never);
  });

  it("時間：看得懂各種寫法，寫出去的讀得回來", () => {
    expect([timeOf("1:30", "a"), timeOf("0:02.5", "a"), timeOf("1:02:03", "a"), timeOf("90", "a"), timeOf(12.5, "a")]).toEqual([90_000, 2500, 3_723_000, 90_000, 12_500]);
    for (const ms of [0, 40, 600_000, 61_250, 3_723_004]) expect(timeOf(clock(ms), "a")).toBe(ms);
    expect(() => timeOf("一分半", "a")).toThrow(/m:ss/);
  });

  it("把幾句複製到最前面：後面往後推，原本的還在，一次復原", () => {
    const out = once("copy_part", { from: 4, to: 6, at: "start" });
    expect(heard()[0]).toEqual([2900, 5900]);
    expect(heard()[1]).toEqual([0, 10_000]);
    expect(joined(timelineOf(M))).toBe(true);
    expect(derivedOf(M).outMs).toBe(13_000);
    expect(out.text).toContain("還在原位");
  });

  it("要複製的地方中間剪過：只拿聽得到的", () => {
    run("cut_sentences", { ranges: [{ from: 5, to: 5 }] });
    const before = derivedOf(M).outMs;
    run("copy_part", { from: 4, to: 6, at: "start" });
    expect(heard().slice(0, 2)).toEqual([[2900, 3900], [4900, 5900]]);
    expect(derivedOf(M).outMs).toBe(before + 2000);
  });

  it("主軌自動接合關著：一樣是插進去往後推，不會蓋掉", () => {
    useEdits.getState().load(M, { timeline: { ...timelineOf(M), autoJoin: false } });
    once("copy_part", { from: 4, to: 4, at: "start" });
    expect(derivedOf(M).outMs).toBe(11_000);
    expect(timelineOf(M).autoJoin).toBe(false);
  });

  it.each([true, false])("複製、搬移：後面的配樂音效跟著推，原本的空白留著（自動接合 %s）", (autoJoin) => {
    const c = (id: string, mediaId: string, inMs: number, outMs: number, startMs: number) => ({ id, mediaId, inMs, outMs, startMs });
    const gap = autoJoin ? 0 : 1000;
    const tl = timelineOf(M);
    useEdits.getState().load(M, { timeline: { ...tl, autoJoin, tracks: [{ ...tl.tracks[0], clips: [c("a", M, 0, 4000, 0), c("b", M, 4000, 10_000, 4000 + gap)] }, { id: "t1", kind: "audio", clips: [c("早", "ding", 0, 500, 1000), c("晚", "ding", 0, 500, 6000 + gap)] }] } });
    const start = (id: string) => timelineOf(M).tracks.flatMap((x) => x.clips).find((x) => x.id === id)!.startMs;
    once("copy_part", { from: 8, to: 8, at: "0:02" });
    expect(heard()).toEqual([[0, 2000], [6900, 7900], [2000, 4000], [4000, 10_000]]);
    expect([start("早"), start("晚"), start("b")]).toEqual([1000, 7000 + gap, 5000 + gap]);
    undo();
    once("copy_part", { from: 9, to: 9, at: "start", move: true });
    expect(heard()).toEqual([[7900, 8900], [0, 4000], [4000, 7900], [8900, 10_000]]);
    expect([start("早"), start("晚")]).toEqual([2000, 7000 + gap]);
  });

  it("插到中間、放到最後、放到某句前面", () => {
    run("copy_part", { from: 1, to: 1, at: "end" });
    expect(heard()[1]).toEqual([0, 900]);
    undo();
    run("copy_part", { from: 1, to: 1, before_sentence: 6 });
    expect(heard()).toEqual([[0, 4900], [0, 900], [4900, 10_000]]);
  });

  it("搬過去：總長不變；搬進自己中間不行；鎖住講原因", () => {
    once("copy_part", { from: 8, to: 8, at: "start", move: true });
    expect(derivedOf(M).outMs).toBe(10_000);
    expect(heard()).toEqual([[6900, 7900], [0, 6900], [7900, 10_000]]);
    fails("copy_part", { start: "0:02", end: "0:06", at: "0:04", move: true }, /自己中間/);
    fails("copy_part", { from: 2, to: 3 }, /放到哪裡/);
    fails("copy_part", { at: "start" }, /哪一段/);
    const tl = timelineOf(M);
    useEdits.getState().load(M, { timeline: { ...tl, tracks: [{ ...tl.tracks[0], locked: true }, ...tl.tracks.slice(1)] } });
    fails("copy_part", { from: 2, to: 3, at: "start" }, /鎖住/);
  });

  it("沒講哪一段就用使用者選的", () => {
    useTimeline.getState().setRange({ startMs: 2000, endMs: 4000 });
    run("copy_part", { at: "start" });
    expect(heard()[0]).toEqual([2000, 4000]);
  });

  it("照時間剪、只保留、切一刀", () => {
    once("cut_time", { start: "0:02", end: "0:04" });
    expect(heard()).toEqual([[0, 2000], [4000, 10_000]]);
    once("cut_time", { start: "0:01", end: "0:03", keep_only: true });
    expect(heard()).toEqual([[1000, 2000], [4000, 5000]]);
    once("split_at", { at: "0:00.5" });
    expect(main()).toHaveLength(3);
    fails("split_at", { at: "0:00.5" }, /切不了/);
    fails("cut_time", { start: "0:04", end: "0:01" }, /沒有那個時間|晚/);
  });

  it("同一句有兩份時，章節、標記、逐字稿、上架用的時間都指正片那一份；剪掉兩份一起剪", () => {
    const at = () => run("get_state").text.split("\n").filter((l) => /「(甲|乙|記)」/.test(l)).join("\n");
    run("set_chapters", { chapters: [{ from: 1, title: "甲" }, { from: 7, title: "乙" }] });
    run("add_marker", { sentence: 8, title: "記" });
    for (const to of [{ at: "start" }, { before_sentence: 3 }, { at: "end" }]) {
      run("copy_part", { from: 7, to: 8, ...to });
      const late = "at" in to && to.at === "end" ? 0 : 2;
      expect(at()).toMatch(new RegExp(`第 7–10 句，(0:0${5 + late}|.*隔成.*)`));
      expect(at()).toContain(`第 8 句（0:0${7 + late}）`);
      expect(chapterHints(outlineOf(M)!.parts, tr(), derivedOf(M).keeps).find((h) => h.title === "乙")?.ms).toBeCloseTo(6000 + late * 1000, -3);
      undo();
    }
    run("copy_part", { from: 7, to: 8, at: "start" });
    once("cut_sentences", { ranges: [{ from: 7, to: 8 }] });
    expect(derivedOf(M).keeps.some((k) => k.srcStartMs < 7500 && k.srcEndMs > 6500)).toBe(false);
  });

  it.each([true, false])("搬移：底下的音效跟著它走，其他的跟著各自的內容，不會被擠開（自動接合 %s）", (autoJoin) => {
    const sfx = (id: string, startMs: number) => ({ id, mediaId: "ding", inMs: 0, outMs: 500, startMs });
    const spots = (to: object) => {
      const tl = timelineOf(M);
      useEdits.getState().load(M, { timeline: { ...tl, autoJoin, tracks: [{ ...tl.tracks[0], clips: [{ id: "a", mediaId: M, inMs: 0, outMs: 10_000, startMs: 0 }] }, { id: "t1", kind: "audio", clips: [sfx("前", 500), sfx("裡", 3200), sfx("後", 5000), sfx("尾", 9000)] }] } });
      // 2.9–3.9 秒那一句
      once("copy_part", { from: 4, to: 4, move: true, ...to });
      const s = Object.fromEntries(timelineOf(M).tracks[1].clips.map((c) => [c.id, c.startMs]));
      return [s["前"], s["裡"], s["後"], s["尾"]];
    };
    const hole = autoJoin ? 0 : 1000;
    expect(spots({ at: "start" })).toEqual([1500, 300, 5000 + hole, 9000 + hole]);
    expect(spots({ at: "0:07" })).toEqual([500, 6300 + hole, 4000 + hole, 9000 + hole]);
    expect(spots({ at: "end" })).toEqual([500, 9300 + hole, 4000 + hole, 8000 + hole]);
  });

  it("搬開頭第一句：比它長的片頭音樂留在原地；整集的效果照樣是整集", () => {
    const tl = timelineOf(M);
    useEdits.getState().load(M, { timeline: { ...tl, tracks: [{ ...tl.tracks[0], clips: [{ id: "a", mediaId: M, inMs: 0, outMs: 10_000, startMs: 0 }] }, { id: "t1", kind: "audio", clips: [{ id: "片頭", mediaId: "ding", inMs: 0, outMs: 5000, startMs: 0 }] }] } });
    useEdits.getState().addEffects(M, [{ id: "fx", kind: "declick", startMs: 0, endMs: 10_000 }], "去啪聲");
    expect(run("get_timeline").text).toMatch(/去.*0:00–0:10$/m);
    once("copy_part", { from: 1, to: 1, move: true, at: "end" });
    expect(timelineOf(M).tracks[1].clips[0].startMs).toBe(0);
    expect(run("get_timeline").text).toMatch(/去.*0:00–0:10$/m);
  });

  it("搬章節：清單照聽到的順序排，時間是它實際的位置", () => {
    // 1–4、5–7、8–10 三章，把第二章搬到最後
    run("set_chapters", { chapters: [{ from: 1, title: "甲" }, { from: 5, title: "乙" }, { from: 8, title: "丙" }] });
    run("copy_part", { from: 5, to: 7, move: true, at: "end" });
    const rows = run("get_state").text.split("\n").filter((x) => /^\d\. 第/.test(x));
    expect(rows.map((x) => x.replace(/.*「(.)」/, "$1"))).toEqual(["甲", "丙", "乙"]);
    expect(rows.map((x) => /0:0(\d)–/.exec(x)?.[1])).toEqual(["0", "3", "7"]);
  });

  it("主軌靜音：章節、長度照樣在", () => {
    run("set_chapters", { chapters: [{ from: 1, title: "甲" }, { from: 5, title: "乙" }] });
    const was = run("get_state").text;
    run("set_track", { track: 1, muted: true });
    expect(run("get_state").text.replace(/.*畫面.*/, "")).toBe(was.replace(/.*畫面.*/, ""));
  });

  it("調一段的音量：前後切開只動那一段；複製過的兩份都改；選取不受影響", () => {
    useTimeline.getState().setRange({ startMs: 100, endMs: 200 });
    once("set_volume", { from: 4, to: 5, change_db: 3 });
    expect(main().map((c) => c.gainDb ?? 0)).toEqual([0, 3, 0]);
    expect(useTimeline.getState().range).toEqual({ startMs: 100, endMs: 200 });
    run("copy_part", { from: 4, to: 5, at: "start" });
    const out = run("set_volume", { from: 4, to: 5, change_db: -1 });
    expect(main().map((c) => c.gainDb ?? 0)).toEqual([2, 0, 2, 0]);
    expect(out.text).toContain("2 份");
  });

  it("靜音是指定的，不是切換；淡入淡出", () => {
    once("set_volume", { start: "0:02", end: "0:04", mute: true });
    fails("set_volume", { start: "0:02", end: "0:04", mute: true }, /沒有變化/);
    run("set_volume", { start: "0:02", end: "0:04", mute: false });
    expect(main().some((c) => c.muted)).toBe(false);
    once("set_volume", { start: "0:00", end: "0:02", fade_in_ms: 500 });
    expect(main()[0].fadeInMs).toBe(500);
    fails("set_volume", { from: 2 }, /要給一樣/);
  });

  it("微調剪過的地方：晚一點剪、早一點接，一筆復原；還原", () => {
    run("cut_sentences", { ranges: [{ from: 4, to: 5 }] });
    const at = clock(main()[1].startMs);
    const [a, b] = [main()[0].outMs, main()[1].inMs];
    once("adjust_cut", { at, start_ms: 100, end_ms: -50 });
    expect([main()[0].outMs, main()[1].inMs]).toEqual([a + 100, b - 50]);
    run("adjust_cut", { at, reset: true });
    expect([main()[0].outMs, main()[1].inMs]).toEqual([a, b]);
    fails("adjust_cut", { at: "0:08", start_ms: 50 }, /沒有剪過/);
    fails("adjust_cut", { at }, /50 的倍數/);
  });

  it("交叉淡化：加、改長度、拿掉", () => {
    run("cut_sentences", { ranges: [{ from: 4, to: 6 }] });
    const at = clock(main()[1].startMs);
    once("crossfade", { at, ms: 300 });
    expect(main()[1].xfade?.ms).toBe(300);
    once("crossfade", { at, ms: 100 });
    expect(main()[1].xfade?.ms).toBe(100);
    once("crossfade", { at, ms: 0 });
    expect(main()[1].xfade).toBeUndefined();
    fails("crossfade", { at, ms: 0 }, /本來就沒有/);
    fails("crossfade", { at: "0:06" }, /沒有兩段接在一起/);
  });

  it("放音檔：片頭、片尾、音效；專案裡沒有就請使用者加", () => {
    once("add_audio", { audio: "片頭曲", at: "start", length: "0:05" });
    const bed = timelineOf(M).tracks[1];
    expect(bed.duck).toBe(true);
    expect(bed.clips[0]).toMatchObject({ mediaId: "song", startMs: 0, outMs: 5000, gainDb: -12 });
    once("add_audio", { audio: "ding", at: "0:07" });
    expect(timelineOf(M).tracks.flatMap((x) => x.clips).find((c) => c.mediaId === "ding")).toMatchObject({ startMs: 7000, gainDb: -6 });
    fails("add_audio", { audio: "海浪" }, /片頭曲/);
    useProject.setState({ media: [media(M, "a.wav", 10_000)] } as never);
    fails("add_audio", { audio: "海浪" }, /pick: true/);
  });

  it("動一個片段、軌道的設定；主軌不能刪", () => {
    run("add_audio", { audio: "ding", at: "0:07" });
    const id = timelineOf(M).tracks[1].clips[0].id;
    expect(run("get_timeline").text).toContain(id);
    once("edit_clip", { clip: id, action: "move", at: "0:03" });
    expect(timelineOf(M).tracks[1].clips[0].startMs).toBe(3000);
    once("edit_clip", { clip: id, action: "trim", tail_ms: 200 });
    expect(timelineOf(M).tracks[1].clips[0].outMs).toBe(300);
    once("set_volume", { clip: id, change_db: 2 });
    once("set_track", { track: 2, gain_db: -3, muted: true, name: "音效軌" });
    expect(timelineOf(M).tracks[1]).toMatchObject({ gainDb: -3, muted: true, name: "音效軌" });
    once("edit_clip", { clip: id, action: "delete" });
    once("set_track", { track: 2, delete: true });
    fails("set_track", { track: 1, delete: true }, /主軌不能刪/);
    fails("set_track", { track: 9, muted: true }, /track 要是/);
    fails("edit_clip", { clip: "沒有", action: "delete" }, /找不到/);
    fails("edit_clip", { clip: main()[0].id, action: "move", at: "0:03" }, /copy_part/);
  });

  it("錄音區：加軌、放進去是原音量、換順序不跨區", () => {
    expect(run("get_timeline").text).toMatch(/主軌，錄音區[\s\S]*音效區/);
    once("timeline_option", { action: "add_track", zone: "voice", name: "電話" });
    expect(timelineOf(M).tracks.map((x) => x.kind)).toEqual(["main", "voice", "audio"]);
    once("add_audio", { audio: "ding", at: "0:07", zone: "voice" });
    const x = timelineOf(M).tracks[1];
    expect([x.name, x.clips[0].mediaId, x.clips[0].gainDb]).toEqual(["電話", "ding", undefined]);
    fails("set_track", { track: 2, position: 3 }, /錄音區/);
    fails("set_track", { track: 2, duck: true }, /錄音/);
    fails("timeline_option", { action: "add_track", zone: "廚房" }, /zone/);
  });

  it("片尾音樂：補錄的比主錄音晚結束，就收在補錄結束的那一刻", () => {
    const at = () => timelineOf(M).tracks.flatMap((x) => x.clips).find((c) => c.mediaId === "song")!.startMs;
    once("add_audio", { audio: "song", at: "end", length: "0:08" });
    const alone = at();
    undo();
    once("timeline_option", { action: "add_track", zone: "voice", name: "電話" });
    once("add_audio", { audio: "ding", at: "0:20", zone: "voice" });
    once("add_audio", { audio: "song", at: "end", length: "0:08" });
    expect(at() - alone).toBe(20_500 - 10_000);
  });

  it("自動接合、空白、新增與刪掉空軌", () => {
    once("timeline_option", { action: "auto_join_off" });
    run("edit_clip", { clip: (run("split_at", { at: "0:03" }), main()[0].id), action: "delete" });
    expect(main()[0].startMs).toBe(3000);
    once("timeline_option", { action: "close_gaps" });
    expect(main()[0].startMs).toBe(0);
    once("timeline_option", { action: "auto_join_on" });
    const n = timelineOf(M).tracks.length;
    once("timeline_option", { action: "add_track", name: "備用" });
    expect(timelineOf(M).tracks[n].name).toBe("備用");
    once("timeline_option", { action: "remove_empty_tracks" });
    fails("timeline_option", { action: "爆炸" }, /action 要是/);
  });

  it("效果：每一個都列得出來、加得上去；值超過就夾住；拿得掉", () => {
    const list = run("apply_effect", { effect: "list" }).text;
    for (const x of ["normalize", "declick", "declip", "hum", "dc", "echo", "reverb", "reverse", "pitch"]) expect(list).toContain(`${x}：`);
    for (const x of ["declick", "declip", "hum", "dc", "echo", "reverb", "reverse", "pitch"]) once("apply_effect", { effect: x, from: 3, to: 4 });
    const fx = useEdits.getState().effects[M];
    expect(fx).toHaveLength(8);
    run("apply_effect", { effect: "echo", from: 3, to: 4, values: { delayMs: 99_999 } });
    expect(useEdits.getState().effects[M]).toHaveLength(8);
    expect(useEdits.getState().effects[M].find((e) => e.kind === "echo")?.params?.delayMs).toBe(1000);
    fails("apply_effect", { effect: "echo", from: 3, values: { wow: 1 } }, /沒有 wow/);
    fails("apply_effect", { effect: "autotune", from: 3 }, /沒有「autotune」/);
    fails("apply_effect", { effect: "normalize", from: 3 }, /波形/);
    once("remove_effect", { effect_id: useEdits.getState().effects[M][0].id });
    once("remove_effect", { effect_id: "all" });
    fails("remove_effect", { effect_id: "all" }, /沒有加過/);
  });

  it("整集聲音：只改給的那幾樣、夾在拉桿範圍、一筆復原", () => {
    once("set_sound", { denoise: { db: 99 }, eq: { preset: "muddy" }, compressor: { ratio: 4 } });
    const s = useEdits.getState().sounds[M];
    expect(s.denoise).toMatchObject({ on: true, db: 24, rumbleHz: 80 });
    expect(s.eq.bands.map((b) => b.db)).toEqual([-2, -4, 3, 2]);
    expect(s.comp).toMatchObject({ on: true, ratio: 4 });
    once("set_sound", { eq: { high: { db: -1 } }, master_gain_db: 3 });
    expect(useEdits.getState().sounds[M].eq.bands.map((b) => b.db)).toEqual([-2, -4, 3, -1]);
    expect(useEdits.getState().sounds[M].gainDb).toBe(3);
    run("set_sound", { master_gain_db: "auto", denoise: { on: false } });
    expect(useEdits.getState().sounds[M]).toMatchObject({ gainDb: null, denoise: { on: false, db: 24 } });
    fails("set_sound", { denoise: { power: 3 } }, /沒有 power/);
    fails("set_sound", { eq: { preset: "搖滾" } }, /preset 只有/);
    fails("set_sound", {}, /要給一樣/);
    fails("set_sound", { target_lufs: -5 }, /target_lufs/);
    fails("set_sound", { lift_quiet_db: 3 }, /分析/);
    once("set_sound", { reset: true });
    expect(useEdits.getState().sounds[M]).toBeUndefined();
  });

  it("目標響度、逐段平衡：跟降噪那些一起改也是一筆，復原全部回去", () => {
    once("set_sound", { target_lufs: -14 });
    undo();
    expect(useProject.getState()).toMatchObject({ targetLufs: -16, leveling: false });
    once("set_sound", { target_lufs: -14, leveling: true, denoise: { db: 12 } });
    expect(useProject.getState()).toMatchObject({ targetLufs: -14, leveling: true });
    run("undo_last");
    expect(useProject.getState()).toMatchObject({ targetLufs: -16, leveling: false });
    expect(useEdits.getState().sounds[M]).toBeUndefined();
    run("redo_last");
    expect(useProject.getState()).toMatchObject({ targetLufs: -14, leveling: true });
    // 之後使用者自己改過的，復原時不蓋掉
    useProject.getState().setTargetLufs(-19);
    undo();
    expect(useProject.getState().targetLufs).toBe(-19);
  });

  it("分軌麥克風：沒有分軌就不列；調整條、只靜音某一段", () => {
    expect(toolsFor(M, "codex").map((x) => x.name)).not.toContain("set_mic");
    fails("set_mic", { mic: "s1", muted: true }, /沒有分軌/);
    useEdits.getState().load(M, { stems: { list: [{ id: "s1", mediaId: "song", name: "阿明", muted: true }, { id: "s2", mediaId: "ding", muted: true }] } });
    expect(toolsFor(M, "codex").map((x) => x.name)).toContain("set_mic");
    once("set_mic", { mic: "阿明", gain_db: 4 });
    const out = once("set_mic", { mic: "s1", from: 3, to: 4, muted: true });
    const s = useEdits.getState().stems[M];
    expect(s.list[0]).toMatchObject({ gainDb: 4, patches: [{ startMs: 1900, endMs: 3900, gainDb: null }] });
    expect([s.mix?.muted, s.list[0].muted]).toEqual([true, undefined]);
    expect(out.text).toContain("各支麥克風");
    once("set_mic", { mic: "s1", from: 3, to: 4, clear: true });
    once("set_mic", { listen: "mix" });
    fails("set_mic", { mic: "誰", muted: true }, /s1（阿明）/);
    useEdits.getState().load(M, { stems: { list: [{ id: "s1", mediaId: "song", name: "阿明", locked: true }, { id: "s2", mediaId: "ding" }] } });
    fails("set_mic", { mic: "s1", from: 3, to: 4, muted: true }, /「阿明」鎖住了/);
    fails("set_mic", { mic: "s1", remove: true }, /「阿明」鎖住了/);
    expect(run("get_timeline").text).toMatch(/s1「阿明」鎖住/);
    expect(once("set_mic", { mic: "s1", locked: false }).text).toContain("解鎖");
    once("set_mic", { mic: "s1", locked: true });
    fails("set_mic", { mic: "mix", locked: true }, /set_track/);
    once("set_mic", { mic: "s2", from: 3, to: 4, muted: true });
  });

  it("標記改名、拿掉；選起來播給他聽；重做最近退掉的", () => {
    run("add_marker", { sentence: 5, title: "預告" });
    once("edit_marker", { marker: 1, title: "開場用" });
    expect(run("get_state").text).toContain("1. 第 5 句（0:04）「開場用」");
    once("edit_marker", { marker: 1, delete: true });
    run("undo_last");
    expect(useEdits.getState().markers[M]).toHaveLength(1);
    run("redo_last");
    expect(useEdits.getState().markers[M]).toHaveLength(0);
    // 復原過的都拿回來了又多叫一次：不算失敗，也不寫一行給人看
    expect(run("redo_last")).toMatchObject({ label: "", text: expect.stringContaining("都已經拿回來") });
    expect(run("redo_last").edit).toBeUndefined();
    run("show_part", { from: 3, to: 4, play: true });
    expect(played).toHaveBeenCalledWith(1900, 3900);
    expect(useTimeline.getState().range).toEqual({ startMs: 1900, endMs: 3900 });
  });

  it("改逐字稿的錯字：只改字不動時間軸，改得回來", () => {
    const n = past();
    expect(run("fix_words", { wrong: "報稅", right: "報睡" }).text).toContain("1 處");
    expect(useTranscript.getState().byMedia[M].words[7].text).toBe("報睡");
    expect(past()).toBe(n);
    run("fix_words", { revert: true });
    expect(useTranscript.getState().byMedia[M].words[7].text).toBe("報稅");
    fails("fix_words", { wrong: "沒有這個", right: "a" }, /找不到/);
  });

  it("複製到開頭的叫「開頭精華」，改得了名、拿得掉，正片和章節不動", () => {
    run("set_chapters", { chapters: [{ from: 1, title: "甲" }, { from: 7, title: "乙" }] });
    const chapters = JSON.stringify(useEdits.getState().sections[M] ?? []);
    run("copy_to_front", { ranges: [{ from: 7, to: 8 }] });
    const names = () => main().map((c) => c.name ?? "");
    expect(names()).toEqual(["開頭精華", ...names().slice(1).map(() => "")]);
    expect(run("get_state").text).toContain("「開頭精華」");
    expect(run("get_state").text).toMatch(/「開頭精華」（.+色，複製自 正片 .+「乙」）/);
    once("name_part", { from: 7, to: 8, color: COLORS[0].name });
    expect(main()[0].color).toBe(0);
    expect(names()[0]).toBe("開頭精華");
    expect(run("get_timeline").text).toContain(`${COLORS[0].name}色`);
    // 用時間講
    once("name_part", { start: "0:00", end: "0:02", name: "先聽這段" });
    expect(names()[0]).toBe("先聽這段");
    // 用句子講：指的是複製出來的那一份
    once("name_part", { from: 7, to: 8, name: "預告" });
    expect(names()).toEqual(["預告", ...names().slice(1).map(() => "")]);
    once("name_part", { clip: main()[0].id, name: "片段名" });
    expect(run("get_timeline").text).toContain("名字「片段名」");
    fails("name_part", { clip: main()[0].id, name: "片段名" }, /本來就叫/);
    fails("name_part", { start: "0:00", end: "0:02" }, /要給 name/);
    once("name_part", { from: 7, to: 8, clear: true });
    expect(names().every((x) => !x)).toBe(true);
    expect(JSON.stringify(useEdits.getState().sections[M] ?? [])).toBe(chapters);
  });

  it("copy_part 放到開頭也取名；再複製不沿用原名；搬移不能順便取名", () => {
    run("copy_part", { from: 4, to: 5, at: "start" });
    expect(main()[0].name).toBe("開頭精華");
    run("copy_part", { start: "0:00", end: "0:01", at: "end" });
    expect(main()[main().length - 1].name).toBeUndefined();
    fails("copy_part", { from: 2, to: 2, at: "end", move: true, name: "a" }, /name_part/);
  });

  it("單獨一個章節：塗、改名、換顏色、拿掉，其他的不動", () => {
    fails("edit_chapter", { chapter: 1, title: "a" }, /還沒有塗顏色/);
    run("edit_chapter", { from: 1, to: 4, title: "開場", color: COLORS[2].name });
    run("edit_chapter", { from: 6, to: 9, title: "正題" });
    const list = () => useEdits.getState().sections[M];
    expect(list().map((x) => x.title)).toEqual(["開場", "正題"]);
    expect(list()[0].color).toBe(2);
    const other = JSON.stringify(list()[0]);
    const n = past();
    expect(run("edit_chapter", { chapter: 2, title: "主題", color: `${COLORS[4].name}色` }).edit).toBe(true);
    expect(past()).toBe(n + 1);
    expect(list()[1]).toMatchObject({ title: "主題", color: 4 });
    expect(JSON.stringify(list()[0])).toBe(other);
    undo();
    expect(list()[1].title).toBe("正題");
    run("edit_chapter", { chapter: 2, remove: true });
    expect(list()).toHaveLength(1);
    fails("edit_chapter", { chapter: 5, title: "a" }, /1 到 1/);
    fails("edit_chapter", { chapter: 1, color: "彩虹" }, /color 只有/);
    fails("edit_chapter", { chapter: 1, title: "開場" }, /沒有變化/);
  });

  it("軌道換順序、只收一處空白", () => {
    run("timeline_option", { action: "add_track", name: "甲" });
    run("timeline_option", { action: "add_track", name: "乙" });
    const names = () => timelineOf(M).tracks.map((x) => x.name);
    const [a, b] = [names().indexOf("甲") + 1, names().indexOf("乙") + 1];
    once("set_track", { track: b, position: a });
    expect([names()[a - 1], names()[b - 1]]).toEqual(["乙", "甲"]);
    fails("set_track", { track: 1, position: 2 }, /主軌固定/);
    fails("set_track", { track: 2, position: 1 }, /position 要是/);
    run("timeline_option", { action: "auto_join_off" });
    for (const at of ["0:01", "0:02", "0:05", "0:06"]) run("split_at", { at });
    const [, x, , y] = main().map((c) => c.id);
    for (const clip of [x, y]) run("edit_clip", { clip, action: "delete" });
    expect(main().map((c) => c.startMs)).toEqual([0, 2000, 6000]);
    once("timeline_option", { action: "close_gaps", at: "0:05.5" });
    expect(main().map((c) => c.startMs)).toEqual([0, 2000, 5000]);
    fails("timeline_option", { action: "close_gaps", at: "0:03" }, /沒有空白/);
  });

  it("標記：換顏色、移到別的時間", () => {
    run("add_marker", { sentence: 5, title: "預告" });
    const m = () => useEdits.getState().markers[M][0];
    once("edit_marker", { marker: 1, color: COLORS[3].name });
    expect(m()).toMatchObject({ title: "預告", color: 3 });
    once("edit_marker", { marker: 1, at: "0:07" });
    expect(m()).toMatchObject({ title: "預告", color: 3, ms: 7000 });
    fails("edit_marker", { marker: 1, at: "0:07" }, /沒有變化/);
    once("add_marker", { at: "0:02.5", title: "笑點" });
    expect(useEdits.getState().markers[M].find((x) => x.title === "笑點")?.ms).toBe(2500);
  });

  it("麥克風：獨聽不算剪輯，拿掉一條可以復原", () => {
    useEdits.getState().load(M, { stems: { list: [{ id: "s1", mediaId: "song", name: "阿明", muted: true }, { id: "s2", mediaId: "ding", muted: true }] } });
    const n = past();
    expect(run("set_mic", { mic: "阿明", solo: true }).edit).toBeUndefined();
    expect(past()).toBe(n);
    fails("set_mic", { mic: "阿明", solo: true }, /沒有變化/);
    run("set_mic", { mic: "阿明", solo: false });
    once("set_mic", { mic: "s2", remove: true });
    expect(useEdits.getState().stems[M].list.map((x) => x.id)).toEqual(["s1"]);
    fails("set_mic", { mic: "mix", remove: true }, /混音不能拿掉/);
    fails("set_mic", { remove_empty: true }, /沒有空的聲道/);
    useEdits.getState().load(M, { stems: { list: [{ id: "s1", mediaId: "song", name: "阿明", muted: true }, { id: "e1", name: "空的" }, { id: "e2" }] } } as never);
    once("set_mic", { remove_empty: true });
    expect(useEdits.getState().stems[M].list.map((x) => x.id)).toEqual(["s1"]);
  });

  it("選單上的指令：列得出來、按得動，改到剪輯才算；不該按的按不到", () => {
    const [list, byHand] = run("menu_command", { command: "list" }).text.split("要使用者自己按的");
    for (const x of ["view.snap", "select.markIn", "file.export", "tool.settings", "view.lang.en"]) expect(list).toContain(`${x}：`);
    for (const x of ["edit.undo", "edit.redo", "file.new", "file.open", "file.save", "file.saveAs", "file.recent", "view.webWindow", "view.ai"]) {
      expect(list).not.toContain(`${x}：`);
    }
    for (const x of ["edit.undo", "edit.redo", "edit.moveTo"]) fails("menu_command", { command: x }, /自己/);
    // 這幾個不能替他按，但講得出在哪、帶得過去
    const project = useProject.getState();
    for (const [x, path] of [["file.save", "☰ → 檔案 → 儲存專案"], ["file.saveAs", "☰ → 檔案 → 另存專案…"], ["file.open", "☰ → 檔案 → 開啟音檔"]]) {
      expect(byHand).toContain(`${x}：${path}`);
      const out = run("menu_command", { command: x });
      expect(out.spot).toMatchObject({ key: `item:${x}`, where: expect.stringContaining(path) });
      expect(out.text).toContain("沒有替他按");
      expect(out.edit).toBeUndefined();
    }
    expect(useProject.getState()).toBe(project);
    // 連著工作台時，按「上架」就送出去了
    expect(list).not.toContain("file.publish：");
    expect(run("menu_command", { command: "file.publish" })).toMatchObject({ text: expect.stringMatching(/沒有替他按.*上架/), spot: { name: expect.stringContaining("上架") } });
    fails("menu_command", { command: "export.leveling" }, /set_sound/);
    fails("menu_command", { command: "沒有" }, /沒有「沒有」/);
    const snap = useTimeline.getState().snap;
    expect(run("menu_command", { command: "view.snap" }).edit).toBeUndefined();
    expect(useTimeline.getState().snap).not.toEqual(snap);
    run("show_part", { from: 3, to: 4 });
    const n = past();
    expect(run("menu_command", { command: "edit.cut" }).edit).toBe(true);
    expect(past()).toBe(n + 1);
    run("undo_last");
    expect(past()).toBe(n);
  });

  it("換到別的錄音：每個會動手的工具都不動", () => {
    useProject.setState({ activeMediaId: "song" } as never);
    // 回報問題跟哪個錄音無關
    for (const x of TOOLS.filter((x) => !x.later && x.name !== "report_bug")) expect(() => run(x.name, { from: 2, to: 3, at: "start", track: 1, action: "delete", clip: "c0", mic: "s1", wrong: "a", right: "b", window: "export", effect: "echo", change_db: 1, items: [{ from: 2, to: 3, title: "a" }], ranges: [{ from: 2, to: 3 }], chapters: [{ from: 1, title: "a" }], sentence: 2, text: "a", title: "a", query: "a", marker: 1, effect_id: "all", name: "a", command: "list", speed: 2 })).toThrow(/換到別的錄音/);
  });

  it("回報問題：只放一張卡片，不會自己送出；想法不附錯誤訊息", () => {
    const send = vi.spyOn(api, "reportSend");
    noteTrouble("open /Users/ming/a.wav failed");
    const bug = { kind: "bug", title: "按分割沒有反應", text: "拖 /Users/ming/EP1.wav 進來後按分割，沒有切開。" };
    const r = run("report_bug", bug);
    expect(r.report).toMatchObject({ kind: "report", status: "pending", type: "bug", title: bug.title, text: "拖 〈路徑〉/EP1.wav 進來後按分割，沒有切開。" });
    expect(r.report?.extra).toContain("open 〈路徑〉/a.wav failed");
    expect(run("report_bug", { ...bug, kind: "idea" }).report?.extra).not.toContain("failed");
    expect(r.text).toContain("還沒有送出");
    expect(send).not.toHaveBeenCalled();
    expect(() => run("report_bug", { ...bug, text: " " })).toThrow();
  });

  it("復原紀錄滿了（200 筆）還是認得哪一筆是自己做的", () => {
    for (let i = 0; i < 205; i++) useEdits.getState().addMarker(M, i, `${i}`);
    run("cut_sentences", { ranges: [{ from: 2, to: 3 }] });
    expect(run("undo_last").text).toContain("復原了");
  });
});
