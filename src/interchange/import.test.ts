// 最後更新：2027-01-02 20:47（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：加測：別的軌調過的片段音量帶不過來要講
import { beforeEach, describe, expect, it, vi } from "vitest";

const disk = vi.hoisted(() => new Map<string, { ms: number; ch: number }>());
const said = vi.hoisted(() => ({ ok: vi.fn(), bad: vi.fn() }));
const merged = vi.hoisted(() => [] as string[][]);
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("../api", () => ({
  errMessage: (e: unknown) => String(e),
  errKind: () => "io",
  api: {
    pathsExist: async (list: string[]) => list.map((p) => disk.has(p)),
    mediaProbe: async (path: string) => {
      const x = disk.get(path);
      if (!x) throw new Error("讀不到");
      return { path, fingerprint: [...path].map((c) => c.codePointAt(0)!.toString(16)).reverse().join("").padEnd(16, "0"), duration_ms: x.ms, audio: { channels: x.ch, sample_rate: 48000, codec: "pcm" } };
    },
    stemsScan: async (_: string, list: string[]) => ({ files: list.map((p) => ({ frames: disk.get(p)!.ms * 48 })), sample_rate: 48000, channels: 4, peak_db: [-3, -3, -6, -6] }),
    stemsExtract: async (_: string, list: string[], picks: { channels: number[]; out: string }[]) => {
      merged.push(list);
      for (const p of picks) disk.set(p.out, { ms: list.reduce((n, x) => n + disk.get(x)!.ms, 0), ch: p.channels.length });
      return true;
    },
    mergeFiles: async (m: { inputs: { path: string }[]; out_path: string }) => {
      merged.push(m.inputs.map((x) => x.path));
      disk.set(m.out_path, { ms: m.inputs.reduce((n, x) => n + disk.get(x.path)!.ms, 0), ch: 1 });
    },
    mediaAnalyzeLocal: async () => new ArrayBuffer(0),
    mediaCacheReadTranscript: async () => null,
    mediaCancel: async () => {},
    jobSettle: async () => {},
    pcmRead: async () => new ArrayBuffer(0),
    settingsSet: async () => {},
  },
}));
vi.mock("../analysis/peaks", async (real) => ({ ...(await real<object>()), parseAnalysis: () => ({ rmsU8: new Uint8Array(0), pps: 100, nBuckets: 0 }) }));
vi.mock("../ui", () => ({ toast: { error: said.bad, info: vi.fn(), success: said.ok, undo: vi.fn() }, uiConfirm: async () => true, uiPick: vi.fn(), pickOpenFiles: vi.fn(), pickOpenFile: vi.fn(), pickSaveFile: vi.fn(), useUi: { getState: () => ({ pushToast: vi.fn() }) } }));
vi.mock("../engine/player", () => ({ heardMs: () => 0, seek: vi.fn(), seekBy: vi.fn(), seekSrc: vi.fn(), setShuttle: vi.fn(), pause: vi.fn(), playRange: vi.fn(), togglePlayback: vi.fn(), isPlaying: () => false }));

import { useEdits } from "../store/edits";
import { useProject } from "../store/project";
import { timelineOf } from "../tracks/current";
import { lookFor, forget } from "./find";
import { drt, xmeml } from "./fixtures";
import { readForeign, type Foreign } from "./foreign";
import { bring, current, needed, plan, report } from "./import";

const read = (text: string) => readForeign([{ name: "t.xml", text }], "t");
const DIR = "/rec/第一集";
/** 24 格：240 格 = 10 秒。 */
const two = () =>
  read(
    xmeml({
      files: { "REC001.WAV": 1440, "REC002.WAV": 720 },
      tracks: [
        [
          { file: "REC001.WAV", start: 0, end: 240, in: 240, out: 480 },
          { file: "REC002.WAV", start: 240, end: 480, in: 0, out: 240 },
        ],
      ],
    }),
  );
const clips = () => timelineOf(useProject.getState().activeMediaId!).tracks[0].clips.map((c) => [c.inMs, c.outMs, c.startMs]);
const found = (f: Foreign, dirs: string[] = []) => lookFor(needed(f), dirs, f.frameMs);

beforeEach(() => {
  disk.clear();
  forget();
  merged.length = 0;
  said.ok.mockClear();
  said.bad.mockClear();
  useProject.getState().newProject();
  useEdits.setState({ timelines: {}, stems: {}, past: [], future: [] });
});

describe("什麼都沒開，從時間軸檔開始", () => {
  it("幾個錄音照檔名接起來、當主要錄音開，剪接套上去，一步就能復原", async () => {
    disk.set(`${DIR}/REC001.WAV`, { ms: 60_000, ch: 2 });
    disk.set(`${DIR}/REC002.WAV`, { ms: 30_000, ch: 2 });
    const f = two();
    const p = plan(f, await found(f), current())!;
    expect([p.how, p.totalMs, p.missing, p.files.map((x) => x.path)]).toEqual(["open", 90_000, [], [`${DIR}/REC001.WAV`, `${DIR}/REC002.WAV`]]);
    expect(await bring(p, null)).toBe(true);
    expect(merged).toEqual([[`${DIR}/REC001.WAV`, `${DIR}/REC002.WAV`]]);
    expect(clips()).toEqual([[10_000, 20_000, 0], [60_000, 70_000, 10_000]]);
    useEdits.getState().undo();
    expect(clips()).toEqual([[0, 90_000, 0]]);
  });

  it("錄音機的多聲道檔：每支麥克風照樣拆開", async () => {
    disk.set(`${DIR}/REC001.WAV`, { ms: 60_000, ch: 4 });
    disk.set(`${DIR}/REC002.WAV`, { ms: 30_000, ch: 4 });
    const f = two();
    expect(await bring(plan(f, await found(f), null)!, null)).toBe(true);
    const id = useProject.getState().activeMediaId!;
    expect(useEdits.getState().stems[id].list.map((x) => x.channel)).toEqual([3, 4]);
    expect(clips()).toEqual([[10_000, 20_000, 0], [60_000, 70_000, 10_000]]);
  });

  it("缺一個：只匯入找到的，講清楚少了哪幾段", async () => {
    disk.set(`${DIR}/REC002.WAV`, { ms: 30_000, ch: 2 });
    const f = two();
    const p = plan(f, await found(f), null)!;
    expect([p.missing, p.lost, p.placed.skipped]).toEqual([["REC001.WAV"], 1, 0]);
    expect(report(p).no).toEqual(["1 段，因為找不到「REC001.WAV」", "效果、EQ、壓縮器、音量曲線"]);
    expect(await bring(p, null)).toBe(true);
    expect(clips()).toEqual([[0, 10_000, 0]]);
    expect(plan(f, {}, null)).toBeNull();
  });

  it("每個人各錄一個檔、一起剪的：另一支也帶過來，聽得到、跟著剪", async () => {
    const line = (file: string) => [{ file, start: 0, end: 240, in: 240, out: 480 }, { file, start: 240, end: 480, in: 720, out: 960 }];
    const f = read(xmeml({ files: { "A.wav": 1440, "B.wav": 1440 }, tracks: [line("A.wav"), line("B.wav")] }));
    disk.set(`${DIR}/A.wav`, { ms: 60_000, ch: 1 });
    disk.set(`${DIR}/B.wav`, { ms: 60_000, ch: 1 });
    expect(needed(f).map((s) => s.name)).toEqual(["A.wav", "B.wav"]);
    const p = plan(f, await found(f), null)!;
    expect([p.mics.length, p.placed.others, report(p).yes[1]]).toEqual([1, 0, "2 支麥克風，跟著一起剪"]);
    expect(await bring(p, null)).toBe(true);
    const list = useEdits.getState().stems[useProject.getState().activeMediaId!].list;
    expect(list.map((x) => [x.muted, useProject.getState().media.find((m) => m.id === x.mediaId)?.name])).toEqual([[undefined, "B.wav"]]);
    expect(clips()).toEqual([[10_000, 20_000, 0], [30_000, 40_000, 10_000]]);
    // 找不到、或長度不一樣：算成沒匯入的軌，不默默少一個人
    disk.set(`${DIR}/B.wav`, { ms: 59_000, ch: 1 });
    forget();
    expect(plan(f, await found(f), null)!.placed.others).toBe(1);
  });

  it("同一個錄音登記了兩次：只接一次", () => {
    const f = two();
    const same = { path: "/x.wav", ms: 60_000, channels: 2 };
    const p = plan(f, Object.fromEntries(f.sources.map((s) => [s.id, same])), null)!;
    expect([p.files.length, p.totalMs, p.placed.clips.map((c) => [c.inMs, c.outMs])]).toEqual([1, 60_000, [[10_000, 20_000], [0, 10_000]]]);
  });
});

describe("已經開著錄音", () => {
  const one = (file = "REC001.WAV") => read(xmeml({ files: { [file]: 1440 }, tracks: [[{ file, start: 0, end: 240, in: 240, out: 480 }]] }));
  const open = async (path: string, ms: number) => {
    disk.set(path, { ms, ch: 2 });
    await useProject.getState().openMedia(path, { activate: true });
  };

  it("就是時間軸用的那一份：換掉主軌的剪接，不用找檔", async () => {
    await open("/now/REC001.WAV", 60_000);
    const id = useProject.getState().activeMediaId;
    const p = plan(one(), {}, current())!;
    expect(p.how).toBe("here");
    expect(await bring(p, current())).toBe(true);
    expect([useProject.getState().activeMediaId, clips()]).toEqual([id, [[10_000, 20_000, 0]]]);
  });

  it("同名但長度不一樣：不默默接上，另外開一份", async () => {
    await open("/now/REC001.WAV", 45_000);
    expect(plan(one(), {}, current())).toBeNull();
    disk.set(`${DIR}/REC001.WAV`, { ms: 60_000, ch: 2 });
    const f = one();
    const p = plan(f, await found(f), current())!;
    expect(p.how).toBe("open");
    expect(await bring(p, current())).toBe(true);
    expect(useProject.getState().media.map((m) => m.path)).toEqual([`${DIR}/REC001.WAV`]);
  });
});

it("DRT：音量讀不到，要寫在帶不過來的那邊", async () => {
  const f = readForeign(drt({ tracks: [[{ file: "a.wav", start: 0, dur: 240, in: 240, sec: 60 }, { file: "a.wav", start: 260, dur: 240, in: 720, sec: 60 }]] }), "t");
  const p = plan(f, { [f.sources[0].id]: { path: "/a.wav", ms: 60_000, channels: 1 } }, null)!;
  expect(report(p)).toEqual({ yes: ["2 段，剪完 0:20（剪掉 0:40）"], no: ["中間的 1 個空白，前後會接起來", "效果、EQ、壓縮器、音量曲線、片段音量"] });
});

it("XML：主軌的片段音量帶得過來；別的軌調過的帶不過來，要講", () => {
  const seg = (level?: number) => [{ file: "a.wav", start: 0, end: 240, in: 240, out: 480, ...(level ? { level } : {}) }];
  const of = (...tracks: ReturnType<typeof seg>[]) => {
    const f = readForeign([{ name: "t.xml", text: xmeml({ files: { "a.wav": 1440 }, tracks }) }], "t");
    return report(plan(f, { [f.sources[0].id]: { path: "/a.wav", ms: 60_000, channels: 1 } }, null)!);
  };
  expect(of(seg(0.5), seg())).toEqual({ yes: ["1 段，剪完 0:10（剪掉 0:50）", "片段的音量"], no: ["效果、EQ、壓縮器、音量曲線"] });
  expect(of(seg(), seg(0.58), seg(0.58)).no).toEqual(["另外 2 條軌的片段音量", "效果、EQ、壓縮器、音量曲線"]);
});
