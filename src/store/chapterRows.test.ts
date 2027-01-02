// 最後更新：2027-01-02 14:51（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：測放了配樂之後，章節清單跟時間軸對得上
import { describe, expect, it } from "vitest";
import type { ShownPart } from "../analysis/outline";
import type { Transcript } from "../analysis/types";
import { derive } from "../tracks/derive";
import { newTimeline, type Timeline } from "../tracks/model";
import { cutAt, placeMusic } from "../tracks/cues";
import * as ops from "../tracks/ops";
import { heardIn, sectionRuns, type Section } from "../tracks/sections";
import { chapterRows } from "./chapterRows";

const M = "m1";
const N = 60;
const END = N * 1000;
const words = Array.from({ length: N }, (_, i) => ({ id: i, segId: 0, startMs: i * 1000 + 50, endMs: i * 1000 + 800, text: "字", norm: "字", prob: 1 }));
const t: Transcript = { words, segments: [], vad: [], language: "zh", model: "", sentences: words.map((w) => ({ id: w.id, wordIds: [w.id], startMs: w.startMs, endMs: w.endMs, endsWithQuestion: false })), durationMs: END };
/** 每一章從第幾秒開始。 */
const FROM = [0, 7, 20, 41, 52];
const sections: Section[] = FROM.map((a, i) => ({ id: `s${i}`, startMs: a * 1000, endMs: (FROM[i + 1] ?? N) * 1000, color: i, title: `章${i}` }));
const parts = (painted: boolean): ShownPart[] => FROM.map((a, i) => ({ id: `s${i}`, title: `章${i}`, summary: "", from: a, to: (FROM[i + 1] ?? N) - 1, points: [], ...(painted ? { section: sections[i] } : {}) }));
const rowsOf = (tl: Timeline, painted = true) => chapterRows(parts(painted), derive(tl, M, END, words), t, painted ? sections : []);
const show = (tl: Timeline) => rowsOf(tl).map((r) => [r.part?.title ?? r.named?.name, r.at && [r.at.startMs / 1000, r.at.endMs / 1000], ...(r.of > 1 ? [`${r.nth}/${r.of}`] : [])]);
/** 把成品的 a 到 b 秒搬到 to。 */
const move = (tl: Timeline, a: number, b: number, to: number): Timeline => {
  let x = tl;
  for (const ms of [a, b, to]) x = ops.splitAt(x, ms, x.tracks[0].clips.map((c) => c.id));
  return ops.moveOnMain(x, x.tracks[0].clips.filter((c) => c.startMs >= a && c.startMs < b).map((c) => c.id), to);
};
const covers = (tl: Timeline, painted: boolean) => {
  const { outMs } = derive(tl, M, END, words);
  const list = rowsOf(tl, painted).flatMap((r) => (r.at ? [r.at] : []));
  expect(list[0]?.startMs).toBe(0);
  list.forEach((r, i) => expect(r.endMs).toBe(list[i + 1]?.startMs ?? outMs));
};

describe("章節清單", () => {
  it("沒動過：一章一行", () => expect(show(newTimeline(M, END))).toEqual([["章0", [0, 7]], ["章1", [7, 20]], ["章2", [20, 41]], ["章3", [41, 52]], ["章4", [52, 60]]]));

  it("搬進別章中間：那一章變成兩行，後半的時間還在", () => {
    expect(show(move(newTimeline(M, END), 52_000, 60_000, 14_000))).toEqual([["章0", [0, 7]], ["章1", [7, 14], "1/2"], ["章4", [14, 22]], ["章1", [22, 28], "2/2"], ["章2", [28, 49]], ["章3", [49, 60]]]);
  });

  it("整章剪掉：還列著、沒有時間，隔壁接起來", () => {
    expect(show(ops.cutRange(newTimeline(M, END), 7000, 20_000))).toEqual([["章0", [0, 7]], ["章1", null], ["章2", [7, 28]], ["章3", [28, 39]], ["章4", [39, 47]]]);
  });

  it("複製到最前面、取了名字的：自己一行", () => {
    const tl = ops.insertOnMain(newTimeline(M, END), [{ id: "x", startMs: 0, mediaId: M, inMs: 22_000, outMs: 25_000, name: "開頭精華" }], 0);
    expect(show(tl).slice(0, 3)).toEqual([["開頭精華", [0, 3]], ["章0", [3, 10]], ["章1", [10, 23]]]);
  });

  it("前面、中間放了配樂：時間和長度照內容算，剪掉的還是排在原本的位置", () => {
    const put = (tl: Timeline, kind: "opening" | "break", ms: number) => {
      const c = cutAt(tl, ms);
      return placeMusic(c.tl, kind, c.ms, { mediaId: "song", inMs: 0, outMs: 10_000, gainDb: 0, name: "配樂" }, { out: null, in: null }, "配樂");
    };
    const cut = ops.cutRange(newTimeline(M, END), 0, 7000);
    const tl = put(put(cut, "break", 20_000), "opening", 0);
    const d = derive(tl, M, END, words);
    const rows = rowsOf(tl);
    expect(rows.map((r) => r.part!.title)).toEqual(["章0", "章1", "章2", "章3", "章4"]);
    expect(rows[0].at).toBeNull();
    // 跟時間軸上的章節名條同一個開頭、同一個長度
    const runs = sectionRuns(d, sections);
    for (const r of rows.slice(1)) {
      const mine = runs.filter((x) => x.id === r.part!.id);
      expect([r.own!.startMs, r.heardMs]).toEqual([mine[0].startMs, heardIn(d, r.part!.section!)]);
    }
    expect(rows[1].own!.startMs).toBeGreaterThan(5000);
    covers(tl, true);
  });

  it("塗了顏色但沒有人講話的那一段：時間算給隔壁", () => {
    const quiet = [...sections.slice(0, 4), { ...sections[4], startMs: 55_000 }, { id: "q", startMs: 52_000, endMs: 55_000, color: 9, title: "" }];
    const mine = parts(true).map((p, i) => (i === 4 ? { ...p, section: quiet[4], from: 55 } : p));
    const rows = chapterRows(mine, derive(newTimeline(M, END), M, END, words), t, quiet);
    expect(rows.map((r) => r.at!.endMs / 1000)).toEqual([7, 20, 41, 55, 60]);
  });

  it("亂搬、亂剪、亂複製兩百次：加起來永遠是整集，沒有空隙也不重疊", () => {
    let seed = 7;
    const rnd = (n: number) => (seed = (seed * 48_271) % 2_147_483_647) % n;
    for (let round = 0; round < 40; round++) {
      let tl = newTimeline(M, END);
      if (round % 4 === 3) tl = ops.setAutoJoin(tl, false);
      for (let i = 0; i < 5; i++) {
        const { outMs } = derive(tl, M, END, words);
        const a = rnd(Math.max(1, outMs - 6000));
        const b = a + 600 + rnd(5000);
        const to = rnd(outMs);
        const kind = rnd(4);
        if (kind < 2) tl = to > a && to < b ? tl : move(tl, a, b, to);
        else if (kind === 2) tl = ops.cutRange(tl, a, b);
        else tl = ops.insertOnMain(tl, [{ id: `n${round}-${i}`, startMs: 0, mediaId: M, inMs: a, outMs: Math.min(END, b), ...(rnd(2) ? { name: "精華" } : {}) }], to);
        covers(tl, true);
        covers(tl, false);
      }
    }
  });
});
