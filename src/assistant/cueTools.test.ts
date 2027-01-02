// 最後更新：2027-01-02 14:28（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：按一下放在播放線那裡、再按是搬過去、停在最前面才自動找；音量照人聲和成品的聲道算
import { beforeEach, describe, expect, it, vi } from "vitest";

const built = vi.hoisted(() => ({ ok: true, yes: true, asked: 0, measuring: null as null | (() => void), jobs: [] as number[] }));
vi.mock("../api", () => ({
  errMessage: String,
  api: {
    showMusic: async (kind: string) => (built.ok ? `/music/${kind}.mp3` : Promise.reject(new Error("沒有這個指令"))),
    mediaProbe: async (path: string) => ({ path, fingerprint: `${path.slice(7, 12)}00000000000`, duration_ms: 14_000, audio: { channels: 2 } }),
    soundMeasure: async (job: { channels: number }) => (built.jobs.push(job.channels), built.measuring?.(), { lufs: built.measuring ? NaN : -15, gain_db: 0, true_peak: 0, limited_db: 0 }),
    pathsExist: async (x: string[]) => x.map(() => true),
  },
}));
vi.mock("../pipeline/waveform", () => ({ ensureLocalAnalysis: async () => ({}) }));
vi.mock("../ui", () => ({ toast: { error: vi.fn(), info: vi.fn(), success: vi.fn(), undo: vi.fn() }, uiConfirm: async () => (built.asked++, built.yes), pickOpenFiles: async () => [], pickOpenFile: async () => null, pickSaveFile: vi.fn(), useUi: { getState: () => ({ pushToast: vi.fn() }) } }));
vi.mock("../engine/player", () => ({ heardMs: () => 0, seek: vi.fn(), seekSrc: vi.fn(), pause: vi.fn(), playRange: vi.fn() }));

import { useEdits } from "../store/edits";
import { usePlayback } from "../store/playback";
import { musicGain } from "../pipeline/showMusic";
import { useProject } from "../store/project";
import { useTranscript } from "../store/transcript";
import { timelineOf } from "../tracks/current";
import { cueOf } from "../tracks/cues";
import { useCuePlace } from "../store/cuePlace";
import { addCue, cancelPlace, confirmPlace, moveCue, stepPlace } from "../timeline/cueActions";
import { CUE_TOOL } from "./cueTools";

const M = "m1";
const go = (args: object) => CUE_TOOL.later!(M, args as never, {} as never);
const at = (kind: "opening" | "break") => cueOf(timelineOf(M), kind)?.clip.startMs;
const main = () => timelineOf(M).tracks[0].clips.map((c) => c.startMs);

/** 放著的配樂在專案裡找得到音檔；找不到就沒聲音。 */
const heardOf = (kind: "opening" | "break") => useProject.getState().media.some((m) => m.id === cueOf(timelineOf(M), kind)?.clip.mediaId);
const heard = () => heardOf("break");

describe("請 AI 放節目的配樂", () => {
  beforeEach(() => {
    cancelPlace();
    built.ok = true;
    built.yes = true;
    built.asked = 0;
    built.measuring = null;
    usePlayback.setState({ outMs: 0 });
    useCuePlace.setState({ just: null });
    const words = Array.from({ length: 60 }, (_, i) => ({ id: i, segId: 0, startMs: i * 5000, endMs: i * 5000 + 4000, text: "字", norm: "字", prob: 1 }));
    useTranscript.setState({ byMedia: { [M]: { words, segments: [], vad: [], language: "zh", model: "", sentences: words.map((w) => ({ id: w.id, wordIds: [w.id], startMs: w.startMs, endMs: w.endMs, endsWithQuestion: false })), durationMs: 300_000 } }, local: {} });
    const clip = (id: string, inMs: number, outMs: number, startMs: number) => ({ id, mediaId: M, inMs, outMs, startMs });
    useEdits.setState({ timelines: { [M]: { autoJoin: true, tracks: [{ id: "main", kind: "main", clips: [clip("t", 100_000, 120_000, 0), clip("a", 0, 300_000, 20_000)] }] } } as never, effects: {}, markers: {}, sections: {}, stems: {}, sounds: {}, past: [], future: [] });
    useProject.setState({ activeMediaId: M, media: [{ id: M, name: "a.wav", path: "/a.wav", probe: { duration_ms: 300_000 }, analysis: "ready" }] as never });
  });

  // 量過的音量會記住，排第一個才量得到
  it("請 AI 放、正在量音量時取消了預覽：音樂還在", async () => {
    built.measuring = () => {}; // 量不到的不會記住，下一次才會再量
    await addCue("break");
    built.measuring = cancelPlace;
    await go({ kind: "break", before_sentence: 31 });
    expect([at("break"), heard()]).toEqual([167_750, true]);
  });

  it("音量照人聲算：跟講話差不多大；照成品幾聲道量，換成立體聲的錄音會重量一次", async () => {
    const gain = () => cueOf(timelineOf(M), "break")?.clip.gainDb;
    useProject.setState({ targetLufs: -14 } as never);
    built.jobs = [];
    await go({ kind: "break" });
    // 音樂 −15、人聲 −14：中場只比人聲小 0.3
    expect(gain()).toBe(0.7);
    useEdits.getState().undo();
    useProject.setState((s) => ({ media: s.media.map((m) => (m.id === M ? { ...m, probe: { ...m.probe!, audio: { channels: 2 } } } : m)) }) as never);
    await go({ kind: "break" });
    expect(built.jobs).toContain(2);
    expect([musicGain("opening", -14, -15.2), musicGain("break", -16, -14.3)]).toEqual([0, -2]);
  });

  it("開頭：一次加好、一筆復原全退", async () => {
    const out = await go({ kind: "opening" });
    expect([out.edit, out.made?.length]).toEqual([true, 1]);
    // 精華最後一句 19 秒講完，停頓有一秒：音樂蓋過停頓
    expect(at("opening")).toBe(19_050);
    expect(main()[1]).toBeGreaterThan(32_000);
    useEdits.getState().undo();
    expect([at("opening"), main()]).toEqual([undefined, [0, 20_000]]);
  });

  it("中場：指定哪一句前面；再講一次就是換位置；拿掉", async () => {
    await go({ kind: "break", before_sentence: 31 });
    // 切在下一句前 0.25 秒，音樂再早 2 秒進來；新話題往後讓
    expect(at("break")).toBe(167_750);
    expect(main()).toHaveLength(3);
    expect(main()[2]).toBeGreaterThan(169_750);
    await expect(go({ kind: "break" })).rejects.toThrow(/已經有中場配樂/);
    await go({ kind: "break", action: "move", before_sentence: 41 });
    expect(at("break")).toBe(217_750);
    expect(timelineOf(M).tracks.slice(1).flatMap((t) => t.clips)).toHaveLength(1);
    const out = await go({ kind: "break", action: "remove" });
    expect(out.text).toContain("空白也收掉了");
    expect(at("break")).toBeUndefined();
    expect(timelineOf(M).tracks[0].clips.every((c, i, l) => !i || c.startMs === l[i - 1].startMs + l[i - 1].outMs - l[i - 1].inMs)).toBe(true);
  });

  it("只是看可以放哪裡，不會動到剪輯", async () => {
    const out = await go({ kind: "break", action: "list" });
    expect(out.text).toContain("最適合");
    expect(useEdits.getState().past).toHaveLength(0);
  });

  it("挑位置時又按一次：留在正在看的位置，確定之後音樂還在", async () => {
    await addCue("break");
    stepPlace(1);
    const i = useCuePlace.getState().now!.i;
    await addCue("break");
    expect(useCuePlace.getState().now!.i).toBe(i);
    await confirmPlace();
    expect([at("break") !== undefined, heard()]).toEqual([true, true]);
  });

  it("挑位置時請 AI 放同一首：音樂還在，預覽收掉", async () => {
    await addCue("break");
    await go({ kind: "break", before_sentence: 31 });
    expect([at("break"), heard(), useCuePlace.getState().now]).toEqual([167_750, true, null]);
  });

  const head = (outMs: number) => usePlayback.setState({ outMs });
  const cues = () => timelineOf(M).tracks.slice(1).flatMap((t) => t.clips.filter((c) => c.cue));

  it("播放線移過：直接放在那裡，挪到最近的停頓，不用先挑", async () => {
    // 171.5 秒正在講（170～174）：離開頭比較近
    head(171_500);
    await addCue("break");
    expect([useCuePlace.getState().now, at("break"), heard()]).toEqual([null, 167_750, true]);
    expect(useCuePlace.getState().just).toMatchObject({ kind: "break", mediaId: M });
    useEdits.getState().undo();
    expect([at("break"), main()]).toEqual([undefined, [0, 20_000]]);
    head(61_000);
    await addCue("opening");
    expect(at("opening")).toBeGreaterThan(58_000);
    expect(at("opening")).toBeLessThan(61_000);
  });

  it("放過再按一次：搬到播放線那裡，還是一首，按一次復原就回去；本來就在那裡不動", async () => {
    head(171_500);
    await addCue("break");
    const [was, rows] = [at("break")!, main()];
    head(60_500);
    await addCue("break");
    expect([cues().length, at("break")]).toEqual([1, 57_750]);
    useEdits.getState().undo();
    expect([at("break"), main()]).toEqual([was, rows]);
    const n = useEdits.getState().past.length;
    head(was + 3000);
    await addCue("break");
    expect([at("break"), useEdits.getState().past.length]).toEqual([was, n]);
  });

  it("放完沒移播放線，接著按另一首：那一首自動找，不會兩首疊在一起", async () => {
    head(171_500);
    await addCue("break");
    await addCue("opening");
    expect(at("opening")).toBe(19_050);
  });

  it("停在最前面：開頭看得出精華就放在精華後面，看不出來先給看；中場先給看", async () => {
    await addCue("opening");
    expect([at("opening"), useCuePlace.getState().now]).toEqual([19_050, null]);
    useEdits.getState().undo();
    const clip = { id: "a", mediaId: M, inMs: 0, outMs: 300_000, startMs: 0 };
    useEdits.setState({ timelines: { [M]: { autoJoin: true, tracks: [{ id: "main", kind: "main", clips: [clip] }] } } as never });
    head(0);
    for (const kind of ["opening", "break"] as const) {
      await addCue(kind);
      expect([at(kind), useCuePlace.getState().now?.kind]).toEqual([undefined, kind]);
      cancelPlace();
    }
  });

  it("改放建議的位置：先給看，確定之後還是一首；取消就留在原地", async () => {
    head(61_000);
    await addCue("opening");
    const was = at("opening");
    moveCue("opening", true);
    cancelPlace();
    expect(at("opening")).toBe(was);
    moveCue("opening", true);
    await confirmPlace();
    expect([cues().length, at("opening")]).toEqual([1, 19_050]);
  });

  it("請 AI 放在播放線那裡：跟按鈕放的一樣", async () => {
    head(171_500);
    await go({ kind: "break", at: "playhead" });
    expect(at("break")).toBe(167_750);
  });

  const withBgm = (track: object = {}, outMs = 20_000) => {
    const s = useEdits.getState().timelines[M];
    useEdits.setState({ timelines: { [M]: { ...s, tracks: [...s.tracks, { id: "bgm", kind: "audio", clips: [{ id: "x", mediaId: "old", inMs: 0, outMs, startMs: 20_000, name: "片頭音樂" }], ...track }] } } as never });
  };
  const songs = () => timelineOf(M).tracks.slice(1).flatMap((t) => t.clips.map((c) => c.name));

  it("旁邊已經有音樂，按「開頭」先問：換掉是一筆復原；不換就什麼都不動", async () => {
    withBgm();
    built.yes = false;
    await addCue("opening");
    expect([built.asked, songs(), useEdits.getState().past.length, useProject.getState().media.length]).toEqual([1, ["片頭音樂"], 0, 1]);
    built.yes = true;
    await addCue("opening");
    expect([built.asked, songs(), at("opening"), heardOf("opening"), useEdits.getState().past.length]).toEqual([2, ["開頭配樂"], 19_050, true, 1]);
    useEdits.getState().undo();
    expect([songs(), main()]).toEqual([["片頭音樂"], [0, 20_000]]);
  });

  it("旁邊沒有音樂、只有整集墊底的長音樂：不問；那一軌鎖著：不放", async () => {
    await addCue("opening");
    expect([built.asked, songs()]).toEqual([0, ["開頭配樂"]]);
    useEdits.getState().undo();
    withBgm({}, 250_000);
    await addCue("opening");
    expect([built.asked, songs().length]).toEqual([0, 2]);
    useEdits.getState().undo();
    withBgm({ id: "locked", locked: true });
    await addCue("opening");
    expect([built.asked, at("opening")]).toEqual([0, undefined]);
  });

  it("請 AI 放、旁邊已經有音樂：先擋下來去問；要換、兩段都要都照做", async () => {
    withBgm();
    await expect(go({ kind: "opening" })).rejects.toThrow(/已經有「片頭音樂」.*replace: true/);
    expect(songs()).toEqual(["片頭音樂"]);
    expect((await go({ kind: "opening", replace: true })).made).toHaveLength(1);
    expect(songs()).toEqual(["開頭配樂"]);
    useEdits.getState().undo();
    expect((await go({ kind: "opening", replace: false })).text).toContain("兩段音樂");
    expect(songs().sort()).toEqual(["片頭音樂", "開頭配樂"].sort());
  });

  it("挑一挑取消：為了這次加的音樂收掉", async () => {
    await addCue("break");
    cancelPlace();
    expect(useProject.getState().media.map((m) => m.id)).toEqual([M]);
  });

  it("主程式沒有附音樂：請他自己按，不會自己跳選檔", async () => {
    built.ok = false;
    await expect(go({ kind: "opening" })).rejects.toThrow(/自己選一首/);
    expect(useEdits.getState().past).toHaveLength(0);
  });
});
