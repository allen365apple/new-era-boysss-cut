// 最後更新：2027-01-02 20:25（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：測試：換電腦、外接硬碟、Windows 路徑、檔名編碼、同名不同檔都找得對
import { beforeEach, describe, expect, it, vi } from "vitest";

/** 假的電腦：哪裡有什麼檔、多長、幾聲道。 */
const disk = vi.hoisted(() => new Map<string, { ms: number; ch?: number }>());
vi.mock("../api", () => ({
  api: {
    pathsExist: async (list: string[]) => list.map((p) => disk.has(p)),
    mediaProbe: async (p: string) => {
      const x = disk.get(p);
      if (!x) throw new Error("讀不到");
      return { duration_ms: x.ms, audio: { channels: x.ch ?? 2 } };
    },
  },
}));
import { around, forget, lookFor, takeFiles, tries } from "./find";
import type { ForeignSource } from "./foreign";

const F = 1000 / 24;
const src = (id: string, path: string, durMs?: number): ForeignSource => ({ id, name: path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1), path, ...(durMs ? { durMs } : {}) });
const where = (r: Record<string, { path: string; off?: boolean }>) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v.off ? `${v.path} 長度不對` : v.path]));
beforeEach(() => {
  disk.clear();
  forget();
});

describe("找錄音", () => {
  it("先看原本的位置，再看每個資料夾底下、原本位置的最後幾層", () => {
    expect(tries(src("a", "/old/show/ep1/REC001.WAV"), ["/new/"])).toEqual(["/old/show/ep1/REC001.WAV", "/new/show/ep1/REC001.WAV", "/new/ep1/REC001.WAV", "/new/REC001.WAV"]);
    expect(tries({ id: "a", name: "a.wav" }, ["C:\\rec\\"])).toEqual(["C:\\rec\\a.wav"]);
    // Windows 匯出的，在 Mac 上找；資料夾結尾沒有斜線也行
    expect(tries(src("a", "D:\\show\\ep1\\a.wav"), ["/Volumes/disk"])).toContain("/Volumes/disk/ep1/a.wav");
    expect(around(["/x/第一集 分軌/混音.wav", "/x/t.drt"])).toEqual(["/x/第一集 分軌/", "/x/", "/"]);
  });

  it("換了電腦：時間軸檔旁邊就有，不用問", async () => {
    disk.set("/me/REC001.WAV", { ms: 60_000, ch: 6 });
    expect(await lookFor([src("a", "/someone/REC001.WAV", 60_000)], around(["/me/t.drt"]), F)).toEqual({ a: { path: "/me/REC001.WAV", ms: 60_000, channels: 6 } });
  });

  it("外接硬碟換了名字：指硬碟那一層，裡面幾層的都找到", async () => {
    const list = [src("a", "/Volumes/OLD/show/ep1/REC001.WAV"), src("b", "/Volumes/OLD/show/ep2/REC001.WAV")];
    disk.set("/Volumes/NEW/show/ep1/REC001.WAV", { ms: 1000 });
    disk.set("/Volumes/NEW/show/ep2/REC001.WAV", { ms: 2000 });
    expect(where(await lookFor(list, ["/Volumes/NEW"], F))).toEqual({ a: "/Volumes/NEW/show/ep1/REC001.WAV", b: "/Volumes/NEW/show/ep2/REC001.WAV" });
  });

  it("兩個資料夾各有一個同名的檔、現在只找到一個：不能都認成它", async () => {
    disk.set("/new/REC001.WAV", { ms: 1000 });
    expect(where(await lookFor([src("a", "/x/mic1/REC001.WAV"), src("b", "/x/mic2/REC001.WAV")], ["/new/"], F))).toEqual({ a: "/new/REC001.WAV" });
    // 同一個檔登記了兩次：都是它
    expect(where(await lookFor([src("a", "/x/REC001.WAV"), src("b", "/x/REC001.WAV")], ["/new/"], F))).toEqual({ a: "/new/REC001.WAV", b: "/new/REC001.WAV" });
  });

  it("檔名編碼不一樣（Mac 拆開存、Windows 合起來存）也找得到", async () => {
    disk.set("/new/ガイド.wav".normalize("NFC"), { ms: 1000 });
    expect(Object.keys(await lookFor([src("a", "/old/ガイド.wav".normalize("NFD"))], ["/new/"], F))).toEqual(["a"]);
  });

  it("同名但長度不一樣：標起來；別的資料夾有對的就用對的", async () => {
    const a = src("a", "/old/REC001.WAV", 60_000);
    disk.set("/old/REC001.WAV", { ms: 48_000 });
    const first = await lookFor([a], [], F);
    expect(where(first)).toEqual({ a: "/old/REC001.WAV 長度不對" });
    expect(where(await lookFor([a], ["/empty/"], F, first))).toEqual(where(first));
    // 那邊寫的長度只準到一格
    disk.set("/new/REC001.WAV", { ms: 60_030 });
    expect(where(await lookFor([a], ["/new/"], F, first))).toEqual({ a: "/new/REC001.WAV" });
  });

  it("只找到一部分：找到的先放著", async () => {
    disk.set("/new/REC002.WAV", { ms: 1000 });
    expect(where(await lookFor([src("a", "/old/REC001.WAV"), src("b", "/old/REC002.WAV")], ["/new/"], F))).toEqual({ b: "/new/REC002.WAV" });
  });
});

describe("自己選檔", () => {
  const [a, b] = [src("a", "/old/REC001.WAV", 60_000), src("b", "/old/REC002.WAV", 30_000)];

  it("選一個，旁邊其他缺的也一起找到", async () => {
    disk.set("/new/rec001.wav", { ms: 60_000 });
    disk.set("/new/REC002.WAV", { ms: 30_000 });
    const r = await takeFiles(["/new/rec001.wav"], [a, b], F, {}, "a");
    expect([where(r.found), r.unknown]).toEqual([{ a: "/new/rec001.wav", b: "/new/REC002.WAV" }, []]);
  });

  it("檔名改過、換了格式的也認；長度不一樣還是要講", async () => {
    disk.set("/new/改過名字.wav", { ms: 60_000 });
    disk.set("/new/REC002.mp3", { ms: 31_000 });
    expect(where((await takeFiles(["/new/改過名字.wav"], [a, b], F, {}, "a")).found)).toEqual({ a: "/new/改過名字.wav" });
    expect(where((await takeFiles(["/new/REC002.mp3"], [a, b], F, {}, "a")).found)).toEqual({ b: "/new/REC002.mp3 長度不對" });
  });

  it("一次選好幾個：對得上的各歸各的，對不上、打不開的講出來", async () => {
    disk.set("/new/REC002.WAV", { ms: 30_000 });
    disk.set("/new/別的.wav", { ms: 1000 });
    const r = await takeFiles(["/new/別的.wav", "/new/REC002.WAV", "/new/REC001.WAV"], [a, b], F, {}, "a");
    expect([where(r.found), r.unknown]).toEqual([{ b: "/new/REC002.WAV" }, ["別的.wav", "REC001.WAV"]]);
  });
});
