// 最後更新：2027-01-02 16:28（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：新增：每段小重點最多 3 個
import { describe, expect, it } from "vitest";
import type { Section } from "../tracks/sections";
import { applySections, basisOf, capParts, capPoints, cutRangeOf, normalizeOutline, numberedLines, outlinePrompt, PARTS_MAX, POINTS_MAX, saysHowMany, sentenceBlocks, sentenceText, transcriptKey } from "./outline";
import type { Transcript } from "./types";

/** 第 i 句：i×10 秒開始、講 8 秒（中間停 2 秒），兩個字。 */
const tr = (n: number, gap = 2000): Transcript => {
  const len = 10_000 - gap;
  const words = Array.from({ length: n * 2 }, (_, i) => ({ id: i, startMs: Math.floor(i / 2) * 10_000 + (i % 2) * (len / 2), endMs: Math.floor(i / 2) * 10_000 + (i % 2) * (len / 2) + len / 2, text: i % 2 ? "乙" : "甲", prob: 1 }));
  const sentences = Array.from({ length: n }, (_, i) => ({ id: i, wordIds: [i * 2, i * 2 + 1], startMs: i * 10_000, endMs: i * 10_000 + len, endsWithQuestion: false }));
  return { words, sentences, vad: [], durationMs: n * 10_000 + 5000, language: "zh", model: "" } as unknown as Transcript;
};
const T = tr(20);
const part = (from: unknown, points: unknown[] = [], title = `段${String(from)}`) => ({ title, summary: "", from, points });
const point = (from: unknown, chat = false, title = `點${String(from)}`) => ({ title, chat, from });
/** 每一塊的 [from, to]。 */
const shape = (raw: unknown) => normalizeOutline(raw, T)?.parts.map((p) => [p.from, p.to, p.points.map((x) => [x.from, x.to])]);

describe("normalizeOutline", () => {
  it("每一塊的結尾由下一塊的開頭推出來，整集蓋滿", () => {
    expect(shape({ parts: [part(0, [point(0), point(4)]), part(10, [point(10), point(15)])] })).toEqual([
      [0, 9, [[0, 3], [4, 9]]],
      [10, 19, [[10, 14], [15, 19]]],
    ]);
  });

  it("順序亂的排好、超出範圍與重複的丟掉、第一段補到開頭", () => {
    expect(shape({ parts: [part(12, [point(12)]), part(3, [point(3), point(3), point(99), point(-1), point("7")]), part(12), part(20)] })).toEqual([
      [0, 11, [[0, 11]]],
      [12, 19, [[12, 19]]],
    ]);
  });

  it("小重點掛錯段：歸給實際包含它的那一段", () => {
    expect(shape({ parts: [part(0, [point(0), point(12)]), part(10, [point(10)])] })).toEqual([
      [0, 9, [[0, 9]]],
      [10, 19, [[10, 11], [12, 19]]],
    ]);
  });

  it("沒有小重點就用整段當一個", () => {
    const o = normalizeOutline({ parts: [part(0, [], "試音")] }, T);
    expect(o?.parts[0].points).toEqual([{ id: "s0", title: "試音", chat: false, from: 0, to: 19 }]);
  });

  it("沒有可用的內容 → null", () => {
    for (const raw of [null, {}, { parts: [] }, { parts: "x" }, { parts: [part("a"), null, 3, part(1, [], " ")] }]) expect(normalizeOutline(raw, T)).toBeNull();
  });
});

describe("要剪的範圍", () => {
  it("中間一塊：前後兩句各留 0.25 秒，那一塊兩邊的停頓一起剪", () => {
    // 第 2 句 28 秒講完，第 6 句 60 秒開始
    expect(cutRangeOf(T, 3, 5)).toEqual({ startMs: 28_250, endMs: 59_750 });
  });

  it("停頓很短時各留一半，不會吃到隔壁的字", () => {
    const t = tr(20, 200);
    expect(cutRangeOf(t, 3, 5)).toEqual({ startMs: 29_900, endMs: 59_900 });
  });

  it("第一塊從檔案開頭剪、最後一塊剪到檔案結尾", () => {
    expect(cutRangeOf(T, 0, 1)).toEqual({ startMs: 0, endMs: 19_750 });
    expect(cutRangeOf(T, 18, 19)).toEqual({ startMs: 178_250, endMs: 205_000 });
  });
});

describe("給 AI 的逐字稿", () => {
  it("一行一句、行首是編號，每半分鐘標一次時間", () => {
    expect(numberedLines(T, 0, 3)).toBe("[0:00]\n0 甲乙\n1 甲乙\n2 甲乙\n[0:30]\n3 甲乙");
    expect(sentenceText(T, 99)).toBe("");
  });

  it("提示詞帶編號範圍與語言", () => {
    const p = outlinePrompt(T, "用繁體中文書寫。");
    expect(p).toContain("0 到 19");
    expect(p).toContain("用繁體中文書寫。");
  });

  it("改錯字不影響、換一份逐字稿會變", () => {
    expect(transcriptKey({ ...T, words: T.words.map((w) => ({ ...w, text: "丙" })) })).toBe(transcriptKey(T));
    expect(transcriptKey(tr(19))).not.toBe(transcriptKey(T));
  });
});

const sec = (id: string, a: number, b: number, title = ""): Section => ({ id, startMs: a * 1000, endMs: b * 1000, color: 0, title });

describe("使用者塗的章節", () => {
  /** 秒；一句 10 秒。 */
  const AI = normalizeOutline({ parts: [part(0, [point(0), point(4)]), part(10, [point(10), point(15)])] }, T)!;
  const view = (list: Section[], o: typeof AI | null = AI) => applySections(o, list, T).map((p) => [p.title, p.from, p.to, p.points.map((x) => [x.title, x.from, x.to])]);

  it("一句話過半在裡面就算它的；一句都沒有的不列", () => {
    expect(sentenceBlocks([sec("a", 0, 35), sec("b", 35, 38), sec("c", 38, 100)], T).map((b) => [b.section.id, b.from, b.to])).toEqual([["a", 0, 3], ["c", 4, 9]]);
    // 第 3 句是 30–38 秒，中點 34：33 秒切就歸後面
    expect(sentenceBlocks([sec("a", 0, 33), sec("b", 33, 60)], T).map((b) => [b.from, b.to])).toEqual([[0, 2], [3, 5]]);
  });

  it("沒塗就照 AI 的；沒有 AI 也列得出來", () => {
    expect(applySections(AI, [], T)).toBe(AI.parts);
    expect(view([sec("a", 0, 60, "自介"), sec("b", 60, 200)], null)).toEqual([["自介", 0, 5, []], ["", 6, 19, []]]);
  });

  it("名字用自己取的，沒取借 AI 的；小重點裁到邊界", () => {
    expect(view([sec("a", 0, 60, "自介"), sec("b", 60, 200)])).toEqual([
      ["自介", 0, 5, [["點0", 0, 3], ["點4", 4, 5]]],
      ["段10", 6, 19, [["點4", 6, 9], ["點10", 10, 14], ["點15", 15, 19]]],
    ]);
  });

  it("還沒塗的地方照 AI 的，只裁到邊界", () => {
    expect(view([sec("a", 50, 120, "中間")]).map((x) => x.slice(0, 3))).toEqual([["段0", 0, 4], ["中間", 5, 11], ["段10", 12, 19]]);
    // 每一塊的編號都不一樣，畫面才不會弄混
    const ids = applySections(AI, [sec("a", 30, 60)], T).map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("只是一大段裡的一小塊：借小重點的名字，不借整段的", () => {
    expect(view([sec("a", 0, 40)])[0].slice(0, 3)).toEqual(["點0", 0, 3]);
  });

  it("邊界變了才要重新分析，改名字不用", () => {
    expect(basisOf([], T)).toBeUndefined();
    expect(basisOf([sec("a", 0, 60)], T)).toBe(basisOf([sec("b", 0, 61, "自介")], T));
    expect(basisOf([sec("a", 0, 60)], T)).not.toBe(basisOf([sec("a", 0, 80)], T));
    expect(normalizeOutline({ parts: [part(0)] }, T, { basis: "0-5" })?.basis).toBe("0-5");
  });

  it("提示詞：定好的段落寫明編號，有名字的照抄", () => {
    const p = outlinePrompt(T, "", [sec("a", 0, 60, "自介"), sec("b", 60, 120)]);
    expect(p).toContain("- 第 0 到 5 句：名字是「自介」，title 照抄\n- 第 6 到 11 句：還沒有名字，由你取");
    expect(outlinePrompt(T)).not.toContain("已經把下面這幾段定好了");
  });
});

describe("交代 AI 的話", () => {
  const now = [
    { title: "自介", from: 0, to: 5 },
    { title: "", from: 6, to: 11 },
    { title: "收尾", from: 12, to: 19 },
  ];

  it("已經有章節：列出現在的每一段（從 1 編號）和他的話，不再說邊界不能動", () => {
    const p = outlinePrompt(T, "", [sec("a", 0, 60, "自介")], { note: "  第 2、3 段合成一段  ", parts: now });
    expect(p).toContain("1. 第 0 到 5 句（0:00 起）：「自介」\n2. 第 6 到 11 句（1:00 起）：還沒有名字\n3. 第 12 到 19 句（2:00 起）：「收尾」");
    expect(p).toContain("<<<\n第 2、3 段合成一段\n>>>");
    expect(p).not.toContain("不要合併、不要拆開");
    expect(p).not.toContain("把整集從頭到尾照話題分成幾個大段");
    // 逐字稿很長，最後再提醒一次
    expect(p.trimEnd().endsWith("記得照剪輯的人交代的那段話去分。）")).toBe(true);
  });

  it("還沒有章節：照平常的分法，另外附上他的話", () => {
    const p = outlinePrompt(T, "", [], { note: "來賓叫小明", parts: [] });
    expect(p).toContain("把整集從頭到尾照話題分成幾個大段");
    expect(p).toContain("<<<\n來賓叫小明\n>>>");
    expect(p).not.toContain("已經分好大段了");
  });

  it("沒填就跟原本一模一樣；太長的截掉", () => {
    expect(outlinePrompt(T, "", [sec("a", 0, 60)], { note: "   ", parts: now })).toBe(outlinePrompt(T, "", [sec("a", 0, 60)]));
    const long = outlinePrompt(T, "", [], { note: "啊".repeat(5000), parts: now });
    expect(long.split("啊").length - 1).toBe(1000);
  });
});

describe("最多 8 段", () => {
  const made = (froms: number[], t = T) => normalizeOutline({ parts: froms.map((f) => part(f, [point(f)])) }, t)!;
  const spans = (o: ReturnType<typeof made>) => o.parts.map((p) => [p.title, p.from, p.to]);

  it("8 段以內原樣，不會硬湊", () => {
    for (const froms of [[0], [0, 5, 9], [0, 2, 4, 6, 8, 10, 12, 14]]) expect(spans(capParts(made(froms), T))).toEqual(spans(made(froms)));
  });

  it("多的從最短的併起：併進旁邊比較短的，名字用比較長的，小重點都留著", () => {
    const o = capParts(made([0, 5, 6, 9, 15]), T, 3);
    // 5（1 句）併進右邊的 6，再跟左邊的 0 併成一段
    expect(spans(o)).toEqual([["段0", 0, 8], ["段9", 9, 14], ["段15", 15, 19]]);
    expect(o.parts[0].points.map((x) => [x.title, x.from, x.to])).toEqual([["點0", 0, 4], ["點5", 5, 5], ["點6", 6, 8]]);
  });

  it("AI 分得再碎也只剩 8 段，還是蓋滿整集、互不重疊", () => {
    const o = capParts(made(Array.from({ length: 20 }, (_, i) => i)), T);
    expect(o.parts).toHaveLength(PARTS_MAX);
    expect(o.parts[0].from).toBe(0);
    expect(o.parts[7].to).toBe(19);
    o.parts.slice(1).forEach((p, i) => expect(p.from).toBe(o.parts[i].to + 1));
    expect(o.parts.flatMap((p) => p.points)).toHaveLength(20);
  });

  it("提示詞：再長也說最多 8 個；已經塗好幾段的，只剩下的額度", () => {
    expect(outlinePrompt(tr(900))).toContain("最多 8 個。話題沒有那麼多就少分");
    expect(outlinePrompt(T)).toContain("最多 4 個。");
    expect(outlinePrompt(T, "", [sec("a", 0, 60), sec("b", 60, 120)])).toContain("加起來最多 6 個；");
  });

  it("交代裡講了要幾段才聽他的", () => {
    for (const s of ["分成 12 段", "拆十章", "要 10 個大段"]) expect(saysHowMany(s)).toBe(true);
    for (const s of ["", "來賓叫小明", "標題輕鬆一點"]) expect(saysHowMany(s)).toBe(false);
  });
});

describe("每段小重點最多 3 個", () => {
  const points = (list: [number, boolean?][]) => normalizeOutline({ parts: [part(0, list.map(([f, chat]) => point(f, chat)))] }, T)!.parts[0].points;
  const brief = (list: ReturnType<typeof points>) => list.map((x) => [x.title, x.from, x.to, x.chat]);

  it("3 個以內原樣", () => {
    const p = points([[0], [5], [9, true]]);
    expect(capPoints(p, T)).toEqual(p);
  });

  it("多的先併相鄰同一種的，最短的先；長的閒聊留得住", () => {
    expect(brief(capPoints(points([[0], [6], [8], [9, true], [13]]), T))).toEqual([
      ["點0", 0, 8, false],
      ["點9", 9, 12, true],
      ["點13", 13, 19, false],
    ]);
  });

  it("閒聊跟正題輪流來、非併不可：併完算正題，名字用正題的", () => {
    const o = capPoints(points([[0], [6, true], [7], [15, true]]), T);
    expect(o).toHaveLength(POINTS_MAX);
    expect(brief(o)[0]).toEqual(["點0", 0, 6, false]);
    o.slice(1).forEach((x, i) => expect(x.from).toBe(o[i].to + 1));
    expect(o[2].to).toBe(19);
  });

  it("提示詞三種分法都說最多 3 個", () => {
    const now = [{ title: "自介", from: 0, to: 19 }];
    for (const p of [outlinePrompt(T), outlinePrompt(T, "", [sec("a", 0, 60)]), outlinePrompt(T, "", [], { note: "拆開", parts: now })]) {
      expect(p).toContain("1 到 3 個小重點，最多 3 個");
      expect(p).not.toContain("2 到 8 個小重點");
    }
  });
});
