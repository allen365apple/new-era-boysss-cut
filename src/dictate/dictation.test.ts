// 最後更新：2027-01-02 16:33（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：還在問麥克風權限就放開，等於取消，不會之後自己錄起來
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseGlossary } from "../analysis/glossary";
import { addSpoken, fixSpoken } from "./desk";
import { BARS, createDictation, MAX_MS, micOff, type Need, type Recognizer } from "./dictation";
import { joinChunks, loudOf, micWhy, type MicEvents, type Take } from "./mic";

const voice = (sec = 2, loud = 0.2): Take => ({ samples: new Float32Array(16_000 * sec).fill(loud), rate: 16_000 });
const tick = () => vi.advanceTimersByTimeAsync(0);

function setup(o: { need?: Need | null; take?: Take; said?: string; mic?: () => Promise<void>; finish?: Recognizer["finish"]; open?: Recognizer["open"] } = {}) {
  const log: string[] = [];
  const texts: string[] = [];
  let events: MicEvents | null = null;
  const d = createDictation(() => ({
    recognizer: {
      open: o.open ?? (async () => (log.push("open"), o.need ?? null)),
      finish: o.finish ?? (async (_, pcm) => (log.push(`finish ${pcm.length}`), o.said ?? "往前播五秒")),
      cancel: () => void log.push("close"),
      setup: async (_, on) => on({ what: "model", pct: 40 }),
      cancelSetup: () => void log.push("cancelSetup"),
    },
    onStart: () => void log.push("pause"),
    onText: (x) => void texts.push(x),
    mic: async (on) => {
      await o.mic?.();
      events = on;
      log.push("mic");
      return { stop: async () => o.take ?? voice(), cancel: () => void log.push("mic off") };
    },
    convert: async (x) => new Int16Array(x.samples.length),
    messageOf: (e) => (e as Error).message,
  }));
  return { d, log, texts, on: () => events! };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("說話變成文字", () => {
  it("先停播放、同時載入模型；說完變成文字", async () => {
    const { d, log, texts } = setup();
    d.toggle();
    expect(d.get().phase).toBe("asking");
    expect(log).toEqual(["pause", "open"]);
    await tick();
    expect(d.get().phase).toBe("recording");
    d.toggle();
    expect(d.get().phase).toBe("working");
    await tick();
    expect(texts).toEqual(["往前播五秒"]);
    expect(d.get().phase).toBe("idle");
    expect(log).toContain("finish 32000");
  });

  it("音量條只留最近的；最長兩分鐘就自己結束", async () => {
    const { d, texts, on } = setup();
    d.start();
    await tick();
    for (let i = 0; i < BARS + 9; i++) on().level(0.5);
    expect(d.get()).toMatchObject({ phase: "recording", levels: new Array(BARS).fill(0.5) });
    await vi.advanceTimersByTimeAsync(MAX_MS);
    expect(texts).toHaveLength(1);
  });

  it("還在問權限就放開：之後才允許也不會自己錄起來", async () => {
    let allow = () => {};
    const { d, log, texts } = setup({ mic: () => new Promise<void>((r) => (allow = r)) });
    d.start();
    await tick();
    d.stop();
    expect(d.get().phase).toBe("idle");
    allow();
    await tick();
    expect(d.get().phase).toBe("idle");
    expect(log).toContain("mic off");
    expect(log).toContain("close");
    expect(texts).toEqual([]);
  });

  it("麥克風被拔掉：已經說的照樣變成文字", async () => {
    const { d, texts, on } = setup();
    d.start();
    await tick();
    on().lost();
    await tick();
    expect(texts).toHaveLength(1);
  });

  it.each(["asking", "recording", "working"])("%s 的時候取消：麥克風放掉、辨識收掉、不放文字", async (phase) => {
    let give = (_: string) => {};
    const { d, log, texts } = setup({ finish: () => new Promise((r) => (give = r)) });
    d.start();
    if (phase !== "asking") await tick();
    if (phase === "working") {
      d.stop();
      await tick();
    }
    expect(d.get().phase).toBe(phase);
    d.cancel();
    give("太晚了");
    await tick();
    expect(d.get().phase).toBe("idle");
    expect(texts).toEqual([]);
    expect(log).toContain("close");
    if (phase !== "working") expect(log).toContain("mic off");
  });

  it("模型還在準備就取消：準備好的那一份也要收掉", async () => {
    let ready = (_: null) => {};
    const { d, log } = setup({ open: () => new Promise((r) => (ready = r)) });
    d.start();
    await tick();
    d.cancel();
    const before = log.filter((x) => x === "close").length;
    ready(null);
    await tick();
    expect(log.filter((x) => x === "close").length).toBe(before + 1);
  });

  it("還沒下載：放掉麥克風，講要下載什麼；下載完可以開始", async () => {
    const { d, log } = setup({ need: { engine: false, model_mb: 488 } });
    d.start();
    await tick();
    expect(d.get()).toEqual({ phase: "need", need: { engine: false, model_mb: 488 } });
    expect(log).toContain("mic off");
    d.setup();
    expect(d.get()).toMatchObject({ phase: "setup", step: { what: "model", pct: 40 } });
    await tick();
    expect(d.get().phase).toBe("ready");
  });

  it("太短、沒聲音、沒聽出字、辨識出錯都講清楚", async () => {
    const run = async (o: Parameters<typeof setup>[0]) => {
      const { d, texts } = setup(o);
      d.start();
      await tick();
      d.stop();
      await tick();
      expect(texts).toEqual([]);
      return d.get();
    };
    expect(await run({ take: voice(0.2) })).toMatchObject({ why: "short" });
    expect(await run({ take: voice(2, 0.001) })).toMatchObject({ why: "silent" });
    expect(await run({ said: " " })).toMatchObject({ why: "unheard" });
    expect(await run({ finish: () => Promise.reject(new Error("模型壞了")) })).toMatchObject({ why: "failed", detail: "模型壞了" });
  });

  it("麥克風拿不到：講是哪一種", async () => {
    const { d, log } = setup({ mic: () => Promise.reject(new DOMException("Permission denied", "NotAllowedError")) });
    d.start();
    await tick();
    expect(d.get()).toEqual({ phase: "trouble", why: "blocked" });
    expect(log).toContain("close");
    // 改好之後直接再按
    d.toggle();
    expect(d.get().phase).toBe("asking");
  });
});

describe("收音", () => {
  it("錯誤分得出來", () => {
    const e = (name: string, message = "") => micWhy({ name, message });
    expect(e("NotAllowedError", "Permission denied by system")).toBe("system");
    expect(e("NotAllowedError", "Permission dismissed")).toBe("dismissed");
    expect(e("NotAllowedError")).toBe("blocked");
    expect(e("NotFoundError")).toBe("none");
    expect(e("NotReadableError")).toBe("busy");
    expect(e("NotSupportedError")).toBe("unsupported");
    expect(micWhy(new Error("x"))).toBeNull();
  });

  it("音量在 0 到 1 之間；一包一包接起來", () => {
    expect(loudOf(new Float32Array(10))).toBe(0);
    expect(loudOf(new Float32Array(10).fill(1))).toBe(1);
    expect(loudOf(new Float32Array(10).fill(0.03))).toBeGreaterThan(0.3);
    expect([...joinChunks([new Float32Array([1, 2]), new Float32Array([3])])]).toEqual([1, 2, 3]);
  });
});

describe("放進輸入框", () => {
  it("人名照詞表改，要看上下文的不動", () => {
    const g = parseGlossary("林曉方 = 林小芳、林小方\n阿土伯 = 土伯?");
    expect(fixSpoken("林小芳講太長，林小方那段也剪", g)).toBe("林曉方講太長，林曉方那段也剪");
    expect(fixSpoken("土伯那段", g)).toBe("土伯那段");
    expect(fixSpoken("", g)).toBe("");
  });

  it("AI 不能用時按鈕停用，但錄到一半還是按得到「說完了」", () => {
    expect(micOff({ phase: "idle" }, false)).toBe(false);
    expect(micOff({ phase: "idle" }, true)).toBe(true);
    expect(micOff({ phase: "recording", since: 0, levels: [] }, true)).toBe(false);
    expect(micOff({ phase: "working" }, true)).toBe(false);
    expect(micOff({ phase: "setup", step: {} as never }, false)).toBe(true);
  });

  it("接在打到一半的字後面", () => {
    expect(addSpoken("幫我", "剪短")).toBe("幫我剪短");
    expect(addSpoken("cut the", "intro")).toBe("cut the intro");
    expect(addSpoken("", "intro")).toBe("intro");
  });
});
