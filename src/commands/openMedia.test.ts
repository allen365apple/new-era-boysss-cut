// 最後更新：2027-01-02 14:11（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：假的 api 補上分辨「取消」的那一支
import { beforeEach, describe, expect, it, vi } from "vitest";

const LEN: Record<string, number> = { "/talk.wav": 60_000, "/mic.wav": 60_050, "/bgm.mp3": 30_000, "/ding.wav": 2000, "/long.wav": 90_000 };
const picked = vi.hoisted(() => ({ list: [] as string[] }));
const info = vi.hoisted(() => vi.fn());
const error = vi.hoisted(() => vi.fn());
vi.mock("../api", () => ({
  errMessage: String,
  errKind: () => null,
  api: {
    mediaProbe: async (path: string) => {
      if (!LEN[path]) throw new Error("讀不到");
      return { path, fingerprint: path.replace(/\W/g, "").padEnd(16, "0"), duration_ms: LEN[path], audio: { channels: 2 } };
    },
  },
}));
vi.mock("../ui", () => ({ toast: { error, info, success: vi.fn(), undo: vi.fn() }, uiConfirm: async () => true, pickOpenFiles: async () => picked.list, pickOpenFile: vi.fn(), pickSaveFile: vi.fn() }));
vi.mock("../engine/player", () => ({ heardMs: () => 4000, seek: vi.fn(), seekBy: vi.fn(), seekSrc: vi.fn(), setShuttle: vi.fn(), pause: vi.fn(), playRange: vi.fn(), togglePlayback: vi.fn() }));

import { couldLink, linkMedia } from "../stems/import";
import { useEdits } from "../store/edits";
import { useProject } from "../store/project";
import { useWaiting } from "../store/waiting";
import { timelineOf } from "../tracks/current";
import { addTo, makeMain, newProject, openMedia, openPaths } from "./appActions";

const project = () => useProject.getState();
const main = () => project().media.find((m) => m.id === project().activeMediaId)?.path ?? null;
const paths = () => project().media.map((m) => m.path);
const idOf = (path: string) => project().media.find((m) => m.path === path)!.id;
/** 每條軌上放了哪些檔、從哪裡開始。 */
const rows = () => timelineOf(project().activeMediaId!).tracks.map((x) => [x.kind, ...x.clips.map((c) => `${project().media.find((m) => m.id === c.mediaId)!.path}@${c.startMs}`)]);

beforeEach(() => {
  info.mockClear();
  error.mockClear();
  picked.list = [];
  useEdits.setState({ timelines: {}, stems: {}, past: [], future: [] });
  useWaiting.getState().take();
  project().newProject();
});

describe("開檔", () => {
  it("第一個是主要錄音；之後的只進媒體清單，講一聲，時間軸不動", async () => {
    await openMedia("/talk.wav");
    expect([main(), info.mock.calls.length]).toEqual(["/talk.wav", 0]);
    const tl = timelineOf(project().activeMediaId!);
    await openMedia("/bgm.mp3");
    expect([main(), paths(), info.mock.calls.length]).toEqual(["/talk.wav", ["/talk.wav", "/bgm.mp3"], 1]);
    expect(timelineOf(project().activeMediaId!)).toBe(tl);
    // 已經在清單裡的再開一次：不多一份、不切走、不再講
    await openMedia("/bgm.mp3");
    expect([main(), paths().length, info.mock.calls.length]).toEqual(["/talk.wav", 2, 1]);
  });

  it("一次開好幾個：最長的是主要錄音，其他進清單", async () => {
    await openPaths(["/bgm.mp3", "/talk.wav", "/ding.wav"]);
    expect([main(), paths()]).toEqual(["/talk.wav", ["/talk.wav", "/bgm.mp3", "/ding.wav"]]);
    await openPaths(["/long.wav", "/mic.wav"]);
    expect([main(), paths().length, info.mock.calls.length]).toEqual(["/talk.wav", 5, 1]);
  });

  it("一次開好幾個，有的讀不了：寫出是哪一個，其他照樣打開", async () => {
    const said = () => error.mock.calls.map((c) => c[0]);
    await openPaths(["/夾/壞的.wav", "/bgm.mp3", "/talk.wav"]);
    expect([main(), paths(), said()]).toEqual(["/talk.wav", ["/talk.wav", "/bgm.mp3"], ["壞的.wav 沒開成：Error: 讀不到"]]);
    // 只剩一個好的、已經有主要錄音
    await openPaths(["/壞的.wav", "/ding.wav"]);
    expect([main(), paths().length, said().length]).toEqual(["/talk.wav", 3, 2]);
    // 全部都壞：什麼都不變
    await openPaths(["/壞一.wav", "/壞二.wav"]);
    expect([main(), paths().length, said().length]).toEqual(["/talk.wav", 3, 4]);
  });

  it("改當主要錄音要自己按；拿掉主要錄音就沒有主要錄音，不自己挑一個", async () => {
    await openPaths(["/talk.wav", "/bgm.mp3"]);
    await makeMain(idOf("/bgm.mp3"));
    expect(main()).toBe("/bgm.mp3");
    project().removeMedia(idOf("/bgm.mp3"));
    expect([main(), paths()]).toEqual([null, ["/talk.wav"]]);
    // 清單裡的拖到「加入錄音」
    await addTo("voice", ["/talk.wav"]);
    expect(main()).toBe("/talk.wav");
  });
});

describe("空的時間軸", () => {
  it("先加音效配樂：等著，專案還是空的；錄音開好就依序放進音效配樂區", async () => {
    await addTo("audio", ["/bgm.mp3"]);
    picked.list = ["/ding.wav"];
    await addTo("audio");
    expect([paths(), useWaiting.getState().paths]).toEqual([[], ["/bgm.mp3", "/ding.wav"]]);
    await addTo("voice", ["/talk.wav"]);
    expect([main(), paths()[0], useWaiting.getState().paths]).toEqual(["/talk.wav", "/talk.wav", []]);
    expect(rows()).toEqual([["main", "/talk.wav@0"], ["audio", "/bgm.mp3@0"], ["audio", "/ding.wav@30000"]]);
  });

  it("有一個讀不到：講一聲，其他的照放", async () => {
    await addTo("audio", ["/壞的.mp3", "/ding.wav"]);
    await openMedia("/talk.wav");
    expect(rows()).toEqual([["main", "/talk.wav@0"], ["audio", "/ding.wav@0"]]);
  });

  it("開新專案：還在等的也清掉", async () => {
    await addTo("audio", ["/bgm.mp3"]);
    await newProject();
    expect(useWaiting.getState().paths).toEqual([]);
  });
});

it("已經有錄音時按「加入音效配樂」：放在播放線那裡", async () => {
  await openMedia("/talk.wav");
  await addTo("audio", ["/bgm.mp3"]);
  expect(rows()).toEqual([["main", "/talk.wav@0"], ["audio", "/bgm.mp3@4000"]]);
  // 拖進來的自己看得到放在哪，不用講
  expect(info).not.toHaveBeenCalled();
});

it("用選檔視窗加的：講放在播放線哪裡，按「移到開頭」就過去", async () => {
  await openMedia("/talk.wav");
  picked.list = ["/bgm.mp3"];
  await addTo("audio");
  expect(rows()[1]).toEqual(["audio", "/bgm.mp3@4000"]);
  expect(info).toHaveBeenCalledOnce();
  const [text, action] = info.mock.calls[0] as [string, { onClick: () => void }];
  expect(text).toContain("0:04");
  action.onClick();
  expect(rows()[1]).toEqual(["audio", "/bgm.mp3@0"]);
});

it("一樣長的錄音可以一起剪：變成分軌、先靜音，不會再問第二次；不一樣長的不問", async () => {
  await openPaths(["/talk.wav", "/bgm.mp3"]);
  await openMedia("/mic.wav");
  const [m, mic] = [idOf("/talk.wav"), idOf("/mic.wav")];
  expect([couldLink(m, mic), couldLink(m, idOf("/bgm.mp3")), couldLink(m, m)]).toEqual([true, false, false]);
  linkMedia(m, mic);
  expect(useEdits.getState().stems[m].list).toMatchObject([{ mediaId: mic, muted: true }]);
  expect(couldLink(m, mic)).toBe(false);
  useEdits.getState().undo();
  expect(couldLink(m, mic)).toBe(true);
});
