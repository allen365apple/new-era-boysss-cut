// 最後更新：2027-01-02 15:42（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：新檔：拉音量途中專案不變，放開算一筆復原
// 拉音量：途中聽得到、看得到，但專案不知道；放開才寫一次。
import { beforeEach, expect, it, vi } from "vitest";
vi.mock("../api", () => ({ api: {}, errMessage: String }));
vi.mock("../ui", () => ({ toast: { error: vi.fn(), info: vi.fn(), success: vi.fn(), undo: vi.fn() } }));
vi.mock("../engine/player", () => ({ heardMs: () => 0, seek: vi.fn(), seekSrc: vi.fn() }));
import { mixFor } from "../engine/input";
import { onlyLevels } from "../engine/mix";
import { setLane, trySelectedLane } from "../stems/actions";
import { patchLane } from "../stems/model";
import * as T from "../timeline/actions";
import { timelineOf } from "../tracks/current";
import { setTrack } from "../tracks/ops";
import { Pull } from "../ui/pull";
import { useEdits } from "./edits";
import { useProject } from "./project";
import gainSlider from "../timeline/GainSlider.tsx?raw";
import selectionBar from "../timeline/SelectionBar.tsx?raw";
import trackHeaders from "../timeline/TrackHeaders.tsx?raw";
import { tryGain, useTrial, type Trial } from "./trial";

const M = "m";
const file = (id: string) => ({ id, path: `/${id}`, probe: { duration_ms: 60_000 } });
const levels = (trial?: Trial | null) => Object.fromEntries(mixFor(M, { trial }).map((c) => [c.path, c.gain_db]));

beforeEach(() => {
  tryGain(null);
  useProject.setState({ activeMediaId: M, media: [M, "bgm", "a", "b"].map(file) as never });
  useEdits.setState({ timelines: {}, stems: {}, past: [], future: [] });
  useEdits.getState().load(M, {
    timeline: { autoJoin: true, tracks: [{ id: "main", kind: "main", clips: [{ id: "c", mediaId: M, inMs: 0, outMs: 60_000, startMs: 0 }] }, { id: "t1", kind: "audio", clips: [{ id: "d", mediaId: "bgm", inMs: 0, outMs: 9000, startMs: 0 }] }] },
    stems: { mix: { muted: true }, list: [{ id: "x", mediaId: "a" }, { id: "y", mediaId: "b" }] },
  });
  useProject.setState({ dirty: false });
});

/** 跟 GainSlider 一樣的接法。 */
const slider = (preview: (db: number) => Pick<Trial, "timeline" | "stems">, set: (db: number) => void) => new Pull({ show: (v) => tryGain(v === null ? null : { mediaId: M, key: "k", db: v, ...preview(v) }), commit: set });

it.each([
  ["音軌", "/bgm", () => slider((gainDb) => ({ timeline: setTrack(timelineOf(M), "t1", { gainDb }) }), (gainDb) => T.setTrack("t1", { gainDb }, "音軌音量", "a"))],
  ["分軌", "/a", () => slider((gainDb) => ({ stems: patchLane(useEdits.getState().stems[M], "x", { gainDb }) }), (gainDb) => setLane(M, "x", { gainDb }, "分軌音量", "b"))],
])("%s：拉的途中專案一次都沒變，放開算一筆復原", (_, path, make) => {
  const wrote = vi.fn();
  const un = useEdits.subscribe(wrote);
  const { timelines, stems } = useEdits.getState();
  const pull = make();
  pull.press("pointer");
  for (let db = -1; db >= -20; db--) pull.move(db);
  expect(wrote).not.toHaveBeenCalled();
  expect(useProject.getState().dirty).toBe(false);
  // 聽到的已經是手上的；輸出看的還是專案裡的
  expect(levels(useTrial.getState().now)[path]).toBe(-20);
  expect(levels()[path]).toBe(0);
  expect(onlyLevels(mixFor(M), mixFor(M, { trial: useTrial.getState().now }))).toBe(true);
  pull.release();
  expect(wrote).toHaveBeenCalledOnce();
  expect(useTrial.getState().now).toBeNull();
  expect(levels()[path]).toBe(-20);
  expect(useEdits.getState().past).toHaveLength(1);
  useEdits.getState().undo();
  expect(useEdits.getState().timelines[M]).toBe(timelines[M]);
  expect(useEdits.getState().stems[M]).toBe(stems[M]);
  un();
});

it("別的節目拉到一半的音量，不會套到這一個", () => {
  expect(levels({ mediaId: "other", key: "track:t1", db: -9, timeline: setTrack(timelineOf(M), "t1", { gainDb: -9 }) })["/bgm"]).toBe(0);
});

it("分軌上選的那一段：先聽的樣子跟寫進去的一樣；鎖住就沒有", () => {
  const sel = { lane: "x", track: "main", startMs: 1000, endMs: 3000 };
  expect(trySelectedLane(M, sel, -6)?.stems.list[0].patches).toEqual([{ startMs: 1000, endMs: 3000, gainDb: -6 }]);
  setLane(M, "x", { locked: true }, "鎖定分軌");
  expect(trySelectedLane(M, sel, -6)).toBeNull();
});

it("時間軸上改音量的拉桿都走 GainSlider，它放開才寫", () => {
  for (const src of [trackHeaders, selectionBar]) {
    expect(src).toContain("<GainSlider");
    expect(src).not.toMatch(/<Slider\b|type="range"/);
  }
  expect(gainSlider).toContain("onPull=");
});
