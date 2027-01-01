// 最後更新：2027-01-02 06:56（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：新增：主程式換過版重開後，舊頁面只跳提示、不自己重新整理
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installWebBridge } from "./bridge";
import { useWebLink } from "./env";

/** 這一頁跑的主程式檔，和後端現在首頁指的那一個。 */
const MINE = "/assets/index-old.js";
let page = MINE;
const reload = vi.fn();
const sources: { onmessage?: (e: { data: string }) => void; onerror?: () => void; close: () => void }[] = [];

const hello = (boot: string) => sources[sources.length - 1].onmessage?.({ data: JSON.stringify({ event: "web-hello", payload: { boot } }) });
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
/** 後端關掉再開：這一頁斷線，一秒後重新連上。 */
async function restart(boot: string) {
  sources[sources.length - 1].onerror?.();
  expect(useWebLink.getState().state).toBe("offline");
  await wait(1100);
  hello(boot);
  await wait(50);
}

beforeEach(async () => {
  vi.useFakeTimers();
  page = MINE;
  sources.length = 0;
  reload.mockClear();
  useWebLink.setState({ state: "ok", linked: false, updated: false, boots: 0, updating: false });
  const location = { reload };
  vi.stubGlobal("location", location);
  vi.stubGlobal("window", { addEventListener: () => {}, location });
  vi.stubGlobal("document", { title: "", querySelector: () => ({ getAttribute: () => MINE }) });
  vi.stubGlobal("navigator", { locks: { query: async () => ({ held: [] }), request: async () => {} } });
  vi.stubGlobal("fetch", async () => new Response(`<script type="module" src="${page}"></script>`));
  vi.stubGlobal(
    "EventSource",
    class {
      close = () => {};
      constructor() {
        sources.push(this);
      }
    },
  );
  installWebBridge();
  await wait(1000);
  hello("一");
  await wait(50);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("主程式重開之後，還開著的這一頁", () => {
  it("剛打開：不提示", () => expect(useWebLink.getState()).toMatchObject({ state: "ok", updated: false, boots: 0 }));

  it("換了新版：跳提示，不自己重新整理（手上可能有還沒存好的）", async () => {
    page = "/assets/index-new.js";
    await restart("二");
    expect(useWebLink.getState()).toMatchObject({ state: "ok", updated: true, boots: 1 });
    await wait(60_000);
    expect(reload).not.toHaveBeenCalled();
  });

  it("只是重開，還是同一版：不提示", async () => {
    await restart("二");
    expect(useWebLink.getState()).toMatchObject({ state: "ok", updated: false, boots: 1 });
  });

  it("只是斷線又接回同一個主程式：不提示", async () => {
    page = "/assets/index-new.js";
    await restart("一");
    expect(useWebLink.getState()).toMatchObject({ state: "ok", updated: false, boots: 0 });
  });
});
