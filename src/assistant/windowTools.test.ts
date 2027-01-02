// 最後更新：2027-01-02 15:59（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：選單指令多一個「自己修 Bug…」
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../engine/player", () => ({ heardMs: () => 0, seek: vi.fn(), seekSrc: vi.fn(), pause: vi.fn(), playRange: vi.fn(), setRate: vi.fn() }));
const picked = vi.hoisted(() => ({ dir: null as string | null, file: null as string | null }));
vi.mock("../ui", async (real) => ({ ...(await real<typeof import("../ui")>()), pickDirectory: async () => picked.dir, pickOpenFile: async () => picked.file }));

import type { Transcript } from "../analysis/types";
import { api } from "../api";
import { installCommands } from "../commands";
import { allCommands, useCommands } from "../commands/registry";
import { useDialogs } from "../store/dialogs";
import { arrange, readLayout, resized, useDock, type PanelId } from "../store/dock";
import { useEdits } from "../store/edits";
import { useJobs } from "../store/jobs";
import { useProject } from "../store/project";
import { useSettings } from "../store/settings";
import { usePublish } from "../store/shownotes";
import { useSpeech } from "../store/speech";
import { useTranscript } from "../store/transcript";
import { NOT_FOR_AI } from "./moreTools";
import { runLater, runTool, ToolError } from "./tools";

const M = "m1";
const words = Array.from({ length: 10 }, (_, i) => ({ id: i, segId: 0, startMs: i * 1000, endMs: i * 1000 + 800, text: `第${i}句`, norm: `第${i}句`, prob: 1 }));
const tr = { words, segments: [], vad: [], language: "zh", model: "", sentences: words.map((w) => ({ id: w.id, wordIds: [w.id], startMs: w.startMs, endMs: w.endMs, endsWithQuestion: false })), durationMs: 10_000 } as Transcript;
const run = (name: string, args: unknown = {}) => runTool(M, name, args);
const wait = { backend: "claude", heard: { n: 0 }, live: () => true, busy: () => {}, onStop: () => {}, mayHear: async () => false };
const change = (args: unknown) => runLater(M, "change_settings", args, wait);
const past = () => useEdits.getState().past.length;
const undo = () => useEdits.getState().undo();
const props = (id: string) => useDialogs.getState().stack.find((e) => e.id === id)?.props as Record<string, never> | undefined;
const later = () => new Promise((r) => setTimeout(r, 0));
const file = (id: string, name: string) => ({ id, path: `/x/${name}`, name, fingerprint: "", probe: { duration_ms: 10_000, audio: { channels: 2 } }, analysis: "ready" });

beforeEach(() => {
  installCommands();
  vi.spyOn(api, "settingsSet").mockImplementation(async (s) => s);
  vi.spyOn(api, "speechReady").mockResolvedValue(true);
  vi.spyOn(api, "speechModels").mockImplementation(async () => {
    const rows = [{ name: "large-v3", path: "/m/large", size_mb: 3100, partial_mb: 0, known: true }, { name: "small", path: null, size_mb: 487, partial_mb: 0, known: true }];
    return { rows, active: Math.max(0, rows.findIndex((r) => r.name === useSettings.getState().s.asr_model)) };
  });
  Object.assign(picked, { dir: null, file: null });
  useEdits.setState({ past: [], future: [] });
  useEdits.getState().load(M, {});
  useDialogs.getState().closeAll();
  useJobs.setState({ jobs: [] });
  useSpeech.setState({ models: null });
  useSettings.setState((s) => ({ s: { ...s.s, asr_model: "large-v3", asr_language: "zh", target_lufs: -16, output_dir: null, export_presets: [] } }));
  useTranscript.setState({ byMedia: { [M]: tr }, local: {} });
  useProject.setState({ activeMediaId: M, name: null, targetLufs: -16, leveling: false, media: [file(M, "EP7.wav"), file("song", "片頭.mp3")] } as never);
});

describe("其他視窗：先設好，最後一下是人按", () => {
  it("轉檔、合併：設好選項，沒有開始做；再講一次只換那一樣", () => {
    const out = run("prepare_window", { window: "convert", files: ["片頭"], format: "wav", bit_depth: 24, channels: "mono" });
    expect(out.text).toContain("還沒有轉");
    expect(props("convert")).toMatchObject({ paths: ["/x/片頭.mp3"], draft: { format: "wav", bitDepth: 24, channels: 1 } });
    run("prepare_window", { window: "convert", normalize: true });
    expect(props("convert")).toMatchObject({ paths: ["/x/片頭.mp3"], draft: { format: "wav", targetLufs: -16 } });
    run("prepare_window", { window: "merge", files: ["片頭.mp3", "EP7"], join: "crossfade", join_ms: 9000 });
    expect(props("merge")).toMatchObject({ draft: { media: ["song", M], join: "crossfade", joinMs: 3000 } });
    expect(useJobs.getState().jobs).toHaveLength(0);
    expect(past()).toBe(0);
  });

  it("片頭片尾、字幕", () => {
    expect(run("prepare_window", { window: "intro_outro", files: ["片頭"], where: "outro", gain_db: -20, duck: false }).text).toContain("片尾");
    expect(props("introOutro")).toMatchObject({ draft: { media: "song", where: "outro", gainDb: -20, duck: false } });
    run("prepare_window", { window: "captions", format: "vtt" });
    expect(props("captions")).toEqual({ format: "vtt" });
    expect(past()).toBe(0);
  });

  it("做不到的講原因，不打開", () => {
    for (const [args, why] of [
      [{ window: "convert", files: ["沒有"] }, /媒體清單裡沒有.*片頭/],
      [{ window: "convert", format: "mp3", bit_depth: 24 }, /沒有位元深度/],
      [{ window: "intro_outro", files: ["EP7"] }, /主要的錄音/],
      [{ window: "captions", format: "doc" }, /format 只有/],
      [{}, /要給 window/],
    ] as const) {
      expect(() => run("prepare_window", args)).toThrowError(why);
      expect(() => run("prepare_window", args)).toThrowError(ToolError);
    }
    useJobs.setState({ jobs: [{ id: "j", kind: "convert", status: "running" }] } as never);
    expect(() => run("prepare_window", { window: "convert" })).toThrowError(/正在轉檔/);
    expect(useDialogs.getState().stack).toHaveLength(0);
  });

  it("輸出預設：存得了新的、復原得掉；同名的不蓋掉", () => {
    const out = run("prepare_export", { format: "wav", bit_depth: 24, target_lufs: -14, save_as: "給剪片的" });
    expect(out.edit).toBe(true);
    expect(useSettings.getState().s.export_presets).toMatchObject([{ label: "給剪片的", format: "wav", bit_depth: 24, target_lufs: -14, leveling: false }]);
    expect(() => run("prepare_export", { save_as: "給剪片的" })).toThrowError(/已經有叫/);
    expect(() => run("prepare_export", { save_as: "YouTube" })).toThrowError(/已經有叫/);
    undo();
    expect(useSettings.getState().s.export_presets).toEqual([]);
  });
});

describe("設定", () => {
  it("模型、語言：各自復原得回來；還沒下載的要講", async () => {
    expect((await change({})).text).toContain("small（要下載 487 MB）");
    const out = await change({ speech_model: "small", speech_language: "en" });
    expect(out.text).toContain("還沒下載");
    expect(out.made).toHaveLength(2);
    expect(useSettings.getState().s).toMatchObject({ asr_model: "small", asr_language: "en" });
    undo();
    undo();
    expect(useSettings.getState().s).toMatchObject({ asr_model: "large-v3", asr_language: "zh" });
    await expect(change({ speech_model: "small", speech_language: "法文" })).rejects.toThrowError(/speech_language 只有/);
    expect(useSettings.getState().s.asr_model).toBe("large-v3");
    await expect(change({ speech_language: "zh" })).rejects.toThrowError(/沒有變化/);
  });

  it("輸出資料夾：人選了才換，按取消不換", async () => {
    expect((await change({ output_folder: "pick" })).text).toContain("不要說已經換好了");
    await later();
    expect(useSettings.getState().s.output_dir).toBeNull();
    picked.dir = "/out";
    await change({ output_folder: "pick" });
    await later();
    expect(useSettings.getState().s.output_dir).toBe("/out");
    undo();
    expect(useSettings.getState().s.output_dir).toBeNull();
  });

  it("上架規則包：人選檔，換錯了退得回來", async () => {
    usePublish.getState().clearPack();
    picked.file = "/x/rules.json";
    const read = vi.spyOn(api, "timelineFileRead").mockResolvedValue([{ name: "rules.json", text: "不是規則包" }]);
    run("publish_info", { import_rules: true });
    await later();
    await later();
    expect(usePublish.getState().pack).toBeNull();
    expect(past()).toBe(0);
    read.mockResolvedValue([{ name: "rules.json", text: JSON.stringify({ format: "shownotes-pack", name: "露營台", rules: "標題要短" }) }]);
    run("publish_info", { import_rules: true });
    await later();
    await later();
    expect(usePublish.getState().pack?.name).toBe("露營台");
    undo();
    expect(usePublish.getState().pack).toBeNull();
  });
});

describe("背景工作", () => {
  it("只取消得了自己開始的", async () => {
    const stop = vi.fn();
    useJobs.setState({ jobs: [{ id: "his", kind: "render", mediaId: M, status: "running", step: "剪接", pct: 10, cancel: stop }] } as never);
    expect(() => run("background_jobs", { action: "cancel" })).toThrowError(/沒有你開始的/);
    expect(() => run("background_jobs", { action: "cancel", job: "his" })).toThrowError(/使用者自己開始的/);
    // AI 按了選單的語音辨識，問過之後才真的開始
    let go = () => {};
    const c = useCommands.getState().byId["ai.analyze"];
    const spy = vi.spyOn(c, "run").mockImplementation(() => new Promise<void>((r) => (go = () => (useJobs.getState().upsert({ id: "mine", kind: "analyze", mediaId: M, status: "running", step: "準備中", cancel: stop }), r()))));
    run("menu_command", { command: "ai.analyze" });
    go();
    await later();
    // 之後使用者自己又開始的，不算 AI 的
    useJobs.getState().upsert({ id: "his2", kind: "analyze", mediaId: M, status: "running" });
    expect(run("background_jobs").text).toMatch(/mine：語音辨識.*你開始的[^]*his2：語音辨識.*使用者開始的/);
    run("background_jobs", { action: "cancel" });
    expect(stop).toHaveBeenCalledTimes(1);
    expect(useJobs.getState().jobs.map((j) => j.status)).toEqual(["running", "canceled", "running"]);
    spy.mockRestore();
  });
});

describe("面板大小", () => {
  const shown = new Set<PanelId>(["media", "transcript", "chapters", "timeline", "tools", "ai"]);
  const [W, H] = [1720, 1000];
  const at = (l: ReturnType<typeof readLayout>, id: PanelId) => arrange(l, W, H, shown).rects[id]!;
  it("寬一點、窄一點、高一點、恢復原本；逐字稿變寬是旁邊的讓出來", () => {
    const l = readLayout(null);
    const ok = (x: ReturnType<typeof resized>) => {
      expect(typeof x).toBe("object");
      return x as typeof l;
    };
    expect(at(ok(resized(l, "ai", "wider", W, H, shown)), "ai").width).toBeGreaterThan(at(l, "ai").width);
    expect(at(ok(resized(l, "transcript", "wider", W, H, shown)), "transcript").width).toBeGreaterThan(at(l, "transcript").width);
    const tall = ok(resized(l, "timeline", "taller", W, H, shown));
    expect(at(tall, "timeline").height).toBeGreaterThan(at(l, "timeline").height);
    expect(at(ok(resized(tall, "timeline", "reset", W, H, shown)), "timeline")).toEqual(at(l, "timeline"));
    expect(at(ok(resized(l, "transcript", "taller", W, H, shown)), "transcript").height).toBeGreaterThan(at(l, "transcript").height);
    expect(resized(l, "ai", "taller", W, H, shown)).toBe("full");
    expect(resized(l, "ai", "reset", W, H, shown)).toBe("limit");
    expect(resized(l, "ai", "wider", 0, 0, shown)).toBe("none");
  });
  it("用說的：關著的先打開；到底了會講", () => {
    useDock.getState().reset();
    useDock.setState({ view: { w: W, h: H } });
    const was = useDock.getState().layout.w.media;
    expect(run("set_view", { panel: "media", size: "wider" }).text).toContain("寬一點");
    expect(useDock.getState().layout.w.media).toBeGreaterThan(was);
    for (let i = 0; i < 9; i++) {
      try {
        run("set_view", { panel: "media", size: "narrower" });
      } catch (e) {
        expect((e as Error).message).toContain("已經不能再窄一點");
      }
    }
    expect(useDock.getState().layout.w.media).toBe(180);
    expect(() => run("set_view", { size: "wider" })).toThrowError(/要給 panel/);
    useDock.getState().reset();
  });
});

describe("選單指令", () => {
  // 加新的選單指令時這裡會失敗：先決定 AI 能不能按（會送出去、刪掉、花錢、存檔、換專案的不行），再加到其中一邊
  const OPEN = `file.addStems file.versions file.export file.convert file.merge file.importTranscript file.importTimeline file.captions
    edit.cut edit.restore edit.keepOnly edit.blade edit.trimStart edit.trimEnd edit.xfade edit.copy edit.paste edit.duplicate edit.trackUp edit.trackDown edit.addVoiceTrack edit.addTrack edit.autoJoin edit.unlinkLanes edit.chapter edit.marker edit.importIntoSelection
    select.all select.forward select.backward select.clear select.zoom select.markIn select.markOut select.gotoIn select.gotoOut select.clearIn select.clearOut select.clearMarks select.segment select.prevEdit select.nextEdit select.prevMarker select.nextMarker select.find
    playback.toggle playback.playSelection playback.around playback.home playback.end
    view.snap view.skim view.overview view.loudness view.follow view.zoomIn view.zoomOut view.zoomFit view.railToggle view.resetLayout view.density.compact view.density.normal view.density.comfortable view.lang view.theme view.sound view.effects
    tool.glossary tool.glossaryCheck tool.settings ai.analyze ai.music.introOutro music.opening music.break help.shortcuts help.guide help.practice help.report help.fix help.about repair.sound`.split(/\s+/);
  it("每一個都決定過 AI 能不能按", () => {
    const rest = allCommands().map((c) => c.id).filter((id) => !NOT_FOR_AI.has(id) && !OPEN.includes(id) && !/^(effect|repair)\./.test(id));
    expect(rest).toEqual([]);
  });
});
