// 最後更新：2027-01-02 07:11（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：新增：輸出一開始就失敗時，工作列要寫出後端給的原因
import { expect, it, vi } from "vitest";

const why = { kind: "io", code: "io", message: "磁碟空間不夠" };
vi.mock("../api", async (real) => ({ ...(await real<typeof import("../api")>()), api: { renderStart: () => Promise.reject(why), clientLog: () => Promise.resolve() } }));
vi.mock("../ui", () => ({ toast: { error: vi.fn(), info: vi.fn(), success: vi.fn(), undo: vi.fn() } }));
vi.mock("@tauri-apps/api/event", () => ({ listen: () => Promise.resolve(() => {}) }));
vi.mock("../engine/player", () => ({ heardMs: () => 0, seek: vi.fn(), seekSrc: vi.fn() }));

import { useJobs } from "../store/jobs";
import { useProject } from "../store/project";
import { runRender } from "./render";

it("輸出開始不了：工作列寫的是原因，不是 [object Object]", async () => {
  useProject.setState({ activeMediaId: "m1", media: [{ id: "m1", name: "a.wav", path: "/a.wav", probe: { duration_ms: 60_000, audio: { channels: 2 } }, analysis: "ready" }] as never });
  await expect(runRender("m1", { format: "wav", outPath: "/o.wav", leveling: false, targetLufs: -14 })).rejects.toBe(why);
  expect(useJobs.getState().jobs.find((j) => j.kind === "render")).toMatchObject({ status: "error", error: "磁碟空間不夠" });
});
