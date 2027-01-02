// 最後更新：2027-01-02 14:11（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：「搬到…」改成「搬移」圖示：點一下挑位置，按住拖可以放到句子中間
import type { CutRange } from "../analysis/cuts";
import { cutRangeOf, headOf } from "../analysis/outline";
import type { Sentence, Transcript } from "../analysis/types";
import { seek } from "../engine/player";
import { t } from "../i18n";
import { useEdits } from "../store/edits";
import { useProject } from "../store/project";
import { useTimeline } from "../store/timeline";
import { useTranscript } from "../store/transcript";
import { COPY_AT, sentenceIn } from "../transcript/copies";
import { startOf } from "../transcript/order";
import { derivedOf, timelineOf } from "../tracks/current";
import { hitOf, outRuns, srcRanges, type Derived } from "../tracks/derive";
import { endOf, trackEnd, type Timeline } from "../tracks/model";
import { moveRuns } from "../tracks/move";
import type { Section } from "../tracks/sections";
import { toast } from "../ui";
import { heardAt, stepName } from "./said";

const midOf = (w: { startMs: number; endMs: number }) => (w.startMs + w.endMs) / 2;

const midOfLine = (tr: Transcript, i: number) => (tr.sentences[i] ? midOf(tr.sentences[i]) : i < 0 ? -Infinity : Infinity);
/** 這個分界是第 i 句前面的那一個（句子算哪一章看它的中間，跟 sentenceBlocks 一樣）。 */
const edgeOf = (tr: Transcript, i: number, ms: number) => ms > midOfLine(tr, i - 1) && ms <= midOfLine(tr, i);

/**
 * 第 i 句是一章的開頭：切在章節的分界上，停頓不會被切兩半、前一章不會多出一小段沒聲音的。
 * 分界塗在句子中間的，算兩句中間的停頓。不是章節的開頭回 null。
 */
function chapterEdge(mediaId: string, tr: Transcript, i: number): number | null {
  const [p, s] = [tr.sentences[i - 1], tr.sentences[i]];
  const list = (useEdits.getState().sections[mediaId] ?? []).flatMap((x) => [x.startMs, x.endMs]).filter((ms) => edgeOf(tr, i, ms));
  if (!list.length || !p || !s) return null;
  return list.find((ms) => ms >= p.endMs && ms <= s.startMs) ?? Math.min(Math.floor(midOf(s)), Math.max(Math.floor(midOf(p)) + 1, Math.round((p.endMs + s.startMs) / 2)));
}

/** 切開的地方剛好是章節分界、但塗在句子中間：分界跟著移到切的地方，不會留下一小截顏色。at：第幾句前面。 */
function tidySections(mediaId: string, tr: Transcript, at: readonly number[]): Section[] | undefined {
  const list = useEdits.getState().sections[mediaId];
  const fix = (ms: number) => {
    const i = at.find((k) => edgeOf(tr, k, ms));
    return i === undefined ? ms : (chapterEdge(mediaId, tr, i) ?? ms);
  };
  const next = list?.map((s) => ({ ...s, startMs: fix(s.startMs), endMs: fix(s.endMs) }));
  return next?.some((s, k) => s.startMs !== list![k].startMs || s.endMs !== list![k].endMs) ? next : undefined;
}

/** 選到的是第幾句到第幾句；頭或尾不是整句的是 -1。 */
function linesOf(tr: Transcript, r: CutRange): { a: number; b: number; i: number; j: number } | null {
  const ids = tr.words.filter((w) => midOf(w) >= r.startMs && midOf(w) < r.endMs).map((w) => w.id);
  if (!ids.length) return null;
  const [a, b] = [ids[0], ids[ids.length - 1]];
  return { a, b, i: tr.sentences.findIndex((s) => s.wordIds[0] === a), j: tr.sentences.findIndex((s) => s.wordIds[s.wordIds.length - 1] === b) };
}

/** 選的字連同自己的停頓：整句的照剪整句的算法，跟 AI 搬的一樣；半句的切在兩個字中間。 */
function whole(mediaId: string, tr: Transcript, r: CutRange): CutRange {
  const at = linesOf(tr, r);
  if (!at) return r;
  const { a, b, i, j } = at;
  const between = (x: number) => (tr.words[x - 1] && tr.words[x] ? (Math.min(tr.words[x - 1].endMs, tr.words[x].startMs) + tr.words[x].startMs) / 2 : null);
  return {
    startMs: i >= 0 ? (chapterEdge(mediaId, tr, i) ?? cutRangeOf(tr, i, i).startMs) : (between(a) ?? r.startMs),
    endMs: j >= 0 ? (chapterEdge(mediaId, tr, j + 1) ?? cutRangeOf(tr, j, j).endMs) : (between(b + 1) ?? r.endMs),
  };
}

/** 第幾句到第幾句，連同自己的停頓，在成品的哪幾塊。整章也是給它的頭尾兩句。 */
export function runsOfLines(mediaId: string, from: number, to: number): CutRange[] {
  const tr = useTranscript.getState().byMedia[mediaId];
  return tr ? outRuns(derivedOf(mediaId), whole(mediaId, tr, cutRangeOf(tr, from, to))).filter((r) => r.endMs - r.startMs >= 20) : [];
}

/** 選著的是成品的哪幾塊（一章被隔開的話會有好幾塊，一起搬）；沒有選、不能搬，回原因。 */
export function movingRuns(): CutRange[] | string {
  const id = useProject.getState().activeMediaId;
  const s = useTimeline.getState();
  const tr = id ? useTranscript.getState().byMedia[id] : null;
  if (!id || !tr) return "還沒有逐字稿";
  const tl = timelineOf(id);
  if (tl.tracks[0].locked) return "這一軌鎖住了";
  if (s.words) {
    const d = derivedOf(id);
    const { startMs, endMs } = s.words;
    // 剪掉一句會留一點停頓，所以看字，不看聲音還有沒有
    if (!tr.words.some((w) => midOf(w) >= startMs && midOf(w) < endMs && hitOf(d, midOf(w)))) return "這一段已經剪掉了，先放回來";
    return outRuns(d, whole(id, tr, s.words)).filter((r) => r.endMs - r.startMs >= 20);
  }
  if (s.range) return [{ startMs: s.range.startMs, endMs: s.range.endMs }];
  const row = tl.tracks[0].clips;
  const at = row.flatMap((c, i) => (s.clips.includes(c.id) ? [i] : []));
  if (!at.length || at.length !== s.clips.length) return "先選一段字、一個章節，或主要錄音的一段";
  const [a, b] = [at[0], at[at.length - 1]];
  return b - a === at.length - 1 ? [{ startMs: row[a].startMs, endMs: endOf(row[b]) }] : "選的幾段沒有連在一起，一次選一處";
}

/** 正在搬的是哪幾句。 */
export function movingText(): string {
  const id = useProject.getState().activeMediaId;
  const runs = movingRuns();
  return id && typeof runs !== "string" ? heardAt(id, runs, 24) : "";
}

/** 正在搬的那一段的前幾個字，拖的時候跟在滑鼠旁邊。 */
export function movingHead(): string {
  const id = useProject.getState().activeMediaId;
  const tr = id ? useTranscript.getState().byMedia[id] : null;
  const runs = movingRuns();
  if (!id || !tr || typeof runs === "string") return "";
  const ids = runs.flatMap((r) => srcRanges(derivedOf(id), r)).flatMap((r) => tr.words.filter((w) => midOf(w) >= r.startMs && midOf(w) < r.endMs));
  return headOf(ids.slice(0, 40).map((w) => w.text).join(""), 12);
}

/** 這一句的前面在成品的哪裡。s 是畫面上的那一塊（可能只有半句，或是複製出來的那一份）。 */
export function beforeSentence(mediaId: string, tr: Transcript, d: Derived, s: Sentence): number {
  if (s.startMs >= COPY_AT) return s.startMs - COPY_AT;
  const first = s.wordIds.map((id) => tr.words[id]).find((w) => w && hitOf(d, midOf(w)));
  const k = first && hitOf(d, midOf(first));
  if (!first || !k) return startOf(d, tr.words, s.wordIds, null);
  const i = tr.sentences.findIndex((x) => x.id === sentenceIn(s.id) && x.wordIds[0] === first.id);
  const src = i >= 0 ? (chapterEdge(mediaId, tr, i) ?? cutRangeOf(tr, i, i).startMs) : first.startMs;
  return k.outStartMs + Math.max(src, k.srcStartMs) - k.srcStartMs;
}

/** 這一句是不是就在要搬的那一段裡面。 */
const own = (tr: Transcript, d: Derived, s: Sentence, r: CutRange): boolean =>
  s.startMs < COPY_AT &&
  s.wordIds.some((id) => {
    const w = tr.words[id];
    const k = w && hitOf(d, midOf(w));
    const ms = k ? k.outStartMs + midOf(w) - k.srcStartMs : -1;
    return ms >= r.startMs && ms < r.endMs;
  });

/** 搬到哪：最前面、最後面、畫面上的哪一句前面，或成品的幾毫秒。 */
export type Spot = "start" | "end" | Sentence | number;

/** 那個地方在成品的幾毫秒。 */
export function spotAt(mediaId: string, to: Spot): number {
  if (to === "start") return 0;
  if (to === "end") return trackEnd(timelineOf(mediaId).tracks[0]);
  return typeof to === "number" ? to : beforeSentence(mediaId, useTranscript.getState().byMedia[mediaId]!, derivedOf(mediaId), to);
}

/** 照句子切的時候，塗在句子中間的章節分界要跟著對齊；不用動回 undefined。words：動的是哪些字（來源時間）。 */
export function tidyFor(mediaId: string, words: CutRange | null, to: Spot): Section[] | undefined {
  const tr = useTranscript.getState().byMedia[mediaId];
  if (!tr) return undefined;
  const mine = words && linesOf(tr, words);
  const cuts = [...(mine ? [mine.i, mine.j < 0 ? -1 : mine.j + 1] : []), typeof to === "object" && to.startMs < COPY_AT ? tr.sentences.findIndex((x) => x.wordIds[0] === to.wordIds[0]) : -1].filter((i) => i > 0);
  return tidySections(mediaId, tr, cuts);
}

export interface Move {
  /** 一起存，才是一筆復原。 */
  next: { timeline: Timeline; sections?: Section[] };
  /** 搬完之後它從成品的哪裡開始。 */
  now: number;
}

/**
 * 把成品的這幾塊搬到 to，只算不存。「搬移」、拖章節、AI 搬都走這裡，結果才會一樣。
 * words：搬的是哪些字（來源時間），不是照字選的給 null。本來就在那裡回 "here"，沒有變化回 null。
 */
export function planMove(mediaId: string, runs: readonly CutRange[], to: Spot, words: CutRange | null): Move | "here" | null {
  const tl = timelineOf(mediaId);
  const [tr, d] = [useTranscript.getState().byMedia[mediaId], derivedOf(mediaId)];
  let at = spotAt(mediaId, to);
  const under = runs.find((r) => at > r.startMs - 1 && at < r.endMs + 1);
  // 分成好幾段的：點的是緊接在其中一段旁邊的別句，就放在那一段旁邊，別段過來接上
  const beside = under && runs.length > 1 && (typeof to !== "object" || !tr || !runs.some((r) => own(tr, d, to, r)));
  if (under && !beside) return "here";
  if (under) at = at - under.startMs < under.endMs - at ? under.startMs : under.endMs;
  const next = moveRuns(tl, runs, at);
  if (next === tl) return null;
  const sections = tidyFor(mediaId, words, to);
  return { next: { timeline: next, ...(sections ? { sections } : {}) }, now: at - (tl.autoJoin ? runs.reduce((n, r) => n + (r.startMs < at ? r.endMs - r.startMs : 0), 0) : 0) };
}

/** 把選著的那一段搬過去。quiet：用拖的，放回原處就是不搬了，不用講。 */
export function moveSelected(to: Spot, { quiet = false } = {}): boolean {
  const id = useProject.getState().activeMediaId;
  const runs = movingRuns();
  if (!id || typeof runs === "string" || !runs.length) {
    if (typeof runs === "string") toast.info(t(runs));
    return false;
  }
  const { words, range } = useTimeline.getState();
  const move = planMove(id, runs, to, words);
  if (move === "here") {
    if (!quiet) toast.info(t("它本來就在那裡，點別的地方"));
    return false;
  }
  if (!move || !useEdits.getState().commit(id, stepName("move", heardAt(id, runs)), move.next, false)) return false;
  // 還是選著它：看得出來搬到哪了，按播放就從它開始聽
  const len = runs.reduce((n, r) => n + r.endMs - r.startMs, 0);
  const { now } = move;
  if (words) useTimeline.getState().setWords(words);
  else useTimeline.getState().setRange({ startMs: now, endMs: now + len }, range?.word);
  seek(now);
  return true;
}
