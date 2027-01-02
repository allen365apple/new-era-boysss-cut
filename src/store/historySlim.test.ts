// 最後更新：2027-01-02 18:43（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：加「退回舊版不會接錯」
// 復原紀錄變小再展開：要跟原本一模一樣，而且大小不能隨著片段數乘上步數長。
import { describe, expect, it } from "vitest";
import type { Clip, Timeline } from "../tracks/model";
import type { Patch } from "./edits";
import { pack, unpack, type History } from "./history";
import { fullHistory, slimHistory } from "./historySlim";

const M = "m1";
const clip = (i: number): Clip => ({ id: `c${i}`, mediaId: M, inMs: i * 1000, outMs: i * 1000 + 900, startMs: i * 900 });
const first: Timeline = {
  autoJoin: true,
  tracks: [
    { id: "main", kind: "main", clips: Array.from({ length: 300 }, (_, i) => clip(i)) },
    { id: "bed", kind: "audio", clips: [{ ...clip(900), mediaId: "song", xfade: { ms: 200 } } as unknown as Clip] },
  ],
};
/** 剪掉第 k 段的尾巴，後面往前移。 */
const trim = (t: Timeline, k: number, by = 100): Timeline => ({
  ...t,
  tracks: [{ ...t.tracks[0], clips: t.tracks[0].clips.map((c, i) => (i < k ? c : i === k ? { ...c, outMs: c.outMs - by } : { ...c, startMs: c.startMs - by })) }, ...t.tracks.slice(1)],
});
const change = (t: Timeline, main: (c: Clip[]) => Clip[]): Timeline => ({ ...t, tracks: [{ ...t.tracks[0], clips: main(t.tracks[0].clips) }, ...t.tracks.slice(1)] });
const snap = (timeline: Timeline | null) => ({ timeline, effects: [], markers: [], sections: [], sound: null, stems: null });
const chain = (list: (Timeline | null)[]): Patch[] => list.slice(1).map((t, i) => ({ label: `${i}`, mediaId: M, before: snap(list[i]), after: snap(t), follow: false }) as unknown as Patch);
/** 存進瀏覽器再讀出來。 */
const through = (h: History): History => fullHistory(structuredClone(slimHistory(h)));

describe("復原紀錄變小", () => {
  const states: (Timeline | null)[] = [null, first];
  const last = () => states[states.length - 1]!;
  for (let i = 0; i < 20; i++) states.push(trim(last(), 10 + i * 7));
  states.push(change(last(), (c) => c.filter((_, i) => i % 3)));
  states.push(change(last(), (c) => [...c.slice(5), { ...c[0], startMs: 9_999_999, gainDb: 3 }]));
  states.push({ ...last(), tracks: [...last().tracks, { id: "new", kind: "audio", clips: [] }] });
  states.push({ ...last(), tracks: last().tracks.map((x) => ({ ...x, muted: true })).reverse() });
  states.push(change(last(), (c) => c.map((x) => ({ ...x, startMs: x.startMs + 0.1 }))));
  states.push(change(last(), (c) => c.map((x) => ({ ...x, gainDb: undefined }))));
  states.push({ autoJoin: false, tracks: [] });
  states.push(first);
  const all = chain(states);

  it("每一種改法展開後都跟原本一樣，共用的還是同一個", () => {
    const h = pack(M, { past: all, future: [] });
    const back = through(h);
    expect(back).toEqual(h);
    // 連欄位順序、寫成 undefined 的都一樣
    expect(JSON.stringify(back.pool) === JSON.stringify(h.pool)).toBe(true);
    const line = back.past.map((i) => back.pool[i]);
    for (let i = 1; i < line.length; i++) expect(line[i].before.timeline).toBe(line[i - 1].after.timeline);
  });

  it("退到一半、後面在重做裡，也一樣；太多步只留最近的時候，最早那步接得起來", () => {
    const h = pack(M, { past: all.slice(0, 9), future: all.slice(9).reverse() });
    expect(through(h)).toEqual(h);
    const long: Timeline[] = [first];
    for (let i = 0; i < 90; i++) long.push(trim(long[i], i));
    for (const n of [60, 61, 90]) {
      const x = pack(M, { past: chain(long.slice(0, n + 1)), future: [] });
      expect(through(x)).toEqual(x);
    }
  });

  it("多剪一刀只多一點點：不會每一步都存整條時間軸", () => {
    const long: Timeline[] = [first];
    for (let i = 0; i < 60; i++) long.push(trim(long[i], i * 4));
    const size = (n: number) => JSON.stringify(slimHistory(pack(M, { past: chain(long.slice(0, n + 1)), future: [] }))).length;
    expect((size(60) - size(1)) / 59).toBeLessThan(size(1) / 30);
  });

  it("退回舊版：舊版看得出這份不能用，不會把編號當成時間軸接回去", () => {
    // 全部退完的時候最危險：第一步之前還沒有時間軸，跟專案檔對得上，後面的都在「重做」裡
    const h = pack(M, { past: [], future: [...all].reverse() });
    const kept = structuredClone(slimHistory(h));
    // 這裡的 unpack 沒有先展開，就是舊版讀到它的樣子
    expect(unpack(kept as unknown as History, [snap(null)])).toBeNull();
    expect(unpack(fullHistory(kept), [snap(null)])?.future).toHaveLength(all.length);
  });

  it("以前存的（還沒變小）原樣讀得回來", () => {
    const h = pack(M, { past: all, future: [] });
    expect(fullHistory(h)).toBe(h);
  });
});
