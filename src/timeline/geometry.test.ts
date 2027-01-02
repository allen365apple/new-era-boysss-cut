// 最後更新：2027-01-02 14:50（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：分軌最矮的高度改了，測試跟著同一個數字
import { describe, expect, it } from "vitest";
import type { Clip, Timeline } from "../tracks/model";
import { clipsIn, dividerAt, fadeDots, hitAt, joinNear, LANE_MIN_H, layoutRows, mainMinH, MIN_ROW_H, pullDivider, rowAt, seamBand, seamBox, snapBy, snapPoints, laneAt, laneBands, laneSizes, pullLane, seamYields, ZONE_GAP } from "./geometry";

const c = (id: string, inMs: number, outMs: number, startMs: number): Clip => ({ id, mediaId: "m", inMs, outMs, startMs });
/** 主軌 a 0–1000、b 1000–2000（相連）、d 3000–4000；第二軌 x 500–1500。0.1 px / ms → 每段 100 px。 */
const tl: Timeline = {
  autoJoin: false,
  tracks: [
    { id: "main", kind: "main", clips: [c("a", 0, 1000, 0), c("b", 5000, 6000, 1000), c("d", 7000, 8000, 3000)] },
    { id: "t", kind: "audio", clips: [c("x", 0, 1000, 500)] },
  ],
};
const PX = 0.1;
/** n 條分軌，都開著、一樣高。 */
const even = (n: number): number[] => Array.from({ length: n }, () => 1);
const { rows, zones } = layoutRows(tl.tracks, 200 + ZONE_GAP, {});
const at = (ms: number, y = 10, solo: string | null = null, t = tl) => {
  const h = hitAt(t, rows, ms, y, PX, solo);
  return [h.clip?.id ?? null, h.grip];
};

describe("主錄音有分軌", () => {
  it("每一條都要放得下：主軌最矮照條數算，放不下就往下長", () => {
    expect(mainMinH(even(0))).toBe(mainMinH(even(1)));
    expect(mainMinH(even(13))).toBe(13 * LANE_MIN_H + 3);
    const r = layoutRows(tl.tracks, 120, {}, mainMinH(even(13)));
    expect(r.rows[0].h).toBe(mainMinH(even(13)));
    expect(r.height).toBeGreaterThan(120);
  });
  it("拉分隔線不會把主軌壓得比分軌需要的還矮", () => {
    const from = layoutRows(tl.tracks, 500, {}, mainMinH(even(13))).rows;
    const { id, h } = pullDivider(from, 0, -1000, false, mainMinH(even(13)));
    expect(layoutRows(tl.tracks, 500, { [id]: h }, mainMinH(even(13))).rows[0].h).toBeGreaterThanOrEqual(mainMinH(even(13)));
  });
});

describe("layoutRows", () => {
  it("主軌吃剩下的高度，下面留一點空", () => {
    expect(rows).toEqual([{ id: "main", top: 0, h: 124 }, { id: "t", top: 124 + ZONE_GAP, h: 58 }]);
  });
  it("放不下就往下長；太小的高度會被夾住", () => {
    const r = layoutRows(tl.tracks, 60, { t: 5 });
    expect(r.rows[1].h).toBe(MIN_ROW_H);
    expect(r.height).toBeGreaterThan(60);
  });
  it("rowAt：上面 -1、下面是軌數", () => {
    expect([-1, 0, 123, 124, 130, 500].map((y) => rowAt(rows, y))).toEqual([-1, 0, 0, 1, 1, 2]);
  });
  it("兩區各佔一塊，中間一道縫：指著縫不是任何一條軌", () => {
    expect(zones).toEqual({ voice: { top: 0, h: 124 }, audio: { top: 130, h: 76 } });
    expect(hitAt(tl, rows, 600, 127, PX, null)).toMatchObject({ row: -1, track: null, clip: null, gap: null });
  });
  it("音軌全刪掉，音效那一塊還在，放得下名字和「＋」", () => {
    const only = layoutRows([tl.tracks[0]], 300, {});
    expect(only.zones.audio).toEqual({ top: only.rows[0].h + ZONE_GAP, h: MIN_ROW_H + 18 });
    expect(only.height).toBe(300);
  });
  it("拖素材時每一區下面多一格；新的軌長在格子裡，其他的一條都不動", () => {
    for (const box of [400, 120]) {
      const base = layoutRows(tl.tracks, box, {}, undefined, "new");
      const { voice, audio } = base.slots;
      expect([voice!.top, audio!.top]).toEqual([base.rows[0].h, base.rows[1].top + base.rows[1].h]);
      const v = layoutRows([tl.tracks[0], { id: "new", kind: "voice", clips: [] }, tl.tracks[1]], box, {}, undefined, "new");
      expect(v.rows).toEqual([base.rows[0], { id: "new", ...voice }, base.rows[1]]);
      const a = layoutRows([...tl.tracks, { id: "new", kind: "audio", clips: [] }], box, {}, undefined, "new");
      expect(a.rows).toEqual([...base.rows, { id: "new", ...audio }]);
      expect([v.height, a.height, v.slots.voice, a.slots.audio]).toEqual([base.height, base.height, undefined, undefined]);
    }
    // 一條音軌都沒有的時候也一樣
    const none = layoutRows([tl.tracks[0]], 300, {}, undefined, "new");
    expect(layoutRows([tl.tracks[0], { id: "new", kind: "audio", clips: [] }], 300, {}, undefined, "new").rows[1]).toEqual({ id: "new", ...none.slots.audio });
  });
});

describe("拉軌道的分隔線", () => {
  const four = [...tl.tracks, { id: "u", kind: "audio" as const, clips: [] }, { id: "v", kind: "audio" as const, clips: [] }];
  /** 拉完之後，那條分隔線跟主軌在哪裡。 */
  const pull = (inner: number, i: number, dy: number, tracks = four) => {
    const boxH = inner + ZONE_GAP;
    const from = layoutRows(tracks, boxH, {});
    const { id, h } = pullDivider(from.rows, i, dy, from.height > boxH);
    const to = layoutRows(tracks, boxH, { [id]: h }).rows;
    return { moved: to[i].top + to[i].h - from.rows[i].top - from.rows[i].h, h, main: to[0].h };
  };

  it("只有兩條軌中間才有，最後一條的下緣沒有", () => {
    expect([119, 120, 124, 128, 129, 188].map((y) => dividerAt(rows, y))).toEqual([null, 0, 0, 0, null, null]);
  });
  it("分隔線跟著滑鼠走，主軌讓出高度", () => {
    expect(pull(200, 0, -30, tl.tracks)).toEqual({ moved: -30, h: 88, main: 94 });
    expect(pull(200, 0, 20, tl.tracks)).toEqual({ moved: 20, h: 38, main: 144 });
    expect(pull(400, 1, -25)).toMatchObject({ moved: -25, h: 83 });
    expect(pull(400, 2, 10)).toMatchObject({ moved: 10, h: 48 });
  });
  it("拉過頭就停：下面那條有最矮，主軌也有最矮", () => {
    expect(pull(200, 0, 500, tl.tracks).h).toBe(MIN_ROW_H);
    expect(pull(200, 0, -500, tl.tracks).main).toBe(72);
  });
  it("軌道多到要捲：改上面那一條，分隔線照樣跟著走", () => {
    expect(pull(150, 1, 40)).toMatchObject({ moved: 40, h: 98, main: 72 });
    expect(pull(150, 0, -40)).toMatchObject({ moved: 0, main: 72 });
  });
});

describe("滑鼠指著什麼", () => {
  it("中間是片段，空白是空白", () => {
    expect(at(500)).toEqual(["a", null]);
    expect(hitAt(tl, rows, 2500, 10, PX, null).gap).toEqual({ startMs: 2000, endMs: 3000 });
    expect(at(500, 500)).toEqual([null, null]);
  });
  it("相連的地方：正中間拉接縫，旁邊拉各自的邊", () => {
    expect(at(1010)).toEqual(["a", "roll"]);
    expect(at(1060)).toEqual(["b", "head"]);
    expect(at(940)).toEqual(["a", "tail"]);
  });
  it("旁邊是空白：外面一點點也抓得到", () => {
    expect(at(2030)).toEqual(["b", "tail"]);
    expect(at(2970)).toEqual(["d", "head"]);
    expect(at(2100)).toEqual([null, null]);
  });
  it("淡化圓點只有單獨選著的那一段才有，而且在上面", () => {
    expect(at(1100, 10, "b")).toEqual(["b", "fadeIn"]);
    expect(at(1900, 10, "b")).toEqual(["b", "fadeOut"]);
    expect(at(1100, 10)).toEqual(["b", "head"]);
    expect(at(1100, 40, "b")).toEqual(["b", "head"]);
    expect(at(1100, 115, "b")).toEqual(["b", "head"]);
    // 圓點旁邊、靠片段邊緣的那幾格還是修剪
    expect(at(1040, 10, "b")).toEqual(["b", "head"]);
    expect(at(1960, 10, "b")).toEqual(["b", "tail"]);
    expect(fadeDots(c("z", 0, 300, 0), PX)).toBeNull();
  });
  it("鎖住的軌道抓不到邊", () => {
    const locked = { ...tl, tracks: [{ ...tl.tracks[0], locked: true }, tl.tracks[1]] };
    expect(at(1010, 10, null, locked)).toEqual(["b", null]);
  });
});

it("框選：碰到的都算，鎖住的不算", () => {
  expect(clipsIn(tl, rows, [1500, 900], [150, 5])).toEqual(["a", "b", "x"]);
  expect(clipsIn(tl, rows, [900, 1500], [135, 150])).toEqual(["x"]);
});

describe("磁吸", () => {
  const points = snapPoints(tl, (x) => x.id === "x", [1700]);
  it("片段的頭尾、開頭、播放線都能貼，正在動的不算", () => {
    expect(points).toEqual([0, 0, 1000, 1000, 1700, 2000, 3000, 4000]);
  });
  it("挑最近的；太遠就不貼", () => {
    expect(snapBy(points, [1690, 2950], 60)).toEqual({ by: 10, at: 1700 });
    expect(snapBy(points, [2500], 60)).toBeNull();
    expect(snapBy([], [5], 60)).toBeNull();
  });
});

describe("把交叉淡化拖到接點上", () => {
  /** p 0–1000、q 1000–2000、r 2000–3000 三段相連，s 從 4000 開始（前面有空白）。 */
  const row = { id: "main", kind: "main" as const, clips: [c("p", 0, 1000, 0), c("q", 2000, 3000, 1000), c("r", 4000, 5000, 2000), c("s", 6000, 7000, 4000)] };
  it("回離滑鼠最近的接點後面那一段", () => {
    expect(joinNear(row, 1100, 300)?.id).toBe("q");
    expect(joinNear(row, 1600, 600)?.id).toBe("r");
  });
  it("太遠就沒有", () => {
    expect(joinNear(row, 1400, 300)).toBeNull();
  });
  it("中間隔著空白的不算接點", () => {
    expect(joinNear(row, 4000, 300)).toBeNull();
    expect(joinNear(row, 3500, 2000)?.id).toBe("r");
  });
  it("放不上去的接點跳過，找下一個近的", () => {
    expect(joinNear(row, 1100, 2000, (_, b) => b.id !== "q")?.id).toBe("r");
    expect(joinNear(row, 1100, 300, (_, b) => b.id !== "q")).toBeNull();
  });
});

describe("交叉淡化的記號", () => {
  const len = () => 100_000;
  const [a, plain] = tl.tracks[0].clips;
  const own = (ms: number): Clip => ({ ...plain, xfade: { src: "m", out: a.outMs, in: plain.inMs, ms } });
  const b = own(200);
  const tl2: Timeline = { ...tl, tracks: [{ ...tl.tracks[0], clips: [a, b, tl.tracks[0].clips[2]] }, tl.tracks[1]] };
  const band = seamBand(rows[0].h);
  const y = rows[0].top + band.y + band.h / 2;
  const seam = (ms: number, yy = y, t = tl2, px = PX) => hitAt(t, rows, ms, yy, px, null, len).seam;
  it("自己加的 0.2 秒：畫在接縫正中間", () => {
    expect(seamBox(a, b, PX, len)).toEqual({ l: 90, r: 110 });
  });
  it("點中間是選它，點左右緣是拉長短", () => {
    expect(seam(1000)).toMatchObject({ left: { id: "a" }, right: { id: "b" }, edge: null });
    expect(seam(920)?.edge).toBe("l");
    expect(seam(1080)?.edge).toBe("r");
    expect(seam(870)?.edge).toBe("l");
    expect(seam(800)).toBeUndefined();
  });
  it("只在記號的高度裡算；上面還是抓得到接縫", () => {
    expect(seam(1000, rows[0].top + band.y - 2)).toBeUndefined();
    expect(at(1000, 10)[1]).not.toBeNull();
    // 從名字那一條底下一路蓋到片段的底：有分軌的片段每一條都蓋到
    expect(band).toEqual({ y: 16, h: rows[0].h - 19 });
    // 矮的軌道蓋下面六成
    expect(seamBand(24)).toEqual({ y: 7, h: 14 });
  });
  it("沒給來源長度（舊的呼叫方式）就不判", () => {
    expect(hitAt(tl2, rows, 1000, y, PX, null).seam).toBeUndefined();
  });
  it("沒加過的接點沒有記號，也點不到；加過的縮得再小都看得到", () => {
    expect(seamBox(a, plain, PX, len)).toBeNull();
    expect(seamBox(a, plain, 5, len)).toBeNull();
    expect(seam(1000, y, tl)).toBeUndefined();
    expect(seamBox(a, own(200), 0.02, len)).toEqual({ l: 14, r: 26 });
    expect(seamBox(a, own(0), PX, len)).toBeNull();
    expect(seamBox(a, own(600), PX, len)).toEqual({ l: 70, r: 130 });
  });
  it("兩段疊出來的交叉淡化也有記號：蓋在疊著的那一塊，一樣點得到、拉得動", () => {
    // a 0–1000、q 從 800 開始：疊 200 毫秒（80–100 px）
    const q = c("q", 5000, 6000, 800);
    expect(seamBox(a, q, PX, len)).toEqual({ l: 80, r: 100 });
    // 疊得很短也看得到：正中間 12 px
    expect(seamBox(a, c("q", 5000, 6000, 990), PX, len)).toEqual({ l: 93.5, r: 105.5 });
    const lapped: Timeline = { autoJoin: false, tracks: [{ id: "main", kind: "main", clips: [a, q] }, tl.tracks[1]] };
    expect(seam(900, y, lapped)).toMatchObject({ left: { id: "a" }, right: { id: "q" }, edge: null });
    expect(seam(805, y, lapped)?.edge).toBe("l");
    expect(seam(995, y, lapped)?.edge).toBe("r");
    expect(seam(700, y, lapped)).toBeUndefined();
    // 靜音的那一段不算
    expect(seamBox(a, { ...q, muted: true }, PX, len)).toBeNull();
  });
  it("只是切開的接點沒有記號", () => {
    expect(seamBox(c("p", 0, 1000, 0), c("q", 1000, 2000, 1000), PX, len)).toBeNull();
  });
});

describe("分軌的片段裡滑鼠在第幾條", () => {
  it("四條平分片段的高度（上面 1px、下面 2px 是片段外面的邊）", () => {
    // 列高 83 → 片段高 80，每條 20
    expect([1, 20.9, 21, 41, 61, 80.9].map((y) => laneAt(83, even(4), y))).toEqual([0, 0, 1, 2, 3, 3]);
    expect(laneBands(83, even(4))[2]).toEqual({ y: 41, h: 20 });
  });
  it("貼著上下邊緣算最近的那一條；沒有分軌、列太矮就沒有", () => {
    expect(laneAt(83, even(4), 0)).toBe(0);
    expect(laneAt(83, even(4), 82.5)).toBe(3);
    expect(laneAt(83, [], 10)).toBeNull();
    expect(laneAt(3, even(4), 1)).toBeNull();
  });
});

describe("分軌每一條的高度可以不一樣、麥克風可以整組收起來", () => {
  // 列高 203 → 片段高 200
  const hs = (sizes: number[], rowH = 203) => laneBands(rowH, sizes).map((b) => b.h);
  it("照比例分；加起來剛好是片段的高度，一條接一條沒有縫", () => {
    expect(hs([3, 1])).toEqual([150, 50]);
    const bands = laneBands(203, [5, 2, 2, 1, 1]);
    expect(bands.reduce((s, b) => s + b.h, 0)).toBeCloseTo(200);
    bands.slice(1).forEach((b, i) => expect(b.y).toBeCloseTo(bands[i].y + bands[i].h));
    expect(bands[0].y).toBe(1);
  });
  it("分到比最矮還矮的補到最矮，其餘的分剩下的；列太矮就平分", () => {
    expect(hs([100, 1, 1])).toEqual([200 - 2 * LANE_MIN_H, LANE_MIN_H, LANE_MIN_H]);
    expect(hs([100, 1, 1, 1], 43)).toEqual([10, 10, 10, 10]);
  });
  it("收起來：只剩混音一條，佔滿整個高度；滑鼠在哪裡都是混音", () => {
    const folded = laneSizes(["mix", "a", "b"], { mix: 90, a: 30, b: 40 }, true);
    expect(folded).toEqual([90, 0, 0]);
    expect(hs(folded)).toEqual([200, 0, 0]);
    expect([0, 100, 202].map((y) => laneAt(203, folded, y))).toEqual([0, 0, 0]);
    expect(mainMinH([1, ...Array.from({ length: 12 }, () => 0)])).toBe(mainMinH([]));
  });
  it("滑鼠在每一條的正中間，就是那一條", () => {
    for (const sizes of [[5, 2, 2, 1, 1], [1, 1, 3], [1, 4]]) laneBands(203, sizes).forEach((b, i) => expect(laneAt(203, sizes, b.y + b.h / 2)).toBe(i));
  });
  it("拉混音下面的線：混音變高，麥克風一起變矮；拉到大家都最矮就停", () => {
    expect(pullLane(203, even(4), 0, 30)).toEqual([80, 40, 40, 40]);
    expect(pullLane(203, even(4), 0, 500)).toEqual([200 - 3 * LANE_MIN_H, LANE_MIN_H, LANE_MIN_H, LANE_MIN_H]);
    const small = pullLane(203, even(4), 0, -500);
    expect(small[0]).toBe(LANE_MIN_H);
    expect(small[1]).toBeCloseTo((200 - LANE_MIN_H) / 3);
    expect(hs(small).reduce((s, v) => s + v, 0)).toBeCloseTo(200);
  });
  it("拉中間的線：上面的不動，下面的照原本的比例讓", () => {
    expect(pullLane(203, even(4), 1, 20)).toEqual([50, 70, 40, 40]);
    expect(pullLane(203, even(4), 2, -10)).toEqual([50, 50, 40, 60]);
  });
  it("最後一條下面沒有線可以拉；放不下時不動", () => {
    expect(pullLane(203, even(4), 3, 20)).toEqual([50, 50, 50, 50]);
    expect(pullLane(43, even(4), 0, 20)).toEqual([10, 10, 10, 10]);
  });
  it("記下來的高度照編號對回去；新加進來的拿其他條的平均", () => {
    expect(laneSizes(["mix", "a", "b"], undefined)).toEqual([1, 1, 1]);
    expect(laneSizes(["mix", "a", "b"], { mix: 90, a: 30, gone: 50 })).toEqual([90, 30, 60]);
  });
});

describe("拆開來修分軌時，寬的交叉淡化記號讓出位置", () => {
  const [a, b] = [c("p", 0, 3000, 0), c("q", 1000, 5000, 2000)];
  const yields = (ms: number, edge: "l" | "r" | null = null) => seamYields({ left: a, right: b, edge }, ms, 0.5, () => 9000);
  it("疊 1 秒、500px 寬：正中間和兩邊的把手是記號，其他讓給分軌", () => {
    expect(yields(2500)).toBe(false);
    expect(yields(2200)).toBe(true);
    expect(yields(2002, "l")).toBe(false);
  });
});
