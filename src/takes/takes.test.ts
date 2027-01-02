// 最後更新：2027-01-02 15:05（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：接錄音時標題和小字的測試
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api, type MediaProbe } from "../api";

/** 假的檔案：長度、幾聲道、檔頭。 */
const files = vi.hoisted(() => new Map<string, { ms: number; ch: number; head?: string }>());
const calls = vi.hoisted(() => ({ settle: [] as boolean[], extract: [] as unknown[][], merge: [] as { inputs: { path: string }[]; join_ms: number; out_path: string }[] }));
const pick = vi.hoisted(() => vi.fn());
const publish = vi.hoisted(() => vi.fn(async () => "ok"));
vi.mock("../web/publish", () => ({ openPublishPage: publish, PUBLISH_TAB: "x", isPublishPage: () => false }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("../api", () => {
  const probe = async (path: string) => {
    const f = files.get(path);
    if (!f) throw new Error("讀不到");
    return { path, fingerprint: path.replace(/[^\w一-龥]/g, "").split("").reverse().join("").padEnd(16, "0"), duration_ms: f.ms, container: "wav", audio: { channels: f.ch, sample_rate: 44100, codec: "pcm_s16le" }, recorded: f.head ?? null } as unknown as MediaProbe;
  };
  return {
    errMessage: (e: unknown) => String(e),
    api: {
      mediaProbe: probe,
      pathsExist: async (list: string[]) => list.map((p) => files.has(p)),
      stemsScan: async (_: string, list: string[]) => ({ files: list.map((p) => ({ frames: files.get(p)!.ms * 44.1 })), sample_rate: 44100, channels: 4, peak_db: [-3, -3, -6, -6] }),
      stemsExtract: async (_: string, list: string[], picks: { channels: number[]; out: string }[]) => {
        calls.extract.push([list, picks.map((p) => p.out)]);
        for (const p of picks) files.set(p.out, { ms: list.reduce((s, x) => s + files.get(x)!.ms, 0), ch: p.channels.length });
        return true;
      },
      mergeFiles: async (m: (typeof calls.merge)[number]) => {
        calls.merge.push(m);
        files.set(m.out_path, { ms: m.inputs.reduce((s, x) => s + files.get(x.path)!.ms, 0) + m.join_ms, ch: 1 });
      },
      mediaAnalyzeLocal: async () => new ArrayBuffer(0),
      mediaCacheReadTranscript: async () => null,
      mediaCancel: async () => {},
      jobSettle: async (_: string, keep: boolean) => void calls.settle.push(keep),
      pcmRead: async () => new ArrayBuffer(0),
    },
  };
});
vi.mock("../analysis/peaks", async (real) => ({ ...(await real<object>()), parseAnalysis: () => ({ rmsU8: new Uint8Array(0), pps: 100, nBuckets: 0 }) }));
vi.mock("../ui", () => ({ toast: { error: vi.fn(), info: vi.fn(), success: vi.fn(), undo: vi.fn() }, uiConfirm: async () => true, uiPick: pick, pickOpenFiles: vi.fn(), pickOpenFile: vi.fn(), pickSaveFile: vi.fn() }));
vi.mock("../engine/player", () => ({ heardMs: () => 0, seek: vi.fn(), seekBy: vi.fn(), seekSrc: vi.fn(), setShuttle: vi.fn(), pause: vi.fn(), playRange: vi.fn(), togglePlayback: vi.fn() }));

import { applySections, basisOf, chapterSpans, transcriptKey, type Outline } from "../analysis/outline";
import type { Transcript } from "../analysis/types";
import { addNextTake, joinMedia, openPaths, openPublish } from "../commands/appActions";
import { useEdits } from "../store/edits";
import { useJobs } from "../store/jobs";
import { useOutline } from "../store/outline";
import { useProject } from "../store/project";
import { usePublish } from "../store/shownotes";
import { useTranscript } from "../store/transcript";
import { timelineOf } from "../tracks/current";
import { seek } from "../engine/player";
import { placeCue } from "../analysis/cueSpots";
import { cueOf, placeMusic } from "../tracks/cues";
import { newTimeline } from "../tracks/model";
import * as ops from "../tracks/ops";
import { pickOpenFiles } from "../ui";
import { nearFirst } from "./add";
import { byNames, bySession, nameStep, namesIn, readTake, seamFits, seamMiss, together } from "./clues";
import { putPart } from "./fill";
import { guess, LONG_MS, type Clues } from "./guess";
import { pendingOf } from "./join";
import { joinEdits, joinTranscripts, partOf, type Half } from "./shift";
import { statusOf, useTakes } from "./status";

const H = (part: string, day = "2027.01.01;20.00") => `${day};${part}:`;
const T = (part: string) => readTake(H(part));

describe("檔頭", () => {
  it("讀得出哪一場、第幾段；別的寫法不猜", () => {
    expect([T("A"), T("C")]).toEqual([{ session: "2027.01.01;20.00", part: 1 }, { session: "2027.01.01;20.00", part: 3 }]);
    expect([readTake("2027-01-01"), readTake(null), readTake("")]).toEqual([null, null, null]);
  });
  it("接在後面、前面，中間少了哪幾段，已經有了，不是同一場", () => {
    const [a, b, d] = [T("A"), T("B"), T("D")];
    expect(bySession({ head: a, tail: a }, { head: b, tail: b })).toEqual({ at: "after", missing: [] });
    expect(bySession({ head: b, tail: b }, { head: a, tail: a })).toEqual({ at: "before", missing: [] });
    expect(bySession({ head: a, tail: a }, { head: d, tail: d })).toEqual({ at: "after", missing: [2, 3] });
    expect(bySession({ head: a, tail: d }, { head: b, tail: b })).toEqual({ at: "same", missing: [] });
    const other = readTake(H("B", "2027.01.02;20.00"));
    expect([bySession({ head: a, tail: a }, { head: other, tail: other }), bySession({ head: a, tail: a }, { head: null, tail: null })]).toEqual(["other", null]);
  });
});

describe("檔名", () => {
  it("差一號是下一段；前面是 Tr、Mic 的是另一支麥克風", () => {
    expect([nameStep("POD00001", "POD00002"), nameStep("talk-Tr1", "talk-Tr2"), nameStep("a1b1", "a2b2"), nameStep("host", "guest")]).toEqual([{ by: 1, mic: false }, { by: 1, mic: true }, null, null]);
    expect([byNames(["POD1", "POD2"], ["POD3"]), byNames(["POD3"], ["POD2"]), byNames(["mic 1"], ["mic 2"]), byNames(["POD1"], ["POD5"])]).toEqual(["after", "before", "mic", null]);
  });
  it("接好的檔名拆得回每一段；日期、一般有減號的名字不拆", () => {
    expect(namesIn("POD00001-POD00003")).toEqual(["POD00001", "POD00002", "POD00003"]);
    expect([namesIn("12-13"), namesIn("2026-12-03"), namesIn("EP12-final")]).toEqual([["12-13"], ["2026-12-03"], ["EP12-final"]]);
  });
});

describe("聽聲音", () => {
  /** 好幾個頻率加一點雜訊，像連著錄的聲音。 */
  const wave = (n: number, seed = 1) => {
    let r = seed;
    const noise = () => ((r = (r * 16807) % 2147483647) / 2147483647 - 0.5) * 0.002;
    return Float32Array.from({ length: n }, (_, i) => 0.2 * Math.sin(i * 0.031 * seed) + 0.1 * Math.sin(i * 0.0712 + seed) + noise());
  };
  it("同一段切開的接得起來，別段的接不起來；沒聲音不猜", () => {
    const a = wave(9600);
    const b = wave(9600, 3);
    expect(seamFits(seamMiss(a.slice(0, 4800), a.slice(4800)))).toBe(true);
    expect(seamFits(seamMiss(a.slice(0, 4800), b.slice(4000, 8800)))).toBe(false);
    expect(seamMiss(new Float32Array(4800), new Float32Array(4800))).toBeNull();
  });
  it("同時起伏才是同一場；一樣長但各講各的不是", () => {
    let r = 7;
    const rnd = () => (r = (r * 16807) % 2147483647) / 2147483647;
    const talk = (n: number) => {
      const out = new Float32Array(n);
      for (let i = 0, on = 0, left = 0; i < n; i++) {
        if (left-- <= 0) [on, left] = [on ? 0 : 60 + rnd() * 100, 5 + rnd() * 40];
        out[i] = on + rnd() * 10;
      }
      return out;
    };
    const a = talk(3000);
    expect(together(a, a.map((v, i) => 0.4 * (a[i - 1] ?? 0) + v * 0.1 + rnd() * 12))).toBe(true);
    expect(together(a, talk(3000))).toBe(false);
    expect(together(a.slice(0, 200), a.slice(0, 200))).toBeNull();
  });
});

describe("猜", () => {
  const none: Clues = { session: null, times: null, seam: null, name: null, sameLength: false, together: null, aStems: false, bStems: false, aMs: LONG_MS * 2, bMs: LONG_MS * 2 };
  const g = (x: Partial<Clues>) => {
    const r = guess({ ...none, ...x });
    return [r.pick, r.sure, r.hint];
  };
  it("只有檔頭寫清楚、一段沒少才不用問", () => {
    expect(g({ session: { at: "before", missing: [] } })).toEqual(["before", true, true]);
    expect(g({ session: { at: "after", missing: [2] } })).toEqual(["after", false, true]);
    expect(g({ seam: "after", name: "after", times: "after" })).toEqual(["after", false, true]);
  });
  it("一樣長不是另一支麥克風的證據：要同時起伏", () => {
    expect(g({ sameLength: true, name: "after" })).toEqual(["after", false, true]);
    expect(g({ sameLength: true, together: true, seam: "after" })).toEqual(["mic", false, true]);
    expect(guess({ ...none, sameLength: true }).options).toContain("mic");
    expect(guess(none).options).not.toContain("mic");
  });
  it("短的音效、配樂看不出來就分開放，光靠接點不算", () => {
    expect(g({ bMs: 20_000 })).toEqual(["apart", false, false]);
    expect(g({ bMs: 20_000, seam: "after", times: "after" })).toEqual(["apart", false, false]);
  });
});

const script = (n: number, durationMs: number): Transcript => ({
  words: Array.from({ length: n }, (_, i) => ({ id: i, segId: i, text: `字${i}`, startMs: i * 1000 + 100, endMs: i * 1000 + 900 })),
  segments: Array.from({ length: n }, (_, i) => ({ id: i, startMs: i * 1000 + 100, endMs: i * 1000 + 900, wordIds: [i] })),
  sentences: Array.from({ length: n }, (_, i) => ({ id: i, text: `字${i}`, startMs: i * 1000 + 100, endMs: i * 1000 + 900, wordIds: [i] })),
  vad: [],
  durationMs,
  language: "zh",
  model: "x",
}) as unknown as Transcript;

it("逐字稿接起來、再拿其中一段出來：跟原本一樣", () => {
  const [a, b] = [script(3, 10_000), script(4, 20_000)];
  const both = joinTranscripts([{ t: a, at: 0 }, { t: b, at: 10_000 }], 30_000)!;
  expect(both.words.map((w) => [w.id, w.startMs])).toEqual([[0, 100], [1, 1100], [2, 2100], [3, 10_100], [4, 11_100], [5, 12_100], [6, 13_100]]);
  expect(partOf(both, { startMs: 10_000, endMs: 30_000 })).toEqual(b);
  expect(partOf(both, { startMs: 5000, endMs: 10_000 })).toBeNull();
});

// ---- 從開檔走一遍 ----

const project = () => useProject.getState();
const main = () => project().media.find((m) => m.id === project().activeMediaId)!;
const status = () => {
  const { kind, parts, missing } = statusOf(project().activeMediaId ? main().path : null, useTakes.getState());
  return [kind, parts, ...missing];
};
const clips = () => timelineOf(main().id).tracks[0].clips.map((c) => [c.inMs, c.outMs, c.startMs]);

beforeEach(() => {
  files.clear();
  calls.extract = [];
  calls.merge = [];
  calls.settle = [];
  pick.mockReset();
  useTakes.setState({ busy: false, gap: null });
  useEdits.setState({ timelines: {}, stems: {}, effects: {}, markers: {}, sections: {}, past: [], future: [] });
  project().newProject();
  for (const [i, p] of ["A", "B", "C"].entries()) {
    files.set(`/r/POD0000${i + 1}.WAV`, { ms: 60_000, ch: 4, head: H(p) });
    files.set(`/r/REC00${i + 1}.wav`, { ms: 60_000 + i * 1000, ch: 1, head: H(p) });
    files.set(`/r/Talk-0${i + 1}.wav`, { ms: 60_000, ch: 1 });
  }
  files.set("/r/bgm.mp3", { ms: 30_000, ch: 2 });
});

it("接上的那一段有開頭配樂：音樂還是跟著它的第一句，不會跑到整集最前面", () => {
  const half = (id: string, at: number): Half => ({ timeline: newTimeline(id, 60_000), effects: [], markers: [], sections: [], id, at, endMs: at + 60_000 });
  const [a, b] = [half("a", 0), half("b", 60_000)];
  b.timeline = placeMusic(b.timeline!, "opening", 0, { mediaId: "song", inMs: 0, outMs: 10_000, gainDb: 0, name: "開頭" }, { out: null, in: null }, "配樂");
  expect(b.timeline.tracks[0].clips[0].id).toBe(newTimeline("a", 1).tracks[0].clips[0].id);
  const tl = ops.tidy(joinEdits("a", a, b, a).timeline!);
  expect(tl.tracks[0].clips.map((c) => c.startMs)).toEqual([0, 69_800]);
  expect(cueOf(tl, "opening")!.clip.startMs).toBe(60_000);
});

it("接上的那一段自己也是接起來的：片段編號不會重複", () => {
  const half = (id: string, at: number, clips: [string, number, number, number?][]): Half => {
    const tl = newTimeline(id, 60_000);
    tl.tracks[0].clips = clips.map(([c, a, b, gainDb]) => ({ id: c, mediaId: id, inMs: a, outMs: b, startMs: a, ...(gainDb ? { gainDb } : {}) }));
    return { timeline: tl, effects: [], markers: [], sections: [], id, at, endMs: at + 60_000 };
  };
  const a = half("a", 0, [["c0", 0, 60_000, 3]]);
  const b = half("b", 60_000, [["c0", 0, 30_000], ["c0~1", 30_000, 60_000, -4]]);
  const ids = joinEdits("a", a, b, a).timeline!.tracks[0].clips.map((c) => c.id);
  expect([ids.length, new Set(ids).size, ids[0]]).toEqual([3, 3, "c0"]);
});

describe("一個一個加", () => {
  it("多聲道、一樣長：不問，跟一次加三個一樣（從原始檔拆成三段接好的混音和麥克風）", async () => {
    for (const n of [1, 2, 3]) await openPaths([`/r/POD0000${n}.WAV`]);
    expect(pick).not.toHaveBeenCalled();
    expect([main().path, status()]).toEqual(["/r/POD00001-POD00003 分軌/POD00001-POD00003 混音.wav", ["joined", 3]]);
    expect(calls.extract[2]).toEqual([["/r/POD00001.WAV", "/r/POD00002.WAV", "/r/POD00003.WAV"], ["/r/POD00001-POD00003 分軌/POD00001-POD00003 混音.wav", "/r/POD00001-POD00003 分軌/POD00001-POD00003 聲道 3.wav", "/r/POD00001-POD00003 分軌/POD00001-POD00003 聲道 4.wav"]]);
    const mics = useEdits.getState().stems[main().id].list.map((x) => project().media.find((m) => m.id === x.mediaId)!.path);
    expect(mics).toEqual(["/r/POD00001-POD00003 分軌/POD00001-POD00003 聲道 3.wav", "/r/POD00001-POD00003 分軌/POD00001-POD00003 聲道 4.wav"]);
    // 清單裡只多了分軌，沒有多出另一份錄音
    expect(project().media).toHaveLength(3);
  });

  it("前一段還沒好就拖下一段：排隊，一段都不會不見", async () => {
    await Promise.all([1, 2, 3].map((n) => openPaths([`/r/POD0000${n}.WAV`])));
    expect([main().path, status(), project().media.length]).toEqual(["/r/POD00001-POD00003 分軌/POD00001-POD00003 混音.wav", ["joined", 3], 3]);
  });

  it("加反了（先 2 後 1）：接在前面，剪好的地方和逐字稿往後移；復原、重做都對", async () => {
    await openPaths(["/r/REC002.wav"]);
    const id = main().id;
    useTranscript.getState().setTranscript(id, script(5, 61_000));
    useEdits.getState().commit(id, "剪掉", { timeline: ops.cutSource(timelineOf(id), id, [{ startMs: 10_000, endMs: 20_000 }], () => true) }, false);
    const before = clips();
    await openPaths(["/r/REC001.wav"]);
    expect([pick.mock.calls.length, main().id, main().path, status()]).toEqual([0, id, "/r/REC001-REC002.wav", ["joined", 2]]);
    expect(clips().slice(-1)[0]).toEqual([80_000, 121_000, 70_000]);
    expect(clips().reduce((s, c) => s + c[1] - c[0], 0)).toBe(111_000);
    expect(useTranscript.getState().byMedia[id].words[0].startMs).toBe(60_100);
    expect(pendingOf(id)).toEqual([{ startMs: 0, endMs: 60_000 }]);
    useEdits.getState().undo();
    expect([main().path, clips(), useTranscript.getState().byMedia[id].words[0].startMs, pendingOf(id), status()]).toEqual(["/r/REC002.wav", before, 100, [], ["single", 1]]);
    useEdits.getState().redo();
    expect([main().path, useTranscript.getState().byMedia[id].words[0].startMs]).toEqual(["/r/REC001-REC002.wav", 60_100]);
  });

  it("主要錄音沒剪過、接在前面的自己剪過：播放線只往後移前面那一段的長度", async () => {
    await openPaths(["/r/REC002.wav"]);
    const id = await project().openMedia("/r/REC001.wav", { activate: false });
    useEdits.setState((s) => ({ timelines: { ...s.timelines, [id]: ops.cutSource(newTimeline(id, 60_000), id, [{ startMs: 20_000, endMs: 60_000 }], () => true) }, effects: { ...s.effects, [id]: [] } }));
    vi.mocked(seek).mockClear();
    await joinMedia(id, "before");
    expect(clips()).toEqual([[0, 20_000, 0], [60_000, 121_000, 20_000]]);
    expect(seek).toHaveBeenLastCalledWith(20_000);
  });

  it.each([true, false])("已經放了中場配樂，前面再接一段：配樂跟著原本的接點往後移（自動接合 %s）", async (autoJoin) => {
    await openPaths(["/r/REC002.wav"]);
    const id = main().id;
    const music = { mediaId: "song", inMs: 0, outMs: 5000, gainDb: 0, name: "中場" };
    useEdits.getState().commit(id, "配樂", { timeline: placeCue({ ...timelineOf(id), autoJoin }, "break", { atMs: 30_000, endMs: 30_000, title: "", score: 0 }, music, "配樂") }, false);
    const at = () => cueOf(timelineOf(id), "break")!.clip.startMs;
    const was = at();
    expect(was).toBe(28_750);
    await openPaths(["/r/REC001.wav"]);
    expect(at()).toBe(was + 60_000);
    useEdits.getState().undo();
    expect(at()).toBe(was);
    useEdits.getState().redo();
    expect(at()).toBe(was + 60_000);
  });

  it("重新開專案後，沒切過去看過的那一份接上來：麥克風和它的靜音都還在", async () => {
    await openPaths(["/r/REC001.wav"]);
    const id = await project().openMedia("/r/REC002.wav", { activate: false });
    const mic = await project().openMedia("/r/Talk-03.wav", { activate: false });
    project().setAnalysis(id, { stems: { list: [{ id: "k", mediaId: mic, name: "來賓", patches: [{ startMs: 1000, endMs: 2000, gainDb: null }] }] } });
    await joinMedia(id, "after");
    const [k] = useEdits.getState().stems[main().id].list;
    expect([k.name, k.patches?.some((p) => p.startMs === 61_000 && p.endMs === 62_000)]).toEqual(["來賓", true]);
    expect(calls.merge.some((m) => m.inputs[1].path === "/r/Talk-03.wav") || calls.extract.some(([l]) => (l as string[]).includes("/r/Talk-03.wav"))).toBe(true);
  });

  it("接上的那一段補辨識：插在前面，原本的字不動，不再說少了逐字稿", async () => {
    await openPaths(["/r/REC002.wav"]);
    const id = main().id;
    useTranscript.getState().setTranscript(id, script(2, 61_000));
    await openPaths(["/r/REC001.wav"]);
    putPart(id, pendingOf(id)[0], script(3, 60_000));
    expect(useTranscript.getState().byMedia[id].words.map((w) => w.startMs)).toEqual([100, 1100, 2100, 60_100, 61_100]);
    expect(pendingOf(id)).toEqual([]);
  });

  it("主要錄音是一般的檔，一次接兩個多聲道檔：兩個都接上，每支麥克風也在", async () => {
    await openPaths(["/r/Talk-01.wav"]);
    const was = project().media[0].probe!.duration_ms;
    pick.mockResolvedValueOnce("after");
    vi.mocked(pickOpenFiles).mockResolvedValueOnce(["/r/POD00001.WAV", "/r/POD00002.WAV"]);
    await addNextTake();
    const two = files.get("/r/POD00001.WAV")!.ms + files.get("/r/POD00002.WAV")!.ms;
    expect(main().probe!.duration_ms).toBe(was + two);
    expect(useEdits.getState().stems[main().id].list.map((x) => x.channel)).toEqual([3, 4]);
    // 清單裡只有主要錄音和兩支麥克風
    expect(project().media).toHaveLength(3);
    useEdits.getState().undo();
    expect([main().path, main().probe!.duration_ms]).toEqual(["/r/Talk-01.wav", was]);
  });

  it("少了一段：問，寫出少第幾段；按取消什麼都不變，補上就接好", async () => {
    await openPaths(["/r/REC001.wav"]);
    pick.mockResolvedValueOnce(null);
    await openPaths(["/r/REC003.wav"]);
    expect([pick.mock.calls[0][2].message.includes("2"), main().path, status(), project().media.length]).toEqual([true, "/r/REC001.wav", ["missing", 1, 2], 1]);
    await openPaths(["/r/REC002.wav"]);
    await openPaths(["/r/REC003.wav"]);
    expect([pick.mock.calls.length, status()]).toEqual([1, ["joined", 3]]);
  });

  it("沒有檔頭、檔名連號：問，預設接在後面；選先放清單就放清單", async () => {
    await openPaths(["/r/Talk-01.wav"]);
    pick.mockResolvedValueOnce("apart");
    await openPaths(["/r/Talk-02.wav"]);
    expect([pick.mock.calls[0][2].best, main().path, project().media.length]).toEqual(["after", "/r/Talk-01.wav", 2]);
  });

  it("配樂：不問，進清單", async () => {
    await openPaths(["/r/REC001.wav"]);
    await openPaths(["/r/bgm.mp3"]);
    expect([pick.mock.calls.length, main().path, project().media.length]).toEqual([0, "/r/REC001.wav", 2]);
  });
});

it("按「接下一段錄音」選了看不出來的檔：問，反白的是接在後面", async () => {
  await openPaths(["/r/REC001.wav"]);
  vi.mocked(pickOpenFiles).mockResolvedValueOnce(["/r/bgm.mp3"]);
  pick.mockResolvedValueOnce("after");
  await addNextTake();
  expect([pick.mock.calls[0][2].best, pick.mock.calls[0][2].message, main().path]).toEqual(["after", undefined, "/r/REC001-bgm.wav"]);
});

describe("接上的那一段還沒辨識就按上架", () => {
  const two = async () => {
    await openPaths(["/r/REC001.wav"]);
    useTranscript.getState().setTranscript(main().id, script(3, 60_000));
    await openPaths(["/r/REC002.wav"]);
    publish.mockClear();
    pick.mockReset();
  };
  it("按取消：不上架，下次再講", async () => {
    await two();
    pick.mockResolvedValue(null);
    await openPublish();
    await openPublish();
    expect([pick.mock.calls.length, publish.mock.calls.length]).toEqual([2, 0]);
  });
  it("先講最後少多長；照樣上架就去，同一段不再問", async () => {
    await two();
    pick.mockResolvedValueOnce("go");
    await openPublish();
    await openPublish();
    expect([pick.mock.calls.length, pick.mock.calls[0][0], publish.mock.calls.length]).toEqual([1, "最後 1:01 還沒有逐字稿", 2]);
  });
  it("都辨識好了：不問", async () => {
    await two();
    putPart(main().id, pendingOf(main().id)[0], script(3, 61_000));
    await openPublish();
    expect([pick.mock.calls.length, publish.mock.calls.length]).toEqual([0, 1]);
  });
});

it("算波形的時候，標題還是說在接錄音，波形寫在小字", async () => {
  await openPaths(["/r/REC001.wav"]);
  const seen: unknown[] = [];
  const spy = vi.spyOn(api, "mediaAnalyzeLocal").mockImplementation(async () => {
    const j = useJobs.getState().jobs.find((x) => x.kind === "merge");
    seen.push([j?.step, j?.detail]);
    return new ArrayBuffer(0);
  });
  await openPaths(["/r/REC002.wav"]);
  spy.mockRestore();
  expect(seen[0]).toEqual(["正在接上下一段錄音", "正在畫出聲音的波形"]);
});

it("接到一半按取消：時間軸不變，這次寫的檔收掉；再接一次接得上", async () => {
  await openPaths(["/r/REC001.wav"]);
  const before = clips();
  // 第一份波形算到一半的時候按取消
  const spy = vi.spyOn(api, "mediaAnalyzeLocal").mockImplementationOnce(async () => {
    useJobs.getState().jobs.find((j) => j.kind === "merge")!.cancel!();
    throw new Error("ERR_CANCELED");
  });
  await openPaths(["/r/REC002.wav"]);
  spy.mockRestore();
  expect([calls.settle, main().path, clips(), status(), useJobs.getState().jobs.filter((j) => j.kind === "merge")]).toEqual([[false], "/r/REC001.wav", before, ["single", 1], []]);
  await openPaths(["/r/REC002.wav"]);
  expect([calls.settle, status()]).toEqual([[false, true], ["joined", 2]]);
});

describe("已經分好章節再接一段", () => {
  /** 前 10 句一個章節、後 10 句一個；塗兩種顏色。 */
  const setup = async (path: string) => {
    await openPaths([path]);
    const id = main().id;
    const tr = script(20, 60_000);
    const sections = [
      { id: "s1", startMs: 0, endMs: 10_000, color: 3, title: "" },
      { id: "s2", startMs: 10_000, endMs: 20_000, color: 5, title: "自己取的" },
    ];
    const part = (from: number, to: number, title: string) => ({ id: `p${from}`, title, summary: `${title}在講什麼`, from, to, points: [{ id: `s${from}`, title: `${title}一`, chat: false, from, to: from + 4 }, { id: `s${from + 5}`, title: `${title}二`, chat: true, from: from + 5, to }] });
    const o = { parts: [part(0, 9, "早餐"), part(10, 19, "午餐")], transcript: transcriptKey(tr), madeAt: "2027-01-01T00:00:00Z" } as Outline;
    useTranscript.getState().setTranscript(id, tr);
    useEdits.getState().commit(id, "塗顏色", { sections }, false);
    useOutline.getState().set(id, { ...o, basis: basisOf(sections, tr) });
    useOutline.getState().setFree(id, o);
    return id;
  };
  /** 畫面上列的章節：名字、從哪到哪、裡面的小段。 */
  const shown = (id: string) => {
    const t = useTranscript.getState().byMedia[id];
    const parts = applySections(useOutline.getState().byMedia[id] ?? null, useEdits.getState().sections[id] ?? [], t);
    return chapterSpans(parts, t).map((x, i) => [x.title, x.startMs, x.endMs, parts[i].summary, ...parts[i].points.map((p) => p.title)]);
  };
  const free = (id: string) => useOutline.getState().free[id]?.parts.map((p) => [p.title, p.from, p.to]);
  const colors = (id: string) => (useEdits.getState().sections[id] ?? []).map((x) => [`顏色 ${x.color}`, x.startMs, x.endMs, x.title]);
  const later = (rows: unknown[][], by: number) => rows.map((r) => r.map((v) => (typeof v === "number" ? v + by : v)));

  it("接在後面：原本的章節一個字、一毫秒都不變", async () => {
    const id = await setup("/r/REC001.wav");
    const was = [shown(id), colors(id), free(id)];
    expect(was[0]).toHaveLength(2);
    await openPaths(["/r/REC002.wav"]);
    expect([shown(id), colors(id), free(id)]).toEqual(was);
    putPart(id, pendingOf(id)[0], script(5, 61_000));
    expect([shown(id).slice(0, 2), colors(id), free(id)!.slice(0, 2)]).toEqual(was);
  });

  it("接在前面：名字、顏色、小段都在，位置整個往後；補辨識之後、復原之後也對", async () => {
    const id = await setup("/r/REC002.wav");
    const was = [shown(id), colors(id), free(id)!];
    usePublish.getState().setChapterTitle(id, "p10", "我改的名字");
    const named = () => usePublish.getState().byMedia[id].chapterTitles;
    await openPaths(["/r/REC001.wav"]);
    expect([shown(id), colors(id)]).toEqual([later(was[0]!, 60_000), later(was[1]!, 60_000)]);
    putPart(id, pendingOf(id)[0], script(5, 60_000));
    expect(shown(id).filter((x) => was[0]!.some((y) => y[0] === x[0]))).toEqual(later(was[0]!, 60_000));
    expect(named()).toEqual({ p15: "我改的名字" });
    // 沒看顏色分的那一份：前面多了一塊，原本的編號往後 5 句
    expect(free(id)!.slice(1)).toEqual(later(was[2]!, 5));
    useEdits.getState().undo();
    expect([shown(id), colors(id), free(id)]).toEqual(was);
    expect(named()).toEqual({ p10: "我改的名字" });
    useEdits.getState().redo();
    expect(shown(id).filter((x) => was[0]!.some((y) => y[0] === x[0]))).toEqual(later(was[0]!, 60_000));
  });
});

describe("一次加好幾個", () => {
  it("檔頭寫著同一場：不問，照段數接（跟選的順序無關），一起選的配樂進清單", async () => {
    await openPaths(["/r/REC003.wav", "/r/bgm.mp3", "/r/REC001.wav", "/r/REC002.wav"]);
    expect([pick.mock.calls.length, calls.merge[0].inputs.map((x) => x.path), status()]).toEqual([0, ["/r/REC001.wav", "/r/REC002.wav", "/r/REC003.wav"], ["joined", 3]]);
    expect(project().media.map((m) => m.name)).toEqual(["REC001-REC003.wav", "bgm.mp3"]);
  });
  it("只有檔名像：問；選分開放就一個一個開，不再問", async () => {
    pick.mockResolvedValueOnce("apart");
    await openPaths(["/r/Talk-02.wav", "/r/Talk-01.wav"]);
    expect([pick.mock.calls.length, calls.merge.length, project().media.length, status()]).toEqual([1, 0, 2, ["single", 1]]);
  });
  it("按取消：什麼都不開", async () => {
    pick.mockResolvedValueOnce(null);
    await openPaths(["/r/Talk-02.wav", "/r/Talk-01.wav"]);
    expect([project().media.length, status()]).toEqual([0, ["none", 0]]);
  });
  it("主要錄音是第 3 段，一次補 1、2：先接 2 再接 1，不會說少了一段", async () => {
    await openPaths(["/r/REC003.wav"]);
    expect(await nearFirst(main().id, ["/r/REC001.wav", "/r/REC002.wav"])).toEqual(["/r/REC002.wav", "/r/REC001.wav"]);
    await openPaths(["/r/REC001.wav", "/r/REC002.wav"]);
    expect([pick.mock.calls.length, status()]).toEqual([0, ["joined", 3]]);
  });
});
