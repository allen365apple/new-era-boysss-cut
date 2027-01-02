// 最後更新：2027-01-02 16:28（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：AI 助手分章節最多 8 段、每段小重點最多 3 個，使用者講明要更多才多分
// AI 對話窗格裡，AI 能用的剪輯工具：看現在的狀態、讀逐字稿、找字、剪掉／放回幾句、改章節、下標記、跳過去聽。
// 句子一律用編號，從 1 開始（跟人講的「第幾句」同一種數法；「分析章節」另外問 AI，那邊的編號不給人看）；時間一律是成品時間（時間軸上看到的）。
// 每個會改東西的工具都是一筆復原。兩條路共用：Claude 走內建的工具橋接，ChatGPT／Gemini 由對話那邊直接呼叫。
import { coverage, wordCut, type CutRange } from "../analysis/cuts";
import { capPoints, chapterSpans, cutRangeOf, normalizeOutline, type OutlinePart, sentenceText, spanOf } from "../analysis/outline";
import { findText } from "../analysis/textSearch";
import type { Transcript } from "../analysis/types";
import { heardMs, seekSrc } from "../engine/player";
import { t as tr } from "../i18n";
import { chapterize } from "../pipeline/chapterize";
import { useEdits } from "../store/edits";
import { outlineOf, outlineSide, useOutline } from "../store/outline";
import { useProject } from "../store/project";
import { activeRange } from "../store/timeline";
import { useTranscript } from "../store/transcript";
import { formatDuration, formatLen } from "../time";
import { copyToFront, cutRanges, restoreRange, selectedSource } from "../timeline/actions";
import { orderOf, sentenceOrder, startOf } from "../transcript/order";
import { withOrigin } from "../journal/store";
import { derivedOf } from "../tracks/current";
import { toOut, toSrc, type Derived } from "../tracks/derive";
import { trackName } from "../tracks/names";
import { clipRangeOf, GONE, outAfter, pickRows } from "./pick";
import { chapterLines, chaptersOf } from "./chapterList";
import { DESK_TOOLS } from "./deskTools";
import { CUE_TOOL } from "./cueTools";
import { EDIT_TOOLS } from "./editTools";
import { HEAR_TOOL } from "./hear";
import { among, clock, disown, editsSince, given, isMine, LINE, lengthLine, locked, mergeSince, need, nth, obj, open, own, pastNow, saidLines, sentence, sentenceAt, spanText, text, timeOf, ToolError, type ToolOut, type ToolSpec, type Wait } from "./kit";
import type { CutItem } from "./record";
import { MORE_TOOLS, partLines } from "./moreTools";
import { PAUSE_TOOL } from "./pauseTool";
import { REPORT_TOOL } from "./reportTool";
import { SCREEN_TOOL } from "./screenTool";
import { SOUND_TOOLS } from "./soundTools";
import { WINDOW_TOOLS } from "./windowTools";

export { disown, editsSince, isMine, mergeSince, own, pastNow, sentenceAt, ToolError, type ToolOut };

/** 一次最多回這麼多字的逐字稿，再多就請它分次讀。 */
const READ_MAX = 60_000;
const STAMP_EVERY_MS = 30_000;
const FIND_MAX = 40;
const CHAPTER_MAX = 60;
const PICK_MAX = 80;

/** 這一句現在聽不聽得到。 */
const gone = (t: Transcript, d: Derived, i: number): boolean => coverage(d.cuts, spanOf(t, i, i)) >= GONE;

const at = (d: Derived, srcMs: number) => formatDuration(toOut(d, srcMs));

/** 這一次讀到第幾句為止：編號切，下一次才說得清楚從哪接著讀。 */
function pageEnd(t: Transcript, from: number, to: number, max: number): number {
  let size = 0;
  for (let i = from; i <= to; i++) {
    const s = sentenceText(t, i);
    size += s ? s.length + String(nth(i)).length + 4 : 0;
    if (size > max && i > from) return i - 1;
  }
  return to;
}

/**
 * 給 AI 看的逐字稿：一行一句「編號 文字」，照成品的順序（搬動過的話編號會跳），
 * 每半分鐘和編號跳開的地方標一次成品時間，剪掉的句子前面有 ✂。
 */
export function linesOf(t: Transcript, d: Derived, from: number, to: number, max = READ_MAX): { text: string; next: number | null } {
  const end = pageEnd(t, from, to, max);
  const order = orderOf(t.words, d);
  const list = (sentenceOrder(t, d) ?? t.sentences.map((_, i) => i)).filter((i) => i >= from && i <= end);
  const out: string[] = [];
  let stampAt = -Infinity;
  let was = list[0] - 1;
  for (const i of list) {
    const s = sentenceText(t, i);
    const jump = i !== was + 1;
    was = i;
    if (!s) continue;
    const cut = gone(t, d, i);
    const outMs = startOf(d, t.words, t.sentences[i].wordIds, order);
    if (!cut && (jump || outMs >= stampAt)) {
      out.push(`[${formatDuration(outMs)}]`);
      stampAt = outMs + STAMP_EVERY_MS;
    }
    out.push(`${nth(i)} ${cut ? "✂ " : ""}${s}`);
  }
  return { text: `${order ? "（有搬動過：下面照成品的先後排，所以句子編號會跳。講位置用時間。）\n" : ""}${out.join("\n")}`, next: end < to ? end + 1 : null };
}

/** 一段來源時間 → 第幾句到第幾句。 */
function sentencesIn(t: Transcript, r: CutRange): [number, number] | null {
  const mid = (i: number) => (t.sentences[i].startMs + t.sentences[i].endMs) / 2;
  const ids = t.sentences.map((_, i) => i).filter((i) => mid(i) >= r.startMs && mid(i) < r.endMs);
  return ids.length ? [ids[0], ids[ids.length - 1]] : null;
}

const NOW_MAX = 12;

/** 每次送出時附給 AI 的現況：成品多長、剪掉哪些、切點在哪、最近改了什麼。前面對話裡的數字可能是舊的。 */
export function nowLine(mediaId: string): string {
  if (useProject.getState().activeMediaId !== mediaId) return "";
  const t = useTranscript.getState().byMedia[mediaId];
  const d = derivedOf(mediaId);
  if (!d.srcMs) return "";
  const cuts = d.cuts.filter((c) => c.endMs - c.startMs >= 100);
  const gone = cuts.map((c) => {
    const ids = t && sentencesIn(t, c);
    const len = formatLen(c.endMs - c.startMs);
    return ids ? `第 ${spanText([{ from: ids[0], to: ids[1] }])} 句（${len}）` : `${at(d, c.endMs)} 那裡 ${len}`;
  });
  const mutes = d.tl.tracks.filter((x) => x.muted).map((x) => `「${trackName(d.tl, x.id)}」`);
  const splits = d.tl.tracks[0].clips.slice(1).map((c) => clock(c.startMs));
  const { past } = useEdits.getState();
  const last = past.slice(-3).reverse().map((p) => `${whose(p)}「${p.label}」`);
  const some = (list: string[]) => `${list.slice(0, NOW_MAX).join("、")}${list.length > NOW_MAX ? `…等 ${list.length} 個` : ""}`;
  return `〔現在〕成品長 ${formatDuration(d.outMs)}（錄音原本 ${formatDuration(d.srcMs)}）。${gone.length ? `剪掉的：${some(gone)}` : "還沒剪掉任何東西"}。主軌切點：${splits.length ? some(splits) : "沒有"}。${mutes.length ? `現在靜音的軌：${mutes.join("、")}。` : ""}${last.length ? `最近的修改（新的在前）：${last.join("、")}。` : ""}`;
}

/** 每次送出時附給 AI 的一行：使用者說「這裡」「我選的這段」指的是哪。 */
export function screenLine(mediaId: string): string {
  const t = useTranscript.getState().byMedia[mediaId];
  if (!t?.sentences.length || useProject.getState().activeMediaId !== mediaId) return "";
  const d = derivedOf(mediaId);
  const head = sentenceAt(t, toSrc(d, heardMs()));
  const picked = selectedSource()
    .map((r) => sentencesIn(t, r))
    .filter((x): x is [number, number] => !!x)
    .map(([a, b]) => `第 ${spanText([{ from: a, to: b }])} 句`);
  const span = activeRange();
  const where = span ? `（成品 ${formatDuration(span.startMs)}–${formatDuration(span.endMs)}）` : "";
  return `〔畫面〕播放頭在成品 ${formatDuration(heardMs())}（第 ${nth(head)} 句）${picked.length ? `；選取的是${picked.join("、")}${where}` : span ? `；選取的是${where}` : "；沒有選取"}。`;
}

function ranges(t: Transcript, args: Record<string, unknown>): { from: number; to: number }[] {
  const list = Array.isArray(args.ranges) ? args.ranges : args.from !== undefined ? [args] : [];
  if (!list.length) throw new ToolError("要給 ranges：[{from, to}]，from、to 是句子編號（含頭含尾）。");
  return list.map((r) => {
    const from = sentence(t, obj(r).from, "from");
    const to = sentence(t, obj(r).to ?? from, "to");
    if (to < from) throw new ToolError(`to（${nth(to)}）不能比 from（${nth(from)}）小。`);
    return { from, to };
  });
}

const TEXT_TOOLS: ToolSpec[] = [
  {
    name: "get_state",
    description: "看現在的狀態：錄音多長、剪掉多少、播放頭在哪、使用者選了哪幾句、章節清單（第幾句到第幾句、名字）、標記。使用者隨時會自己動手剪，動手改之前先看一次。",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    run: (mediaId) => {
      const { t, d } = need(mediaId);
      const name = useProject.getState().media.find((m) => m.id === mediaId)?.name ?? "";
      const titled = useProject.getState().name;
      const markers = (useEdits.getState().markers[mediaId] ?? []).map((m, i) => `${i + 1}. 第 ${nth(sentenceAt(t, m.ms))} 句（${at(d, m.ms)}）「${m.title}」`);
      const cutMs = d.cuts.reduce((s, c) => s + c.endMs - c.startMs, 0);
      return {
        label: tr("看現在的狀態"),
        text: [
          `${titled ? `專案名稱：${titled}。` : ""}錄音：${name}。原始長度 ${formatDuration(d.srcMs)}，${lengthLine(d)}${d.cuts.length ? `已剪掉 ${d.cuts.length} 處，共 ${formatDuration(cutMs)}。` : "還沒剪過。"}`,
          `逐字稿 ${t.sentences.length} 句（編號 1–${t.sentences.length}）。`,
          screenLine(mediaId),
          chapterLines(mediaId, d),
          partLines(d, chapterSpans(chaptersOf(mediaId, t), t)),
          markers.length ? `標記：${markers.join("、")}` : "標記：沒有。",
        ]
          .filter(Boolean)
          .join("\n"),
      };
    },
  },
  {
    name: "read_transcript",
    description: "讀逐字稿。一行一句「編號 文字」，照成品的先後排（搬動過的地方編號會跳），[m:ss] 是成品時間，前面有 ✂ 的句子已經被剪掉。不給 from、to 就是整集；太長會分段，回覆最後會告訴你從哪一句接著讀。",
    inputSchema: { type: "object", properties: { from: LINE, to: LINE }, additionalProperties: false },
    run: (mediaId, args) => {
      const { t, d } = need(mediaId);
      const from = args.from === undefined || args.from === null ? 0 : sentence(t, args.from, "from");
      const to = args.to === undefined || args.to === null ? t.sentences.length - 1 : sentence(t, args.to, "to");
      if (to < from) throw new ToolError(`to（${nth(to)}）不能比 from（${nth(from)}）小。`);
      const r = linesOf(t, d, from, to);
      const last = r.next === null ? to : r.next - 1;
      return { label: tr("讀逐字稿 {a}–{b}", { a: at(d, t.sentences[from].startMs), b: at(d, t.sentences[last].endMs) }), text: r.next === null ? r.text : `${r.text}\n（還沒讀完：接著用 read_transcript 從第 ${nth(r.next)} 句讀到第 ${nth(to)} 句）` };
    },
  },
  {
    name: "find_text",
    description: "在逐字稿裡找一個詞或一句話出現在哪幾句（不分標點、全形半形）。回每一處的句子編號、成品時間和那一句的文字。",
    inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"], additionalProperties: false },
    run: (mediaId, args) => {
      const { t, d } = need(mediaId);
      const query = text(args.query, 80);
      if (!query) throw new ToolError("query 不能是空的。");
      const hits = findText(t, query, { limit: 500 });
      const ids = [...new Set(hits.map((h) => h.sentenceId).filter((i) => i >= 0))];
      const rows = ids.slice(0, FIND_MAX).map((i) => `${nth(i)} [${gone(t, d, i) ? "✂ 已剪掉" : at(d, t.sentences[i].startMs)}] ${sentenceText(t, i)}`);
      return {
        label: tr("找「{q}」：{n} 句", { q: query, n: ids.length }),
        text: ids.length ? `「${query}」出現 ${hits.length} 次，在 ${ids.length} 句裡${ids.length > FIND_MAX ? `（只列前 ${FIND_MAX} 句）` : ""}：\n${rows.join("\n")}` : `逐字稿裡找不到「${query}」。逐字稿是語音辨識的，可能有錯字，換個寫法或用 read_transcript 直接讀。`,
      };
    },
  },
  {
    name: "seek",
    description: "把播放頭移到某一句的開頭，讓使用者可以馬上按播放聽。不會自動播放。",
    inputSchema: { type: "object", properties: { sentence: LINE }, required: ["sentence"], additionalProperties: false },
    run: (mediaId, args) => {
      const { t, d } = need(mediaId);
      const i = sentence(t, args.sentence, "sentence");
      if (gone(t, d, i)) throw new ToolError(`第 ${nth(i)} 句已經剪掉了，成品裡聽不到。`);
      seekSrc(t.sentences[i].startMs);
      return { label: tr("播放頭移到{s}（{at}）", { s: saidLines(t, [{ from: i, to: i }]), at: at(d, t.sentences[i].startMs) }), text: `播放頭現在在第 ${nth(i)} 句（成品 ${at(d, t.sentences[i].startMs)}）。` };
    },
  },
  {
    name: "suggest_cuts",
    description:
      "把你建議可以剪掉的段落列成勾選清單給使用者：他看得到每段的時間、長度和剪完多長，勾好自己按剪掉。使用者問哪裡可以剪、想縮短到多長時用這個；它本身不會剪。先把要考慮的範圍用 read_transcript 讀完再列。items 每一段給 from、to（句子編號，含頭含尾，挑前後接得起來的地方）、title（這段在講什麼，15 字以內）、why（為什麼可以剪，一句話，可以不給）；段落不要重疊，已經剪掉的不要列。使用者講了想剪到多長，就給 target_minutes，而且列的總長要比需要剪的多一些，讓他有得挑。回覆會告訴你全部剪掉剩多長；同一次回答裡再呼叫一次，會換掉剛剛那份清單。",
    inputSchema: {
      type: "object",
      properties: {
        items: {
          type: "array",
          minItems: 1,
          items: { type: "object", properties: { from: LINE, to: LINE, title: { type: "string" }, why: { type: "string" } }, required: ["from", "to", "title"], additionalProperties: false },
        },
        target_minutes: { type: "number", minimum: 0, description: "使用者想要的成品長度（分鐘）" },
      },
      required: ["items"],
      additionalProperties: false,
    },
    run: (mediaId, args) => suggestCuts(mediaId, args),
  },
  {
    name: "suggest_highlights",
    description:
      "把你推薦剪成精華的段落列成勾選清單給使用者：他看得到每段的時間和長度，勾好自己按「複製到最前面」；它本身不會動剪輯。使用者要你找精華、挑金句、推薦適合放開頭的段落時用這個。先用 read_transcript 把整集讀完再挑：有笑點、有趣、有意義，或最能代表這一集的金句。每一段最好一分鐘以內、單獨聽也聽得懂，從話題開頭開始、在笑點或重點講完的地方結束。items 每一段給 from、to（句子編號，含頭含尾）、title（這段在講什麼，15 字以內）、why（好在哪裡，一句話）；段落不要重疊，已經剪掉的不要列。同一次回答裡再呼叫一次，會換掉剛剛那份清單。",
    inputSchema: {
      type: "object",
      properties: {
        items: {
          type: "array",
          minItems: 1,
          items: { type: "object", properties: { from: LINE, to: LINE, title: { type: "string" }, why: { type: "string" } }, required: ["from", "to", "title"], additionalProperties: false },
        },
      },
      required: ["items"],
      additionalProperties: false,
    },
    run: (mediaId, args) => suggestHighlights(mediaId, args),
  },
  {
    name: "cut_sentences",
    description: "把幾段句子從成品剪掉，後面自動接上（一筆復原）。ranges 裡每一段給句子編號 from、to（含頭含尾）；一次可以給很多段。剪之前要確定使用者要剪的是這幾句。",
    inputSchema: {
      type: "object",
      properties: { ranges: { type: "array", minItems: 1, items: { type: "object", properties: { from: LINE, to: LINE }, required: ["from", "to"], additionalProperties: false } } },
      required: ["ranges"],
      additionalProperties: false,
    },
    run: (mediaId, args) => {
      const { t, d } = need(mediaId);
      const list = ranges(t, args);
      const before = d.outMs;
      if (!cutRanges(mediaId, list.map((r) => cutRangeOf(t, r.from, r.to)))) throw new ToolError(locked(mediaId) ?? "沒有變化：這幾句本來就已經剪掉了。");
      const now = derivedOf(mediaId);
      const saved = formatLen(before - now.outMs);
      return { edit: true, label: tr("剪掉{s}（少了 {len}）", { s: saidLines(t, list), len: saved }), text: `剪掉了第 ${spanText(list)} 句，少了 ${saved}。${lengthLine(now)}` };
    },
  },
  {
    name: "restore_sentences",
    description: "把剪掉的句子放回成品（一筆復原）。ranges 同 cut_sentences。",
    inputSchema: {
      type: "object",
      properties: { ranges: { type: "array", minItems: 1, items: { type: "object", properties: { from: LINE, to: LINE }, required: ["from", "to"], additionalProperties: false } } },
      required: ["ranges"],
      additionalProperties: false,
    },
    run: (mediaId, args) => {
      const { t, d } = need(mediaId);
      const list = ranges(t, args);
      const before = pastNow();
      const start = d.outMs;
      // 一段一段放：放回來要照每一刀原本的樣子，不能併成一個大範圍
      const done = list.filter((r) => restoreRange(mediaId, cutRangeOf(t, r.from, r.to)));
      if (!done.length) throw new ToolError(locked(mediaId) ?? "沒有變化：這幾句本來就沒有被剪掉。");
      mergeSince(before, "放回來");
      const now = derivedOf(mediaId);
      const back = formatLen(now.outMs - start);
      return { edit: true, label: tr("放回{s}（多了 {len}）", { s: saidLines(t, done), len: back }), text: `放回了第 ${spanText(done)} 句，多了 ${back}。${lengthLine(now)}` };
    },
  },
  {
    name: "cut_text",
    description: "只剪掉某一句裡的幾個字（例如講錯重講的前半、一個口誤），不是整句。sentence 是那一句的編號，text 是要剪掉的原文（照逐字稿上的字抄）。一筆復原。",
    inputSchema: { type: "object", properties: { sentence: LINE, text: { type: "string" } }, required: ["sentence", "text"], additionalProperties: false },
    run: (mediaId, args) => {
      const { t, d } = need(mediaId);
      const i = sentence(t, args.sentence, "sentence");
      const q = text(args.text, 200);
      if (!q) throw new ToolError("text 不能是空的。");
      const hit = findText(t, q, { limit: 500 }).find((h) => h.sentenceId === i);
      if (!hit) throw new ToolError(`第 ${nth(i)} 句裡找不到「${q}」。這一句是：「${sentenceText(t, i)}」，照上面的字抄。`);
      const before = d.outMs;
      if (!cutRanges(mediaId, [wordCut(t, d.cuts, { startMs: hit.startMs, endMs: hit.endMs })])) throw new ToolError(locked(mediaId) ?? "沒有變化：這幾個字本來就已經剪掉了。");
      const now = derivedOf(mediaId);
      return { edit: true, label: tr("剪掉{s}裡的「{q}」", { s: saidLines(t, [{ from: i, to: i }]), q: hit.text }), text: `剪掉了第 ${nth(i)} 句裡的「${hit.text}」，少了 ${((before - now.outMs) / 1000).toFixed(1)} 秒。${lengthLine(now)}` };
    },
  },
  {
    name: "copy_to_front",
    description: "把幾段句子複製到成品最前面當精華（一筆復原）；正片裡的原位不動，後面整個往後推，前面已經有精華就接在它後面。ranges 同 cut_sentences，照給的順序排；複製出來的那一段會叫「開頭精華」、自動換一個跟章節不同的顏色，要別的名字就給 name。使用者明確要你放才用；只是要你推薦就用 suggest_highlights。",
    inputSchema: {
      type: "object",
      properties: { ranges: { type: "array", minItems: 1, items: { type: "object", properties: { from: LINE, to: LINE }, required: ["from", "to"], additionalProperties: false } }, name: { type: "string" } },
      required: ["ranges"],
      additionalProperties: false,
    },
    run: (mediaId, args) => {
      const { t, d } = need(mediaId);
      const list = ranges(t, args);
      if (!copyToFront(mediaId, list.map((r) => clipRangeOf(t, r.from, r.to)), text(args.name, 60))) throw new ToolError(locked(mediaId) ?? "沒有變化：這幾句已經不在成品裡，要先放回來。");
      const now = derivedOf(mediaId);
      const len = formatLen(now.outMs - d.outMs);
      return { edit: true, label: tr("把{s}複製到最前面（{len}）", { s: saidLines(t, list), len }), text: `把第 ${spanText(list)} 句複製到最前面了，共 ${len}，正片裡的原位沒動。${lengthLine(now)}` };
    },
  },
  {
    name: "set_chapters",
    description:
      "設定整集的章節：給完整的新清單，每一段給它的第一句 from 和名字 title，下一段的 from 之前都算這一段；第一段從第 1 句開始。合併 = 拿掉中間那一段的 from；拆開 = 多加一個 from；改名 = 只換 title。重新分的時候最多 8 段，話題沒那麼多就少分、不要湊數；使用者講明要更多段才超過。沒有要改的段落，from 和 title 照 get_state 列的抄。時間軸會照著切開、上色（一筆復原），沒改到的段落顏色不變。points 可以不給：那一段裡的小重點（每個給 from 和 title），一段最多 3 個。",
    inputSchema: {
      type: "object",
      properties: {
        chapters: {
          type: "array",
          minItems: 1,
          items: {
            type: "object",
            properties: { from: LINE, title: { type: "string" }, points: { type: "array", items: { type: "object", properties: { from: LINE, title: { type: "string" } }, required: ["from", "title"], additionalProperties: false } } },
            required: ["from", "title"],
            additionalProperties: false,
          },
        },
      },
      required: ["chapters"],
      additionalProperties: false,
    },
    run: (mediaId, args) => setChapters(mediaId, args),
  },
  {
    name: "add_marker",
    description: "在某一句的開頭（sentence）或成品的某個時間（at，寫成 m:ss）下一個標記，寫上一句簡短的備註（例如「這裡可以當預告」「這段要再確認」）。一筆復原。",
    inputSchema: { type: "object", properties: { sentence: LINE, at: { type: "string" }, title: { type: "string" } }, required: ["title"], additionalProperties: false },
    run: (mediaId, args) => {
      const title = text(args.title, 60);
      if (!title) throw new ToolError("title 不能是空的。");
      if (given(args.at) && !given(args.sentence)) {
        const { d } = open(mediaId);
        const ms = Math.min(timeOf(args.at, "at"), d.outMs);
        useEdits.getState().addMarker(mediaId, Math.round(toSrc(d, ms)), title);
        return { edit: true, label: tr("在 {at} 下標記「{title}」", { at: formatDuration(ms), title }), text: `在成品 ${clock(ms)} 下了標記「${title}」。` };
      }
      const { t, d } = need(mediaId);
      const i = sentence(t, args.sentence, "sentence");
      useEdits.getState().addMarker(mediaId, t.sentences[i].startMs, title);
      return { edit: true, label: tr("在{s}下標記「{title}」", { s: saidLines(t, [{ from: i, to: i }]), title }), text: `在第 ${nth(i)} 句（成品 ${at(d, t.sentences[i].startMs)}）下了標記「${title}」。` };
    },
  },
  {
    name: "undo_last",
    description:
      '復原。scope 不給或 "last"：退最近那一步，不管是誰做的（你回一次話做的全部算一步）；「復原」「剛剛那一步」「上一步」都是這個，跟他講退掉的是誰做的什麼。scope "conversation"：把你在這段對話做的全部退掉，他明講「你做的全部」「這次對話的全部」才用；中間夾著他自己改的就不會動，會列出來讓他決定。scope "own"：你自己做完覺得不對要收回（不是他要求的）用這個，最上面那步是他做的就不會動。',
    inputSchema: { type: "object", properties: { scope: { type: "string", enum: ["last", "own", "conversation"] } }, additionalProperties: false },
    run: (mediaId, args) => {
      open(mediaId);
      const scope = among(args.scope, "scope", ["last", "own", "conversation"]) ?? "last";
      if (scope === "conversation") return undoMine(mediaId);
      const top = pastNow()[pastNow().length - 1];
      if (scope === "own" && !(top && isMine(top))) throw new ToolError("最上面那一步不是你做的（使用者自己又改了東西），沒有動它。");
      return undoLast(mediaId);
    },
  },
];

/** 復原紀錄只留最近的；更早的要靠自動留的舊版本。 */
const VERSIONS = "要回到更早的樣子，可以打開「回到舊版本」（menu_command 的 file.versions）讓他自己挑一份。";
const NO_MORE = `沒有可以復原的了。不要自己改用「放回」去湊：現在剪掉的那幾段可能是他自己剪的。先跟他說復原紀錄裡沒有了、現在剪掉的有哪幾段，問他要放回哪一段。${VERSIONS}`;

const whose = (p: object) => (isMine(p) ? "你" : "使用者自己");

/** 這段對話做的、還在復原紀錄裡的最早一筆，到最上面這一段。沒有回 null。 */
function sinceFirst(mediaId: string): { list: { label: string }[]; yours: number } | null {
  const { past } = useEdits.getState();
  const at = past.findIndex((p) => isMine(p) && p.mediaId === mediaId);
  if (at < 0) return null;
  const list = past.slice(at);
  return { list, yours: list.filter((p) => !isMine(p)).length };
}

function undoLast(mediaId: string): ToolOut {
  const { past, undo } = useEdits.getState();
  const last = past[past.length - 1];
  if (!last) throw new ToolError(NO_MORE);
  undo();
  const rest = sinceFirst(mediaId)?.list.filter(isMine).length;
  return {
    edit: true,
    label: isMine(last) ? tr("復原「{what}」", { what: last.label }) : tr("復原你自己做的「{what}」", { what: last.label }),
    text: `復原了${whose(last)}做的「${last.label}」。${lengthLine(derivedOf(mediaId))}${rest ? `你在這段對話做的還有 ${rest} 步沒退；他要的是全部退掉的話，用 scope "conversation"。` : ""}`,
  };
}

function undoMine(mediaId: string): ToolOut {
  const all = sinceFirst(mediaId);
  if (!all) throw new ToolError(`這段對話裡你做的修改都已經不在復原紀錄裡了（退過了，或太久以前）。${VERSIONS}`);
  const { list, yours } = all;
  if (yours)
    return {
      label: tr("看復原紀錄"),
      text: `還沒有復原：你做的那幾步中間，夾著使用者自己改的 ${yours} 步（${list.filter((p) => !isMine(p)).map((p) => `「${p.label}」`).join("、")}），要退就會一起退。畫面上列了這 ${list.length} 步和一顆「全部復原」，讓他看過自己決定；你一句話講夾著什麼就好，不要再列一次。跟他說的時候用「你」，例如「裡面有 ${yours} 步是你自己改的，會一起退掉」。`,
      more: list,
    };
  for (let i = 0; i < list.length; i++) useEdits.getState().undo();
  return { edit: true, label: tr("復原這次對話做的 {n} 步", { n: list.length }), text: `你在這段對話做的 ${list.length} 步都復原了：${list.map((p) => `「${p.label}」`).join("、")}。${lengthLine(derivedOf(mediaId))}` };
}

const REDO: ToolSpec = {
  name: "redo_last",
  description: "把剛剛復原的那一步再做回來。",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  run: (mediaId) => {
    open(mediaId);
    const { future, redo } = useEdits.getState();
    const next = future[future.length - 1];
    // 復原過的都拿回來了又多叫一次：不是失敗，對話裡不要多一行紅叉
    if (!next) return { label: "", text: "沒有可以重做的了：復原過的都已經拿回來，或是根本沒有復原過。不要再試，也不用跟他說這一次沒做成；照現在的樣子回答他。" };
    redo();
    return { edit: true, label: tr("重做「{what}」", { what: next.label }), text: `重做了${whose(next)}做的「${next.label}」。${lengthLine(derivedOf(mediaId))}` };
  },
};

/** 清單的每一段：檢查編號、標題、重疊，照時間排好。 */
function listed(t: Transcript, args: Record<string, unknown>): CutItem[] {
  const asked = (Array.isArray(args.items) ? args.items : []).map(obj);
  if (!asked.length) throw new ToolError("要給 items：[{from, to, title}]，至少一段。");
  if (asked.length > PICK_MAX) throw new ToolError(`一次最多列 ${PICK_MAX} 段，把相鄰的併起來。`);
  const spans = ranges(t, { ranges: asked });
  const list = asked
    .map((x, i): CutItem => {
      const title = text(x.title, 60);
      if (!title) throw new ToolError("每一段都要有 title。");
      const why = text(x.why, 160);
      return { ...spans[i], title, ...(why ? { why } : {}), at: t.sentences[spans[i].from].startMs };
    })
    .sort((a, b) => a.from - b.from);
  const clash = list.findIndex((x, i) => i > 0 && x.from <= list[i - 1].to);
  if (clash > 0) throw new ToolError(`第 ${spanText([list[clash - 1]])} 句和第 ${spanText([list[clash]])} 句重疊了，段落不要重疊。`);
  return list;
}

/** 精華一段最好在這個長度以內。 */
const HIGHLIGHT_MS = 60_000;

function suggestHighlights(mediaId: string, args: Record<string, unknown>): ToolOut {
  const { t, d } = need(mediaId);
  const list = listed(t, args);
  const rows = pickRows(list, t, d, "front");
  const open = rows.filter((r) => r.state === "open");
  if (!open.length) throw new ToolError("這幾段不是已經剪掉，就是已經放在最前面了，換別的段落。");
  const long = open.filter((r) => r.leftMs > HIGHLIGHT_MS);
  return {
    label: tr("列了 {n} 段精華", { n: open.length }),
    pick: { kind: "pick", use: "front", items: list.filter((_, i) => rows[i].state === "open"), picked: [] },
    text: `精華清單已經顯示給使用者（${open.length} 段${open.length < list.length ? `，另外 ${list.length - open.length} 段已經剪掉或已經在最前面、沒列` : ""}）：${open.map((r) => `第 ${spanText([r])} 句 ${formatDuration(r.leftMs)}`).join("、")}。${long.length ? `第 ${spanText(long)} 句超過一分鐘：能收短就換更短的起訖，把完整的清單再列一次；收短會斷掉意思就算了。` : ""}他會自己勾、自己按「複製到最前面」；你不要動手，也不要在回答裡再列一次，用一兩句總結就好。`,
  };
}

function suggestCuts(mediaId: string, args: Record<string, unknown>): ToolOut {
  const { t, d } = need(mediaId);
  const list = listed(t, args);
  const rows = pickRows(list, t, d);
  const items = list.filter((_, i) => rows[i].state === "open");
  if (!items.length) throw new ToolError("這幾段本來就都剪掉了。");
  const after = outAfter(mediaId, rows, d);
  const min = typeof args.target_minutes === "number" ? args.target_minutes : Number(args.target_minutes);
  const targetMs = Number.isFinite(min) && min > 0 ? Math.round(min * 60_000) : 0;
  const short = targetMs && after > targetMs ? `離目標 ${formatDuration(targetMs)} 還多 ${formatDuration(after - targetMs)}：還找得到能剪的，就把完整的清單（含這次的）再列一次；找不到就照實跟使用者說。` : "";
  return {
    label: tr("列了 {n} 段可以剪的", { n: items.length }),
    pick: { kind: "pick", items, picked: [], ...(targetMs ? { targetMs } : {}) },
    text: `清單已經顯示給使用者（${items.length} 段${items.length < list.length ? `，另外 ${list.length - items.length} 段本來就剪掉了、沒列` : ""}）。現在長 ${formatDuration(d.outMs)}，全部剪掉剩 ${formatDuration(after)}。${short}他會自己勾、自己按剪掉；你不要動手剪，也不要在回答裡再列一次，用一兩句總結就好。`,
  };
}

function setChapters(mediaId: string, args: Record<string, unknown>): ToolOut {
  const { t } = need(mediaId);
  const asked = (Array.isArray(args.chapters) ? args.chapters : []).map(obj);
  if (!asked.length) throw new ToolError("要給 chapters：[{from, title}]，至少一段。");
  if (asked.length > CHAPTER_MAX) throw new ToolError(`一集最多 ${CHAPTER_MAX} 段。`);
  const list = asked.map((c) => ({ from: sentence(t, c.from, "from"), title: text(c.title, 60), points: Array.isArray(c.points) ? c.points.map(obj).map((p) => ({ ...p, from: sentence(t, p.from, "points 的 from") })) : null })).sort((a, b) => a.from - b.from);
  if (list.some((c) => !c.title)) throw new ToolError("每一段都要有 title。");
  if (new Set(list.map((c) => c.from)).size !== list.length) throw new ToolError("有兩段的 from 一樣。每一段的第一句要不同。");
  list[0].from = 0;

  const sections = useEdits.getState().sections[mediaId] ?? [];
  const old = chaptersOf(mediaId, t);
  const end = (i: number) => (i + 1 < list.length ? list[i + 1].from - 1 : t.sentences.length - 1);
  // 沒有另外給小重點的段落，原本落在裡面的小重點留著
  const kept = old.flatMap((p) => p.points).filter((x) => list.some((c, i) => !c.points && x.from >= c.from && x.from <= end(i)));
  const raw = {
    parts: list.map((c, i) => {
      const same = old.find((p) => p.from === c.from && p.to === end(i));
      return { from: c.from, title: c.title, summary: same?.summary ?? "", points: [...(c.points ?? []), ...(i ? [] : kept)] };
    }),
  };
  const made = normalizeOutline(raw, t);
  // 合併出來的段落會帶著好幾段原本的小重點：併到 3 個。沒動到的、另外給了小重點的不碰
  const untouched = (p: OutlinePart) => list.some((c) => c.from === p.from && c.points) || old.some((o) => o.from === p.from && o.to === p.to);
  const outline = made && { ...made, parts: made.parts.map((p) => (untouched(p) ? p : { ...p, points: capPoints(p.points, t) })) };
  if (!outline) throw new ToolError("這份章節用不了，檢查 from 和 title。");

  const sameSplit = old.length === outline.parts.length && old.every((p, i) => p.from === outline.parts[i].from);
  if (sameSplit && sections.length && old.every((p) => p.section)) {
    // 分段沒變：只換名字，不動時間軸
    const titles = new Map(old.flatMap((p, i) => (p.title !== outline.parts[i].title ? [[p.section!.id, outline.parts[i].title] as const] : [])));
    if (!titles.size && !list.some((c) => c.points)) throw new ToolError("沒有變化：章節跟現在的一樣。");
    // 名字和小重點一起改的時候，小重點跟著改名字那一筆復原
    const tied = outlineSide(mediaId);
    if (titles.size) useEdits.getState().commit(mediaId, "改章節名字", { sections: sections.map((s) => (titles.has(s.id) ? { ...s, title: titles.get(s.id)! } : s)) }, true, undefined, tied.side);
    if (list.some((c) => c.points)) {
      const stored = outlineOf(mediaId);
      useOutline.getState().set(mediaId, { ...outline, ...(stored?.basis ? { basis: stored.basis } : {}) });
    }
    tied.done();
    return { edit: titles.size > 0, label: tr("改了 {n} 段的章節名字", { n: titles.size }), text: `分段沒變，改了 ${titles.size} 段的名字。\n${chapterLines(mediaId, derivedOf(mediaId))}` };
  }
  const n = chapterize(mediaId, outline, { revise: sections.length > 0 });
  if (!n) throw new ToolError(locked(mediaId) ?? "章節套不上去。");
  return { edit: true, label: tr("章節重新分成 {n} 段", { n }), text: `章節現在是 ${n} 段，時間軸已經照著切開上色。使用者自己取過名字、而且範圍沒變的段落會留著他取的名字；要改那幾段的名字就再呼叫一次（分段不變、只換 title）。\n${chapterLines(mediaId, derivedOf(mediaId))}` };
}

/** AI 能用的每一個工具。 */
export const TOOLS: ToolSpec[] = [...TEXT_TOOLS.slice(0, -1), PAUSE_TOOL, ...EDIT_TOOLS, ...SOUND_TOOLS, ...DESK_TOOLS, ...WINDOW_TOOLS, ...MORE_TOOLS, CUE_TOOL, SCREEN_TOOL, REPORT_TOOL, HEAR_TOOL, ...TEXT_TOOLS.slice(-1), REDO];
/** Claude 那條路一開始就登記好、之後不換；它收不了聲音，所以不放「聽」。 */
export const BRIDGE_TOOLS = TOOLS.filter((x) => x !== HEAR_TOOL);
/** 這個錄音、這一家 AI 現在用得到的。 */
export const toolsFor = (mediaId: string, backend: string): ToolSpec[] => TOOLS.filter((x) => !x.when || x.when(mediaId, backend));

const BY_NAME = new Map(TOOLS.map((x) => [x.name, x]));

/** 找工具；沒有就丟 ToolError，講有哪些。 */
export function toolOf(name: string): ToolSpec {
  const tool = BY_NAME.get(name.replace(/^mcp__aicut__/, ""));
  if (!tool) throw new ToolError(`沒有 ${name} 這個工具。能用的只有：${TOOLS.map((x) => x.name).join("、")}。`);
  return tool;
}

/** 跑一個工具。失敗（包含參數不對、沒有變化、鎖住）丟 ToolError，訊息原樣給 AI。 */
export function runTool(mediaId: string, name: string, args: unknown): ToolOut {
  const tool = toolOf(name);
  const before = pastNow();
  try {
    return withOrigin("ai", () => tool.run(mediaId, obj(args)));
  } finally {
    own(editsSince(before));
  }
}

/** 跑一個要等的工具。等的時候使用者照樣可以剪，所以只認它自己講做了的那幾筆。 */
export async function runLater(mediaId: string, name: string, args: unknown, wait: Wait): Promise<ToolOut> {
  const out = await toolOf(name).later!(mediaId, obj(args), wait);
  own(out.made ?? []);
  return out;
}
