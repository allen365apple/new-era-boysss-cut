// 最後更新：2027-01-02 06:50（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：加「要你看一眼」寫法的測試（不再說標題和簡介沒寫）
import { describe, expect, it } from "vitest";
import type { Keep } from "../tracks/derive";
import type { Cue } from "./captions";
import type { OutlinePart } from "./outline";
import {
  assemble,
  chapterHints,
  chapterLines,
  chapterText,
  episodeFromName,
  namesUsed,
  sanitizeChapterTitles,
  isEpisode,
  sanitizeOutput,
  START_ID,
  teaserWords,
  CHAPTERS_AS_IS,
  polishedLines,
  titledHints,
  withEpisode,
  cjkNumber,
  composeDescription,
  EMPTY_META,
  episodeLabel,
  GENERIC_PACK,
  hintTimes,
  landHints,
  markerTime,
  normalizeShownotes,
  PACK_FORMAT,
  parsePack,
  parseTime,
  sanitizeShownotes,
  shownotesPrompt,
  teaserAtStart,
  timedTranscript,
  type Draft,
  type Pack,
} from "./shownotes";
import type { Transcript, Word } from "./types";

const cue = (startMs: number, endMs: number, text: string): Cue => ({ index: 0, startMs, endMs, text });
const keep = (id: number, srcStartMs: number, srcEndMs: number, outStartMs: number): Keep => ({ id, clipId: `c${id}`, srcStartMs, srcEndMs, outStartMs, outEndMs: outStartMs + srcEndMs - srcStartMs });

/** 每句一個字、每句 1 秒，第 i 句在來源的 i 秒。 */
function transcript(n: number): Transcript {
  const words: Word[] = Array.from({ length: n }, (_, i) => ({ id: i, segId: 0, text: `句${i}`, norm: `句${i}`, startMs: i * 1000, endMs: i * 1000 + 900, prob: 1 }));
  return { words, segments: [], sentences: words.map((w) => ({ id: w.id, wordIds: [w.id], startMs: w.startMs, endMs: w.endMs, endsWithQuestion: false })), vad: [], durationMs: n * 1000, language: "zh", model: "" };
}

const part = (id: string, from: number, to: number, title = id, points: OutlinePart["points"] = []): OutlinePart => ({ id, title, summary: "", from, to, points });

const draft = (over: Partial<Draft> = {}): Draft => ({
  titles: [{ label: "直述", text: "EP5 山海之間的夜班" }],
  intro: "阿土伯聊夜班。",
  chapters: [
    { time: "00:00", title: "開場" },
    { time: "00:31", title: "夜班的規矩" },
  ],
  mentions: [],
  sponsor: "",
  igBody: "夜班的事。",
  hashtags: ["#夜班"],
  coverMain: "夜班",
  coverSub: "山海之間",
  confirmations: [],
  ...over,
});

const pack = (over: Partial<Pack> = {}): Pack => ({ ...GENERIC_PACK, rules: "標題要短。", ...over });

describe("時間寫法", () => {
  it("一小時內 MM:SS，破一小時 HH:MM:SS", () => {
    expect(markerTime(0)).toBe("00:00");
    expect(markerTime(740.9)).toBe("12:20");
    expect(markerTime(3820)).toBe("01:03:40");
  });
  it("讀得回來，亂寫的不收", () => {
    expect(parseTime("12:20")).toBe(740);
    expect(parseTime("[01:03:40]")).toBe(3820);
    expect(parseTime("63:00")).toBe(3780);
    expect(parseTime("12:75")).toBeNull();
    expect(parseTime("大約十分鐘")).toBeNull();
  });
});

describe("timedTranscript", () => {
  it("第一句一定有標記；超過 20 秒一定另起一行；10 秒以上遇到停頓才另起", () => {
    const cues = [cue(0, 4000, "甲"), cue(4000, 9000, "乙"), cue(9000, 12000, "丙"), cue(13000, 15000, "丁"), cue(15000, 34000, "戊"), cue(34000, 36000, "己")];
    const r = timedTranscript(cues);
    // 丁：離上一個標記 13 秒、前面停了 1 秒 → 另起；己：離丁 21 秒 → 一定另起
    expect(r.marks).toEqual([0, 13, 34]);
    expect(r.text.split("\n").slice(2)).toEqual(["[00:00]甲乙丙", "[00:13]丁戊", "[00:34]己"]);
    expect(r.totalSec).toBe(36);
  });
  it("章節起點一定另起一行，落在一則字幕中間就用那一則的開頭", () => {
    const cues = [cue(0, 3000, "甲"), cue(3000, 6000, "乙"), cue(6000, 9000, "丙")];
    const r = timedTranscript(cues, [4500, 6000]);
    expect(r.marks).toEqual([0, 3, 6]);
    expect(r.forced).toEqual([3, 6]);
  });
  it("排在最後一句後面的章節起點算在最後一行；沒有字幕就什麼都沒有", () => {
    expect(timedTranscript([cue(0, 2000, "甲")], [9000]).forced).toEqual([0]);
    expect(timedTranscript([], [1000])).toEqual({ text: "", marks: [], totalSec: 0, forced: [] });
  });
});

describe("teaserAtStart", () => {
  it("開頭那段的來源後面又出現一次 = 剪進來的精華", () => {
    const keeps = [keep(0, 50_000, 58_000, 0), keep(1, 0, 60_000, 8_000)];
    expect(teaserAtStart(keeps)).toEqual({ endMs: 8_000 });
  });
  it("精華是好幾小段接起來的，一路算到最後一段", () => {
    const keeps = [keep(0, 50_000, 54_000, 0), keep(1, 80_000, 85_000, 4_000), keep(2, 0, 100_000, 9_000)];
    expect(teaserAtStart(keeps)).toEqual({ endMs: 9_000 });
  });
  it("照順序剪的沒有精華", () => {
    expect(teaserAtStart([keep(0, 0, 10_000, 0), keep(1, 20_000, 30_000, 10_000)])).toBeNull();
    expect(teaserAtStart([])).toBeNull();
  });
});

describe("chapterHints", () => {
  const t = transcript(60);
  it("換成成品時間：前面剪掉 10 秒，後面的章節就早 10 秒", () => {
    const keeps = [keep(0, 0, 10_000, 0), keep(1, 20_000, 60_000, 10_000)];
    const hints = chapterHints([part("a", 0, 9), part("b", 20, 39), part("c", 40, 59)], t, keeps);
    expect(hints.map((h) => h.ms)).toEqual([0, 10_000, 30_000]);
  });
  it("整段被剪掉的不列；開頭被剪掉一點的，從第一句留下來的算", () => {
    const keeps = [keep(0, 0, 10_000, 0), keep(1, 25_000, 60_000, 10_000)];
    const hints = chapterHints([part("a", 0, 9), part("gone", 10, 19), part("b", 20, 59)], t, keeps);
    expect(hints.map((h) => h.title)).toEqual(["a", "b"]);
    expect(hints[1].ms).toBe(10_000);
  });
  it("精華裡的那一份不算，章節指的是正片裡的位置", () => {
    // 第 40–44 句複製到最前面當精華，正片從 5 秒開始
    const keeps = [keep(0, 40_000, 45_000, 0), keep(1, 0, 60_000, 5_000)];
    const hints = chapterHints([part("a", 0, 39), part("b", 40, 59)], t, keeps);
    expect(hints.map((h) => h.ms)).toEqual([5_000, 45_000]);
  });
  it("小重點一起換；閒聊的不列", () => {
    const keeps = [keep(0, 0, 60_000, 0)];
    const hints = chapterHints([part("a", 0, 59, "a", [{ id: "p1", title: "正題", chat: false, from: 5, to: 9 }, { id: "p2", title: "試音", chat: true, from: 0, to: 4 }])], t, keeps);
    expect(hints[0].points).toEqual([{ ms: 5_000, title: "正題" }]);
  });
});

describe("shownotesPrompt", () => {
  const timed = timedTranscript([cue(0, 3000, "大家好")]);
  it("規則、補充資料、逐字稿都在；沒填的寫沒有提供", () => {
    const p = shownotesPrompt({ pack: pack(), meta: { ...EMPTY_META, episodeNo: "5" }, timed });
    expect(p).toContain("標題要短。");
    expect(p).toContain("- 集數：5");
    expect(p).toContain("- 來賓（含頭銜、社群帳號）：（沒有提供）");
    expect(p).toContain("[00:00]大家好");
    expect(p).not.toContain("開頭判斷");
    expect(p).not.toContain("剪輯時分好的章節");
  });
  it("「要你看一眼」怎麼寫：用規則包的格式也帶得到", () => {
    for (const spec of ["", "# 我們的格式"]) {
      const p = shownotesPrompt({ pack: pack({ spec }), meta: EMPTY_META, timed });
      expect(p).toContain("不要說它們「沒寫」");
      expect(p).toContain("是他決定不填，不用提醒");
    }
  });
  it("規則包自己有輸出要求就用它的；開頭判斷照規則包取的名字", () => {
    const p = shownotesPrompt({ pack: pack({ spec: "# 我們的格式", teaser: "精華", plain: "開頭" }), meta: EMPTY_META, timed, teaser: true });
    expect(p).toContain("# 我們的格式");
    expect(p).not.toContain("只回一個 JSON 物件");
    expect(p).toContain("第一條章節（00:00）的 title 請寫「精華」");
  });
  it("剪輯時分好的章節連同小重點一起給", () => {
    const p = shownotesPrompt({ pack: pack(), meta: EMPTY_META, timed, hints: [{ id: "a", ms: 65_000, title: "大橋頭", summary: "夜班的規矩", points: [{ ms: 90_000, title: "交班" }] }] });
    expect(p).toContain("- [01:05] 大橋頭：夜班的規矩");
    expect(p).toContain("  - [01:30] 交班");
    expect(p).toContain("一段對一條，不多不少");
    expect(p).not.toContain("這一份是參考，不是規定");
  });
  it("章節太多才請 AI 合併成 8 條左右", () => {
    const hints = Array.from({ length: CHAPTERS_AS_IS + 1 }, (_, i) => ({ id: `c${i}`, ms: i * 60_000, title: `第 ${i} 段`, summary: "", points: [] }));
    const p = shownotesPrompt({ pack: pack(), meta: EMPTY_META, timed, hints });
    expect(p).toContain("這一份是參考，不是規定");
    expect(p).toContain("8 條左右");
    expect(shownotesPrompt({ pack: pack(), meta: EMPTY_META, timed, hints: hints.slice(1) })).toContain("一段對一條，不多不少");
  });
});

describe("landHints", () => {
  it("章節落在一則字幕中間時，給 AI 的時間改成逐字稿上真正的那個標記", () => {
    const hints = [{ id: "a", ms: 4500, title: "甲", summary: "", points: [{ ms: 6200, title: "子" }] }];
    const timed = timedTranscript([cue(0, 3000, "一"), cue(3000, 6000, "二"), cue(6000, 9000, "三")], hintTimes(hints));
    const landed = landHints(hints, timed.forced);
    expect(landed[0].ms).toBe(3000);
    expect(landed[0].points[0].ms).toBe(6000);
    expect(shownotesPrompt({ pack: pack(), meta: EMPTY_META, timed, hints: landed })).toContain("- [00:03] 甲");
  });
  it("數量對不上就原樣還回去", () => {
    const hints = [{ id: "a", ms: 4500, title: "甲", summary: "", points: [] }];
    expect(landHints(hints, [])).toEqual(hints);
  });
});

describe("重寫", () => {
  const timed = timedTranscript([cue(0, 3000, "大家好")]);
  const old = assemble(draft({ titles: [{ label: "直述", text: "標題一" }, { label: "提問", text: "標題二" }] }), EMPTY_META, pack({ descTail: "固定尾段" }), [0, 30]);
  it("上一版的標題（標出挑的那個）、簡介、章節、貼文主體都給 AI，固定段落不給", () => {
    const p = shownotesPrompt({ pack: pack(), meta: EMPTY_META, timed, feedback: "用第二個標題做封面", previous: { result: old, picked: 1 } });
    expect(p).toContain("以這一版為底，照修改意見去改");
    expect(p).toContain("1. 標題一（直述）");
    expect(p).toContain("2. ★ 標題二（提問）");
    expect(p).toContain("阿土伯聊夜班。");
    expect(p).toContain("00:30 夜班的規矩");
    expect(p).toContain("夜班的事。");
    expect(p).not.toContain("固定尾段");
  });
  it("沒寫修改意見就是重新寫一版", () => {
    expect(shownotesPrompt({ pack: pack(), meta: EMPTY_META, timed, previous: { result: old, picked: 0 } })).toContain("請重新寫一版");
  });
  it("第一次寫沒有上一版", () => {
    expect(shownotesPrompt({ pack: pack(), meta: EMPTY_META, timed })).not.toContain("上一版");
  });
});

describe("normalizeShownotes", () => {
  it("沒有標題或簡介就不算數", () => {
    expect(normalizeShownotes({ titles: [], intro: "有" })).toBeNull();
    expect(normalizeShownotes({ titles: [{ label: "a", text: "b" }], intro: " " })).toBeNull();
    expect(normalizeShownotes("不是物件")).toBeNull();
  });
  it("壞掉的條目略過；hashtag 補 #、去重；簡介不換行", () => {
    const d = normalizeShownotes({
      titles: [{ label: "直述", text: " 標題一 " }, { label: "空的", text: "" }, "亂"],
      intro: "第一行\n第二行",
      chapters: [{ time: "00:00", title: "開場" }, { time: "01:00" }],
      mentions: [{ name: "一本書", url: "https://example.com/a", clue: "x" }, { url: "沒名字" }],
      hashtags: ["夜班", "#夜班", "# 山 海"],
      ig_body: "貼文",
      cover_main: "主\n標",
    });
    expect(d?.titles).toEqual([{ label: "直述", text: "標題一" }]);
    expect(d?.intro).toBe("第一行第二行");
    expect(d?.chapters).toEqual([{ time: "00:00", title: "開場" }]);
    expect(d?.mentions).toEqual([{ name: "一本書", url: "https://example.com/a" }]);
    expect(d?.hashtags).toEqual(["#夜班", "#山海"]);
    expect(d?.coverMain).toBe("主 標");
  });
});

describe("assemble", () => {
  const marks = [0, 13, 30, 61];
  it("章節時間對到標記上：差 2 秒以內拉過去，對不上的留著並指出來", () => {
    const r = assemble(draft({ chapters: [{ time: "00:00", title: "開場" }, { time: "00:31", title: "近的" }, { time: "00:45", title: "遠的" }, { time: "亂寫", title: "壞的" }] }), EMPTY_META, pack(), marks);
    expect(r.chapters).toEqual([{ time: "00:00", title: "開場" }, { time: "00:30", title: "近的" }, { time: "00:45", title: "遠的" }]);
    expect(r.confirmations.some((c) => c.includes("遠的") && c.includes("00:45"))).toBe(true);
    expect(r.confirmations.some((c) => c.includes("壞的"))).toBe(true);
    expect(r.confirmations.some((c) => c.includes("近的"))).toBe(false);
  });
  it("AI 自己寫的網址丟掉，使用者給的留著；沒連結的寫待補並提醒", () => {
    const meta = { ...EMPTY_META, links: "書：https://example.com/book" };
    const r = assemble(draft({ mentions: [{ name: "甲書", url: "https://example.com/book" }, { name: "乙書", url: "https://made-up.example/x" }] }), meta, pack(), marks);
    expect(r.description).toContain("- 甲書：https://example.com/book");
    expect(r.description).toContain("- 乙書：待補");
    expect(r.description).not.toContain("made-up");
    expect(r.confirmations.some((c) => c.includes("待補"))).toBe(true);
  });
  it("固定段落由程式接上；一定要有的 hashtag 補在前面", () => {
    const r = assemble(draft(), EMPTY_META, pack({ descTail: "喜歡請留言", postTail: "完整節目見主頁", hashtags: ["#節目名"] }), marks);
    expect(r.description.endsWith("喜歡請留言")).toBe(true);
    expect(r.description).toContain("章節：\n00:00 開場\n00:30 夜班的規矩");
    expect(r.post).toBe("夜班的事。\n\n完整節目見主頁\n\n#節目名 #夜班");
  });
  it("AI 把固定段落也寫進去、用了不該用的詞，都指出來", () => {
    const r = assemble(draft({ intro: "記得留言。這集質量很高。" }), EMPTY_META, pack({ leak: ["記得留言"], banned: ["質量"] }), marks);
    expect(r.confirmations.some((c) => c.includes("記得留言"))).toBe(true);
    expect(r.confirmations.some((c) => c.includes("質量"))).toBe(true);
  });
  it("第一條不是 00:00 會說；封面集數照規則包的寫法", () => {
    const r = assemble(draft({ chapters: [{ time: "00:13", title: "直接開始" }] }), { ...EMPTY_META, episodeNo: "#64" }, pack({ coverEpisode: "第{cjk}話" }), marks);
    expect(r.confirmations.some((c) => c.includes("00:00"))).toBe(true);
    expect(r.cover).toEqual({ episode: "第六十四話", main: "夜班", sub: "山海之間" });
  });
  it("存進專案檔再讀回來是同一份；壞掉的整份不要", () => {
    const r = assemble(draft(), EMPTY_META, pack(), marks, { madeAt: "2026-01-01T00:00:00.000Z", by: "某 AI" });
    expect(sanitizeShownotes(JSON.parse(JSON.stringify(r)))).toEqual(r);
    expect(sanitizeShownotes({ titles: [], description: "x" })).toBeNull();
    expect(sanitizeShownotes(null)).toBeNull();
  });
});

describe("composeDescription", () => {
  it("沒有章節、工商、提到的東西時只有簡介和固定段落", () => {
    expect(composeDescription({ intro: "簡介", chapters: [], sponsor: "", mentions: [] }, pack({ descTail: "尾巴" }))).toBe("簡介\n\n——\n\n尾巴");
  });
});

describe("集數寫法", () => {
  it("國字", () => {
    expect([10, 14, 20, 64, 100, 105, 110, 999].map(cjkNumber)).toEqual(["十", "十四", "二十", "六十四", "一百", "一百零五", "一百一十", "九百九十九"]);
  });
  it("沒填集數就是空的；預設 EP 加數字", () => {
    expect(episodeLabel("", "")).toBe("");
    expect(episodeLabel("", "第 7 集")).toBe("EP7");
  });
});

describe("parsePack", () => {
  const ok = { format: PACK_FORMAT, name: "某節目", rules: "標題要短。", descTail: "尾巴", hashtags: ["節目名"], coverEpisode: "第{cjk}話" };
  it("讀得進來，沒寫的用一般的叫法", () => {
    const r = parsePack(JSON.stringify(ok));
    expect("pack" in r && r.pack).toMatchObject({ name: "某節目", rules: "標題要短。", descTail: "尾巴", hashtags: ["#節目名"], chaptersHead: "章節：", pending: "待補", coverEpisode: "第{cjk}話" });
  });
  it("不是規則包、沒有規則的都不收", () => {
    expect(parsePack("不是 JSON")).toHaveProperty("error");
    expect(parsePack(JSON.stringify({ rules: "有規則但不是這種檔" }))).toHaveProperty("error");
    expect(parsePack(JSON.stringify({ ...ok, rules: "  " }))).toHaveProperty("error");
  });
});

describe("剪輯台交過來的東西", () => {
  it("檔名裡的集數：只認帶了記號的，別的數字不算", () => {
    expect(episodeFromName("EP12 夜班 48kHz.wav")).toBe("12");
    expect(episodeFromName("ep.007_final.mp3")).toBe("7");
    expect(episodeFromName("山海之間 #45.wav")).toBe("45");
    expect(episodeFromName("第 3 集 大橋頭.m4a")).toBe("3");
    expect(episodeFromName("2026-01-05 錄音 48000.wav")).toBe("");
    expect(episodeFromName("STEP2 練習.wav")).toBe("");
    expect(episodeFromName("第 3 版.wav")).toBe("");
  });
  it("集數：填了以填的為準，沒填才用檔名的", () => {
    expect(withEpisode(EMPTY_META, "EP12.wav").episodeNo).toBe("12");
    expect(withEpisode({ ...EMPTY_META, episodeNo: "30" }, "EP12.wav").episodeNo).toBe("30");
    expect(withEpisode(EMPTY_META, "夜班.wav").episodeNo).toBe("");
  });

  const hints = [
    { id: "a", ms: 65_000, title: "大橋頭", summary: "", points: [{ ms: 90_000, title: "交班" }] },
    { id: "b", ms: 3_700_000, title: "夜班", summary: "", points: [] },
  ];
  it("章節時間軸：一段一條，前面不是 00:00 就補一條", () => {
    const lines = chapterLines(hints, { start: "開場" });
    expect(lines.map((l) => `${l.time} ${l.title}`)).toEqual(["00:00 開場", "01:05 大橋頭", "01:01:40 夜班"]);
    expect(lines[0].id).toBe(START_ID);
    expect(chapterText(lines)).toBe("00:00 開場\n01:05 大橋頭\n01:01:40 夜班");
  });
  it("章節時間軸：規則包規定的第一條名字、上架台改過的標題", () => {
    const zero = [{ ...hints[0], ms: 400 }, hints[1]];
    expect(chapterLines(zero, { first: "片頭" })[0]).toEqual({ id: "a", time: "00:00", title: "片頭" });
    expect(chapterLines(zero, { first: "片頭", titles: { a: "我改的" } })[0].title).toBe("我改的");
    expect(chapterLines(hints, { first: "片頭", start: "開場", titles: { b: "  夜班的事  ", [START_ID]: "先聊兩句" } }).map((l) => l.title)).toEqual(["先聊兩句", "大橋頭", "夜班的事"]);
    expect(chapterLines([], { start: "開場" })).toEqual([]);
  });
  it("給 AI 的章節也用改過的標題，空白的不算改", () => {
    expect(titledHints(hints, { a: "新名字", b: "   " }).map((h) => h.title)).toEqual(["新名字", "夜班"]);
  });
  it("精華說了什麼：只取開頭到精華結束，太長截掉", () => {
    const cues = [cue(0, 3000, "阿土伯說"), cue(3000, 6000, "山不會跑"), cue(6000, 9000, "正片開始")];
    expect(teaserWords(cues, 6000)).toBe("阿土伯說 山不會跑");
    expect(teaserWords([cue(0, 1000, "山".repeat(900))], 1000).length).toBe(601);
  });
  it("詞表：只列這一集出現過的，一個字的不算", () => {
    expect(namesUsed("今天阿土伯到大橋頭，講 Night Shift 的事", ["阿土伯", "山海之間", "nightshift", "大橋頭", "山", "阿土伯"])).toEqual(["阿土伯", "nightshift", "大橋頭"]);
  });
  it("精華、全長、詞表寫進給 AI 的話", () => {
    const timed = timedTranscript([cue(0, 3000, "阿土伯說山不會跑"), cue(30_000, 33_000, "正片")]);
    const p = shownotesPrompt({ pack: pack(), meta: EMPTY_META, timed, teaser: true, teaserText: "阿土伯說山不會跑", names: ["阿土伯"], suspects: [{ wrong: "阿土柏", right: "阿土伯", ask: false, count: 2 }, { wrong: "大橋", right: "大橋頭", ask: true, count: 1 }] });
    expect(p).toContain("「阿土伯說山不會跑」");
    expect(p).toContain("成品全長 00:33");
    expect(p).toContain("一律照這個寫法：阿土伯");
    expect(p).toContain("- 「阿土柏」→「阿土伯」\n");
    expect(p).toContain("- 「大橋」→「大橋頭」（看上下文）");
    const plain = shownotesPrompt({ pack: pack(), meta: EMPTY_META, timed, teaser: false, teaserText: "阿土伯說山不會跑" });
    expect(plain).not.toContain("「阿土伯說山不會跑」");
    expect(plain).not.toContain("## 專有名詞");
  });
  it("存檔讀回來：成品檔與改過的章節標題，壞掉的丟掉", () => {
    expect(sanitizeOutput({ path: "/out/a.mp3", at: "2026-01-05T00:00:00Z", outMs: 1000 })).toEqual({ path: "/out/a.mp3", at: "2026-01-05T00:00:00Z", outMs: 1000 });
    expect(sanitizeOutput({ path: "  " })).toBeNull();
    expect(sanitizeOutput({ path: "/out/a.mp3", outMs: "x" })).toEqual({ path: "/out/a.mp3", at: "", outMs: 0 });
    expect(sanitizeOutput({ path: "/a", at: "", outMs: 9, range: { startMs: 1, endMs: 5 } })?.range).toEqual({ startMs: 1, endMs: 5 });
    // 壞掉的範圍當成整集
    expect(sanitizeOutput({ path: "/a", at: "", outMs: 9, range: { startMs: 5, endMs: 5 } })).toEqual({ path: "/a", at: "", outMs: 9 });
    expect(sanitizeChapterTitles({ a: "夜班", b: 3, c: "  " })).toEqual({ a: "夜班" });
    expect(sanitizeChapterTitles(["夜班"])).toEqual({});
  });
});

it("描述欄的章節照剪輯台的段數和時間，名字用 AI 的；自己改過的不動", () => {
  const lines = [
    { id: "@start", time: "00:00", title: "開場" },
    { id: "a", time: "00:33", title: "夜班" },
    { id: "b", time: "01:42", title: "找水杯" },
    { id: "c", time: "01:50", title: "交班" },
  ];
  const ai = [
    { time: "00:00", title: "節目開始" },
    { time: "00:35", title: "夜班的第一天" },
    { time: "01:50", title: "交班的規矩" },
    { time: "02:30", title: "多寫的一段" },
  ];
  const out = polishedLines(lines, ai, { c: "我自己取的" });
  expect(out.map((l) => `${l.time} ${l.title}`)).toEqual(["00:00 節目開始", "00:33 夜班的第一天", "01:42 找水杯", "01:50 我自己取的"]);
  expect(polishedLines(out, out, {})).toEqual(out);
});

it("只輸出一段時，那一段是不是這一集", () => {
  const min = 60_000;
  expect(isEpisode({ startMs: 0, endMs: 80 * min }, 95 * min)).toBe(true);
  // 一次錄兩集，各輸出一半
  expect(isEpisode({ startMs: 90 * min, endMs: 170 * min }, 180 * min)).toBe(true);
  expect(isEpisode({ startMs: 10 * min, endMs: 11 * min }, 90 * min)).toBe(false);
  expect(isEpisode({ startMs: 0, endMs: 4 * min }, 6 * min)).toBe(true);
  // 剛好在界線上：滿 10 分鐘就算；短的要超過一半，剛好一半不算
  expect(isEpisode({ startMs: 5 * min, endMs: 15 * min }, 90 * min)).toBe(true);
  expect(isEpisode({ startMs: 5 * min, endMs: 15 * min - 1 }, 90 * min)).toBe(false);
  expect(isEpisode({ startMs: 0, endMs: 3 * min }, 6 * min)).toBe(false);
  expect(isEpisode({ startMs: 0, endMs: 3 * min + 1 }, 6 * min)).toBe(true);
});
