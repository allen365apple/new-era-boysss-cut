// 最後更新：2027-01-02 14:49（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：標題列的存檔狀態：寫完才是已儲存，失敗不會出現
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.stubGlobal("__APP_VERSION__", "test");
const projectSave = vi.fn<(path: string, doc: unknown) => Promise<void>>();
vi.mock("../api", () => ({ api: { projectSave } }));
const { isSaving, useProject } = await import("./project");
const { saveState } = await import("../shell/saveState");
const shown = (practice = false) => saveState(useProject.getState(), practice);

beforeEach(() => {
  projectSave.mockReset().mockResolvedValue(undefined);
  useProject.getState().newProject();
  useProject.setState({ dirty: true });
});

describe("saveTo", () => {
  it("寫檔途中又改了東西：存完仍然是未儲存", async () => {
    projectSave.mockImplementation(async () => {
      expect(isSaving()).toBe(true);
      useProject.getState().markDirty();
    });
    await useProject.getState().saveTo("/a.aicut.json");
    expect(useProject.getState()).toMatchObject({ dirty: true, path: "/a.aicut.json" });
    expect(isSaving()).toBe(false);
  });

  it("沒有再改就是已儲存", async () => {
    await useProject.getState().saveTo("/a.aicut.json");
    expect(useProject.getState().dirty).toBe(false);
  });

  it("寫檔失敗：維持未儲存，路徑不變", async () => {
    projectSave.mockRejectedValue(new Error("disk full"));
    await expect(useProject.getState().saveTo("/a.aicut.json")).rejects.toThrow("disk full");
    expect(useProject.getState()).toMatchObject({ dirty: true, path: null, saveFailed: true });
    projectSave.mockResolvedValue(undefined);
    await useProject.getState().saveTo("/a.aicut.json");
    expect(useProject.getState()).toMatchObject({ dirty: false, saveFailed: false });
  });
});

describe("標題列寫的狀態", () => {
  it("改了東西 → 暫存中 → 真的寫完才是已儲存", async () => {
    await useProject.getState().saveTo("/a.aicut.json");
    expect(shown()).toBe("saved");
    useProject.getState().markDirty();
    expect(shown()).toBe("saving");
    let done = () => {};
    projectSave.mockImplementation(() => new Promise<void>((ok) => (done = ok)));
    const p = useProject.getState().saveTo();
    // 檔案還在寫：dirty 已經清掉了，但還不能說存好
    expect([useProject.getState().dirty, shown()]).toEqual([false, "saving"]);
    done();
    await p;
    expect(shown()).toBe("saved");
  });

  it("存失敗：從頭到尾都不會出現已儲存，重試的時候也是", async () => {
    await useProject.getState().saveTo("/a.aicut.json");
    useProject.getState().markDirty();
    const seen = new Set<string | null>();
    const un = useProject.subscribe(() => seen.add(shown()));
    projectSave.mockRejectedValue(new Error("disk full"));
    for (let i = 0; i < 2; i++) await useProject.getState().saveTo().catch(() => {});
    expect([...seen, shown()]).not.toContain("saved");
    expect(shown()).toBe("unsaved");
    projectSave.mockResolvedValue(undefined);
    await useProject.getState().saveTo();
    un();
    expect(shown()).toBe("saved");
  });

  it("暫存檔、還沒有地方存、練習場", async () => {
    expect(shown()).toBe("unsaved");
    useProject.setState({ dirty: false });
    expect(shown()).toBeNull();
    await useProject.getState().saveTo("/c/web-drafts/x.aicut.json");
    expect([shown(), shown(true)]).toEqual(["draft", null]);
  });
});
