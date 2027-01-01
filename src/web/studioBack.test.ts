// 最後更新：2027-01-02 07:01（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：新增：在上架工作台改的名字帶回剪輯台
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ back: vi.fn(), undo: vi.fn(), info: vi.fn(), hints: [] as { id: string; ms: number; title: string }[] }));
vi.mock("../api", () => ({ api: { studioLinkBack: h.back, studioLinkStatus: async () => ({ host: "127.0.0.1:5580", phase: "online", problem: null, working: [] }) }, errMessage: String }));
vi.mock("../ui", () => ({ toast: { error: vi.fn(), info: h.info, success: vi.fn(), undo: h.undo }, useUi: { getState: () => ({ pushToast: vi.fn() }) } }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn() }));
vi.mock("../engine/player", () => ({ heardMs: () => 0, seek: vi.fn(), seekSrc: vi.fn() }));
vi.mock("../pipeline/shownotes", async () => {
  const { useEdits } = await import("../store/edits");
  // 塗了顏色、有名字的那一段，列出來的是它的名字
  return { handoffOf: () => ({ outMs: 1, hints: h.hints.map((x) => ({ ...x, summary: "", points: [], title: useEdits.getState().sections.m?.find((s) => s.id === x.id)?.title || x.title })) }) };
});
vi.mock("../pipeline/subtitles", () => ({ srtOf: () => "" }));

import { sanitizeStudio } from "../analysis/studioBack";
import { useEdits } from "../store/edits";
import { useProject } from "../store/project";
import { publishOf, storedPublish, usePublish } from "../store/shownotes";
import { askStudio } from "./studioBack";

const ID = "abc_DEF-123";
const marks = [
  { ms: 0, id: "s1" },
  { ms: 60_000, id: "ai:5" },
];
const title = () => useEdits.getState().sections.m[0].title;
const says = (no: [string, string] | null, ...chapters: [number, string, string][]) => h.back.mockResolvedValue({ episode_no: no && { was: no[0], now: no[1] }, chapters: chapters.map(([ms, was, now]) => ({ ms, was, now })) });

beforeEach(() => {
  vi.clearAllMocks();
  h.hints = [
    { id: "s1", ms: 0, title: "" },
    { id: "ai:5", ms: 60_000, title: "夜班" },
  ];
  useEdits.setState(useEdits.getInitialState(), true);
  useEdits.setState({ sections: { m: [{ id: "s1", startMs: 0, endMs: 60_000, color: 0, title: "早餐" }] } });
  useProject.setState({ media: [{ id: "m", name: "EP12 夜班.wav" }] as never });
  usePublish.setState({ byMedia: {}, running: {} });
  usePublish.getState().load("m", { studio: { id: ID, marks, took: {} } });
});

describe("切回剪輯台", () => {
  it("集數、塗了顏色的章節、AI 分的章節都換；說一句，可以復原", async () => {
    says(["12", "13"], [0, "早餐", "早餐店"], [60_000, "夜班", "夜班司機"]);
    await askStudio();
    expect(h.back).toHaveBeenCalledWith(ID);
    expect([publishOf("m").meta.episodeNo, title(), publishOf("m").chapterTitles]).toEqual(["13", "早餐店", { "ai:5": "夜班司機" }]);
    expect(h.undo).toHaveBeenCalledOnce();
    expect(useEdits.getState().past).toHaveLength(1);

    useEdits.getState().undo();
    expect([publishOf("m").meta.episodeNo, title(), publishOf("m").chapterTitles]).toEqual(["", "早餐", {}]);
    // 復原之後再切回來：不會又被換掉
    says(["12", "13"], [0, "早餐", "早餐店"], [60_000, "夜班", "夜班司機"]);
    await askStudio();
    expect([publishOf("m").meta.episodeNo, title()]).toEqual(["", "早餐"]);
    expect(h.undo).toHaveBeenCalledOnce();
    useEdits.getState().redo();
    expect([publishOf("m").meta.episodeNo, title()]).toEqual(["13", "早餐店"]);
  });

  it("只改集數：也能復原", async () => {
    says(["12", "13"]);
    await askStudio();
    expect(publishOf("m").meta.episodeNo).toBe("13");
    useEdits.getState().undo();
    expect(publishOf("m").meta.episodeNo).toBe("");
  });

  it("兩邊都改過：留剪輯台的", async () => {
    usePublish.getState().setMeta("m", { episodeNo: "20" });
    useEdits.setState({ sections: { m: [{ id: "s1", startMs: 0, endMs: 60_000, color: 0, title: "我改的" }] } });
    says(["12", "13"], [0, "早餐", "早餐店"]);
    await askStudio();
    expect([publishOf("m").meta.episodeNo, title()]).toEqual(["20", "我改的"]);
    expect(h.undo).not.toHaveBeenCalled();
  });

  it("換過之後那邊又改成別的：再換", async () => {
    says(["12", "13"]);
    await askStudio();
    says(["13", "14"]);
    await askStudio();
    expect(publishOf("m").meta.episodeNo).toBe("14");
  });

  it("外面來的字只當一行純文字，太長的截掉；空的、怪的不收", async () => {
    says(null, [0, "早餐", `<b>甲</b>\n${"長".repeat(300)}`], [60_000, "夜班", "  "]);
    await askStudio();
    expect(title()).toHaveLength(120);
    expect(title().startsWith("<b>甲</b> 長")).toBe(true);
    expect(publishOf("m").chapterTitles).toEqual({});
    for (const odd of [null, "x", [], { episode_no: "13", chapters: "x" }, { chapters: [null, 3, { ms: "0" }] }]) {
      h.back.mockResolvedValue(odd);
      await askStudio();
    }
    expect(h.undo).toHaveBeenCalledOnce();
  });

  it("沒帶去過就不問；舊的主程式沒有這個指令，安靜略過", async () => {
    h.back.mockRejectedValue(new Error("command not found"));
    await askStudio();
    usePublish.getState().load("m", {});
    await askStudio();
    expect(h.back).toHaveBeenCalledOnce();
    expect(h.undo).not.toHaveBeenCalled();
  });

  it("等回話的時候又帶了一次：那個答案不算", async () => {
    h.back.mockImplementation(async () => {
      usePublish.getState().setStudio("m", { id: "another-one", marks, took: {} });
      return { episode_no: { was: "12", now: "13" }, chapters: [] };
    });
    await askStudio();
    expect(publishOf("m").meta.episodeNo).toBe("");
  });
});

it("編號跟專案一起存、讀得回來；壞掉的不要", () => {
  expect(JSON.parse(JSON.stringify(storedPublish("m"))).studio).toEqual({ id: ID, marks, took: {} });
  expect(sanitizeStudio({ id: "../../x" })).toBeUndefined();
  expect(sanitizeStudio({ id: ID, marks: [{ ms: "1", id: "a" }, null], took: { a: 1, b: "x" } })).toEqual({ id: ID, marks: [], took: { b: "x" } });
});
