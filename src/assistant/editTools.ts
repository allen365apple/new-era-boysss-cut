// 最後更新：2027-01-02 14:49（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：時間軸下面那一區改叫「音效」
// 時間軸上做得到的事，做成 AI 能用的工具。都走使用者自己按的時候同一批函式，每個工具一筆復原。
// 不動使用者的選取：他可能正在選別的東西。
import { placeBed } from "../analysis/bedPlacement";
import type { CutRange } from "../analysis/cuts";
import { EFFECT_LABEL } from "../analysis/effects";
import { cutRangeOf } from "../analysis/outline";
import { openRender } from "../commands/openRender";
import { findFixes } from "../analysis/glossary";
import { ownXfade, xfadeFit } from "../engine/mix";
import { pause, playRange, seek } from "../engine/player";
import { errMessage } from "../api";
import { MEDIA_EXTENSIONS } from "../brand";
import { t as tr } from "../i18n";
import { withOrigin } from "../journal/store";
import { fixNow, revertRun } from "../pipeline/glossary";
import { lanesOf } from "../stems/model";
import { openDialog } from "../store/dialogs";
import { useEdits } from "../store/edits";
import { useProject } from "../store/project";
import { useSoundPanel } from "../store/soundPanel";
import { useTimeline } from "../store/timeline";
import { formatDuration, formatLen } from "../time";
import { addXfade, nudgeCut, placeAudio, revertJoin, setXfade, whyNoXfade } from "../timeline/actions";
import { derivedOf, editTimeline, sourceMs, timelineOf } from "../tracks/current";
import { outRuns, toOut, toSrc, type Derived } from "../tracks/derive";
import { endOf, findClip, gapAtMs, trackEnd, type Clip, type Timeline, type Track } from "../tracks/model";
import { COLORS } from "../tracks/colors";
import { trackName } from "../tracks/names";
import * as ops from "../tracks/ops";
import { partColor } from "../tracks/parts";
import { pickOpenFiles, toast } from "../ui";
import { audioFrom, isMusic, zoneOf, type Zone } from "../tracks/zones";
import { chapterAt, listedChapters, rowsNow, splitChapters, splitLine } from "./chapterList";
import { openAt } from "../tracks/move";
import type { Section } from "../tracks/sections";
import { slotSpot } from "../timeline/chapterDrop";
import { planMove, runsOfLines, spotAt, tidyFor, type Spot } from "../timeline/moveTo";
import type { ChapterRow } from "../store/chapterRows";
import { bool, clock, colorIn, editsSince, given, int, LINE, lengthLine, mergeSince, need, needMain, nth, num, NUM, open, own, pastNow, runsOf, saidLines, sentence, text, timeOf, ToolError, where, WHERE, WHERE_HELP, type Args, type Place, type ToolOut, type ToolSpec, type Wait } from "./kit";

/** 一次最多列這麼多個片段。 */
const CLIPS_MAX = 150;
const NEAR_MS = 2000;
/** 每次微調 50 毫秒，一次最多調這麼多。 */
const NUDGE_STEP = 50;
const NUDGE_MAX = 1000;

const round1 = (n: number) => Math.round(n * 10) / 10;
export const signed = (db: number) => `${db > 0 ? "+" : ""}${round1(db)} dB`;

/** 改一次時間軸，沒改到就講原因。sections：章節分界要跟著對齊的，算在同一筆復原。AI 切開了使用者正選著的片段時放掉選取：不然他按 Delete 刪到的不是他以為的那一塊。 */
export function change(mediaId: string, label: string, fn: (tl: Timeline) => Timeline, why: string, follow = true, sections?: Section[]): Derived {
  if (!editTimeline(mediaId, label, fn, follow, undefined, sections)) throw new ToolError(why);
  if (useTimeline.getState().clips.length) useTimeline.getState().clearSelection();
  return derivedOf(mediaId);
}

/** 軌道屬於哪一區，寫給 AI 看的。 */
const zoneName = (x: Track): string => (x.kind === "main" ? "主軌，錄音區" : x.kind === "voice" ? "錄音區" : "音效區");
function zoneIn(v: unknown): Zone | undefined {
  if (!given(v)) return undefined;
  if (v !== "voice" && v !== "audio") throw new ToolError("zone 要是 voice（錄音）或 audio（音效，配樂也放這裡）。");
  return v;
}

/** 第幾條軌（從 1 算，1 是主軌）。 */
function trackOf(tl: Timeline, v: unknown): Track {
  const n = int(v);
  const x = n === null ? undefined : tl.tracks[n - 1];
  if (!x) throw new ToolError(`track 要是 1 到 ${tl.tracks.length}（1 是主軌）。`);
  return x;
}

function clipOf(tl: Timeline, v: unknown) {
  const f = findClip(tl, text(v, 60));
  if (!f) throw new ToolError("找不到這個片段。用 get_timeline 看現在的片段 id（剪過之後 id 會變）。");
  if (f.track.locked) throw new ToolError(`「${trackName(tl, f.track.id)}」鎖住了，請使用者先解鎖。`);
  return f;
}

const nameOf = (id: string) => useProject.getState().media.find((m) => m.id === id)?.name ?? "（檔案不在了）";

function clipLine(mediaId: string, x: Track, c: Clip, i: number): string {
  const prev = x.clips[i - 1];
  const fade = prev && (endOf(prev) > c.startMs ? endOf(prev) - c.startMs : ownXfade(prev, c));
  return [
    `  ${c.id} ${clock(c.startMs)}–${clock(endOf(c))}`,
    c.mediaId === mediaId ? "" : `「${nameOf(c.mediaId)}」`,
    c.name ? `名字「${c.name}」` : "",
    c.color !== undefined ? `${COLORS[c.color % COLORS.length].name}色` : "",
    c.gainDb ? signed(c.gainDb) : "",
    c.muted ? "靜音" : "",
    c.fadeInMs ? `淡入 ${c.fadeInMs} ms` : "",
    c.fadeOutMs ? `淡出 ${c.fadeOutMs} ms` : "",
    fade ? `跟前一段交叉淡化 ${fade} ms` : "",
  ]
    .filter(Boolean)
    .join(" ");
}

function timelineText(mediaId: string, args: Args): string {
  const { tl, d } = open(mediaId);
  const a = given(args.start) ? timeOf(args.start, "start") : 0;
  const b = given(args.end) ? timeOf(args.end, "end") : Infinity;
  let left = CLIPS_MAX;
  let more = false;
  const rows = tl.tracks.flatMap((x, i) => {
    const state = [zoneName(x), x.gainDb ? signed(x.gainDb) : "", x.muted ? "靜音" : "", x.locked ? "鎖住" : "", x.duck ? "講話時自動變小聲" : ""].filter(Boolean).join("、");
    const list = x.clips.map((c, n) => ({ c, n })).filter(({ c }) => endOf(c) > a && c.startMs < b);
    const shown = list.slice(0, left);
    more ||= shown.length < list.length;
    left -= shown.length;
    return [`${i + 1}. 「${trackName(tl, x.id)}」（${state}）${x.clips.length} 個片段`, ...shown.map(({ c, n }) => clipLine(mediaId, x, c, n))];
  });
  const { effects, stems } = useEdits.getState();
  const fx = (effects[mediaId] ?? []).map((e) => `  ${e.id} ${EFFECT_LABEL[e.kind]} ${outRuns(d, e).map((r) => `${clock(r.startMs)}–${clock(r.endMs)}`).join("、") || "（那一段剪掉了）"}`);
  const lanes = lanesOf(mediaId, stems[mediaId]).map((l) => `  ${l.id}「${l.name || (l.id === "mix" ? "混音" : `聲道 ${l.channel ?? "?"}`)}」${[l.gainDb ? signed(l.gainDb) : "", l.muted ? "靜音" : "", l.locked ? "鎖住" : "", l.patches.length ? `有 ${l.patches.length} 段另外調過` : "", l.mediaId ? "" : "空的"].filter(Boolean).join("、")}`);
  const files = useProject.getState().media.filter((m) => m.id !== mediaId && m.probe && !lanesOf(mediaId, stems[mediaId]).some((l) => l.mediaId === m.id)).map((m) => `  ${m.id}「${m.name}」長 ${formatDuration(m.probe!.duration_ms)}`);
  return [
    `${lengthLine(d)}主軌自動接合${tl.autoJoin ? "開著（剪掉就自動補上）" : "關著（剪掉會留空白）"}。`,
    `軌道：\n${rows.join("\n")}`,
    more ? `（片段太多，只列前 ${CLIPS_MAX} 個；給 start、end 看其中一段）` : "",
    fx.length ? `效果：\n${fx.join("\n")}` : "",
    lanes.length ? `分軌麥克風：\n${lanes.join("\n")}` : "",
    files.length ? `專案裡其他音檔：\n${files.join("\n")}` : "專案裡沒有其他音檔。",
  ]
    .filter(Boolean)
    .join("\n");
}

/** 「放到哪裡」：開頭、結尾、某個時間、某一句前面、某一章的前面或後面。to 給搬動用，at 是成品的幾毫秒。 */
export function spotOf(mediaId: string, args: Args): { to: Spot; at: number; say: string } {
  const { tl, d } = open(mediaId);
  const put = (to: Spot, say: string) => ({ to, at: spotAt(mediaId, to), say });
  for (const side of ["after_chapter", "before_chapter"] as const) {
    if (!given(args[side])) continue;
    const { part, rows, n } = chapterAt(mediaId, args[side], side);
    if (!rows.length) throw new ToolError(`第 ${n} 章整段剪掉了，換一章或給時間。`);
    const title = part.title || tr("第 {n} 章", { n });
    // 跟把章節拖到它的前面、後面同一格
    const list = rowsNow(mediaId, d);
    const same = (from: number | undefined) => (r: ChapterRow) => !!r.part && r.part.from === from;
    const who = given(args.chapter) ? list.findIndex(same(chapterAt(mediaId, args.chapter, "chapter").part.from)) : -1;
    const mine = list.flatMap((r, i) => (same(part.from)(r) ? [i] : []));
    return side === "after_chapter" ? put(slotSpot(mediaId, list, who, mine[mine.length - 1] + 1), tr("「{title}」後面", { title })) : put(slotSpot(mediaId, list, who, mine[0]), tr("「{title}」前面", { title }));
  }
  if (given(args.before_sentence)) {
    const { t } = need(mediaId);
    const i = sentence(t, args.before_sentence, "before_sentence");
    return put(t.sentences[i], tr("{s}前面", { s: saidLines(t, [{ from: i, to: i }]) }));
  }
  const at = text(args.at, 20) || (typeof args.at === "number" ? String(args.at) : "");
  if (at === "start") return put("start", tr("最前面"));
  if (at === "end") return put("end", tr("最後面"));
  if (!at) throw new ToolError('要講放到哪裡：at 給 "start"、"end" 或 "m:ss"，或給 before_sentence、after_chapter、before_chapter。');
  const ms = Math.min(timeOf(at, "at"), trackEnd(tl.tracks[0]));
  return put(ms, formatDuration(ms));
}

/** 一整章在成品的哪裡。散在好幾處的照先後全部列出來。 */
function wholeChapter(mediaId: string, v: unknown): Place {
  const { part, rows, n } = chapterAt(mediaId, v, "chapter");
  const title = part.title || tr("第 {n} 章", { n });
  if (!rows.length) throw new ToolError(`第 ${n} 章整段剪掉了，先放回來。`);
  return { runs: runsOfLines(mediaId, part.from, part.to), src: [cutRangeOf(need(mediaId).t, part.from, part.to)], say: tr("「{title}」", { title }) };
}

/** 複製（或搬）主軌的一段，插進主軌的另一個地方，後面往後推。 */
function copyPart(mediaId: string, args: Args): ToolOut {
  const { tl, d } = open(mediaId);
  needMain(tl);
  const move = bool(args.move) ?? false;
  const name = text(args.name, 60) || (!move && args.at === "start" ? tr("開頭精華") : "");
  if (move && name) throw new ToolError("搬移不能順便取名字，搬完再用 name_part。");
  const p = given(args.chapter) ? wholeChapter(mediaId, args.chapter) : where(mediaId, args);
  const to = spotOf(mediaId, args);
  const was = listedChapters(mediaId, d);
  // 用句子講、又已經有好幾份：拿最完整的那一份；一樣完整就拿後面的（前面的多半是複製出來的精華）
  const lines = given(args.from) && !given(args.chapter) && p.runs.length === 1 ? runsOfLines(mediaId, int(args.from)! - 1, (int(args.to) ?? int(args.from)!) - 1) : [];
  const runs = given(args.chapter) ? p.runs : lines.length === 1 ? lines : [p.runs.reduce((a, r) => (r.endMs - r.startMs >= a.endMs - a.startMs ? r : a))];
  // 照句子、照章節講的才知道是哪些字；照時間講的就照時間切
  const words = given(args.chapter) || given(args.from) ? p.src[0] : null;
  // 放在某一章旁邊不會是它自己中間：碰到自己就是本來就在那裡，或把散開的接起來
  const byChapter = given(args.after_chapter) || given(args.before_chapter);
  if (move && !byChapter && runs.some((r) => to.at > r.startMs + 1 && to.at < r.endMs - 1)) throw new ToolError("不能搬到它自己中間。");
  const color = name ? partColor(useEdits.getState().sections[mediaId] ?? []) : undefined;
  let copied = 0;
  const copy = (x: Timeline): Timeline => {
    const { tl: open, at } = openAt(x, to.at);
    const items = runs.flatMap((run) => x.tracks[0].clips.flatMap((c) => {
      const [a, b] = [Math.max(run.startMs, c.startMs), Math.min(run.endMs, endOf(c))];
      if (b - a < 20) return [];
      const { fadeInMs, fadeOutMs, xfade: _x, join: _j, name: _n, color: _c, ...rest } = c;
      return [{ ...rest, ...(name ? { name, color } : {}), inMs: c.inMs + a - c.startMs, outMs: c.inMs + b - c.startMs, ...(fadeInMs && a === c.startMs ? { fadeInMs } : {}), ...(fadeOutMs && b === endOf(c) ? { fadeOutMs } : {}) }];
    }));
    copied = items.reduce((s, c) => s + c.outMs - c.inMs, 0);
    // 每一條軌一起往後推，配樂和音效才對得上
    return ops.insertOnMain(open, items, at);
  };
  let now: Derived;
  if (move) {
    const plan = planMove(mediaId, runs, to.to, words);
    if (!plan || plan === "here") throw new ToolError("沒有變化：它本來就在那裡。");
    copied = runs.reduce((s, r) => s + r.endMs - r.startMs, 0);
    now = change(mediaId, "搬移一段", () => plan.next.timeline, "沒有變化：它本來就在那裡。", false, plan.next.sections);
  } else now = change(mediaId, "複製一段", copy, "沒有變化：那一段沒有東西可以複製。", false, tidyFor(mediaId, words, to.to));
  const len = formatLen(copied);
  const split = splitLine(splitChapters(mediaId, now, was));
  const care = split ? `${split}他要的如果是放在那一章的前面或後面，就復原再用 before_chapter 或 after_chapter 放一次；他本來就要放中間的話，跟他說一聲。` : "";
  return move
    ? { edit: true, label: tr("把{part}搬到{to}", { part: p.say, to: to.say }), text: `把${p.say}（${len}${runs.length > 1 ? `，原本散在 ${runs.length} 處，現在接在一起` : ""}）搬到${to.say}了，${tl.autoJoin ? "原本的地方接起來了" : "原本的地方留著空白（主軌自動接合關著）"}。${lengthLine(now)}${care}` }
    : { edit: true, label: tr("把{part}複製到{to}（多了 {len}）", { part: p.say, to: to.say, len }), text: `把${p.say}（${len}）複製到${to.say}了${name ? `（取名「${name}」）` : ""}，後面的往後推，原本那一段還在原位。${lengthLine(now)}${care}注意：這幾句現在有兩份，用句子編號剪掉的話兩份會一起剪；只要動其中一份就用成品時間。` };
}

function cutTime(mediaId: string, args: Args): ToolOut {
  const { tl, d } = open(mediaId);
  needMain(tl);
  const r = where(mediaId, { start: args.start, end: args.end }).runs[0];
  const keep = bool(args.keep_only) ?? false;
  const now = change(mediaId, keep ? "只保留選取" : "剪掉", (x) => (keep ? ops.cutRange(ops.cutRange(x, r.endMs, Math.max(r.endMs, d.outMs)), 0, r.startMs) : ops.cutRange(x, r.startMs, r.endMs)), "沒有變化。");
  const say = `${clock(r.startMs)}–${clock(r.endMs)}`;
  const lock = tl.tracks.some((x) => x.locked) ? "鎖住的軌道沒有跟著剪。" : "";
  return keep ? { edit: true, label: tr("只留下 {span}", { span: say }), text: `只留下 ${say}。${lengthLine(now)}${lock}` } : { edit: true, label: tr("剪掉 {span}", { span: say }), text: `剪掉了 ${say}，少了 ${formatLen(d.outMs - now.outMs)}。${lengthLine(now)}${lock}` };
}

function split(mediaId: string, args: Args): ToolOut {
  const { tl } = open(mediaId);
  const at = spotOf(mediaId, args).at;
  const x = given(args.track) ? trackOf(tl, args.track) : tl.tracks[0];
  if (x.locked) throw new ToolError(`「${trackName(tl, x.id)}」鎖住了，請使用者先解鎖。`);
  const ids = x.clips.filter((c) => c.startMs < at && endOf(c) > at).map((c) => c.id);
  change(mediaId, "分割", (y) => ops.splitAt(y, at, ids), "這裡切不了：沒有片段，或離邊緣不到 0.04 秒。");
  return { edit: true, label: tr("在 {at} 切一刀", { at: formatDuration(at) }), text: `在 ${clock(at)} 切開了，沒有剪掉東西。` };
}

function editClip(mediaId: string, args: Args): ToolOut {
  const { tl } = open(mediaId);
  const f = clipOf(tl, args.clip);
  const { clip, track } = f;
  const say = `${formatDuration(clip.startMs)}–${formatDuration(endOf(clip))}`;
  const act = text(args.action, 20);
  if (act === "delete") {
    const now = change(mediaId, "剪掉", (x) => ops.removeClips(x, [clip.id]), "沒有變化。");
    return { edit: true, label: tr("拿掉「{track}」的片段 {span}", { track: trackName(tl, track.id), span: say }), text: `拿掉了。${lengthLine(now)}` };
  }
  if (act === "join") {
    change(mediaId, "接回去", (x) => ops.mergeWithNext(x, clip.id), "這一段跟後面那一段不是切開而已，接不回去。");
    return { edit: true, label: tr("把 {at} 切開的地方接回去", { at: formatDuration(endOf(clip)) }), text: "接回去了。" };
  }
  if (act === "trim") {
    const [head, tail] = [num(args.head_ms, "head_ms") ?? 0, num(args.tail_ms, "tail_ms") ?? 0];
    if (!head && !tail) throw new ToolError("trim 要給 head_ms 或 tail_ms：正數是剪短幾毫秒，負數是拉長。");
    const dur = sourceMs(clip.mediaId);
    const now = change(mediaId, "修剪", (x) => ops.trim(ops.trim(x, clip.id, "head", head, dur), clip.id, "tail", -tail, dur), "拉不動：來源沒有更多聲音，或碰到隔壁的片段。");
    const c = findClip(now.tl, clip.id)?.clip;
    return { edit: true, label: tr("修剪「{track}」的片段 {span}", { track: trackName(tl, track.id), span: say }), text: `修好了，這一段現在是 ${c ? `${clock(c.startMs)}–${clock(endOf(c))}` : "（沒了）"}。${lengthLine(now)}` };
  }
  if (act === "move") {
    const to = given(args.track) ? trackOf(tl, args.track) : track;
    if (to.locked) throw new ToolError(`「${trackName(tl, to.id)}」鎖住了，請使用者先解鎖。`);
    if (to === tl.tracks[0] && tl.autoJoin) throw new ToolError("主軌自動接合開著：要搬主軌上的內容用 copy_part（move: true）。");
    const at = given(args.at) ? timeOf(args.at, "at") : clip.startMs;
    const now = change(mediaId, "移動片段", (x) => ops.moveClips(x, [clip.id], clip.id, { track: to.id, startMs: at }).tl, "沒有變化：它本來就在那裡。", false);
    const c = findClip(now.tl, clip.id)?.clip;
    return { edit: true, label: tr("把片段移到「{track}」{at}", { track: trackName(tl, to.id), at: formatDuration(c?.startMs ?? at) }), text: `移好了，現在是「${trackName(now.tl, to.id)}」${c ? `${clock(c.startMs)}–${clock(endOf(c))}` : ""}。${lengthLine(now)}` };
  }
  throw new ToolError("action 要是 delete、trim、move 或 join。");
}

/** 離 at 最近的那一刀（成品時間）。 */
function cutNear(d: Derived, at: number) {
  const list = d.cuts.map((c) => ({ c, at: toOut(d, c.endMs) })).filter((x) => x.at > 0 && x.at < d.outMs && Math.abs(x.at - at) <= NEAR_MS);
  return list.sort((a, b) => Math.abs(a.at - at) - Math.abs(b.at - at))[0] ?? null;
}

function adjustCut(mediaId: string, args: Args): ToolOut {
  const { tl, d } = open(mediaId);
  needMain(tl);
  const near = cutNear(d, timeOf(args.at, "at"));
  if (!near) throw new ToolError("這個時間前後 2 秒內沒有剪過的地方。");
  const say = formatDuration(near.at);
  if (bool(args.reset)) {
    if (!near.c.join) throw new ToolError("這一刀沒有調過，沒有東西可以還原。");
    revertJoin(mediaId, near.c);
    return { edit: true, label: tr("{at} 那一刀回到調整之前", { at: say }), text: `還原了。${lengthLine(derivedOf(mediaId))}` };
  }
  const moves = (["start", "end"] as const).map((side) => ({ side, ms: Math.max(-NUDGE_MAX, Math.min(NUDGE_MAX, num(args[`${side}_ms`], `${side}_ms`) ?? 0)) }));
  if (moves.every((m) => Math.abs(m.ms) < NUDGE_STEP / 2)) throw new ToolError("要給 start_ms 或 end_ms，50 的倍數：負的是早一點，正的是晚一點。");
  const before = pastNow();
  let cut = near.c;
  const done = { start: 0, end: 0 };
  for (const m of moves) {
    for (let i = 0; i < Math.round(Math.abs(m.ms) / NUDGE_STEP); i++) {
      const next = nudgeCut(mediaId, cut, m.side, m.ms > 0 ? 1 : -1);
      if (!next) break;
      cut = next;
      done[m.side] += m.ms > 0 ? NUDGE_STEP : -NUDGE_STEP;
    }
  }
  if (!done.start && !done.end) throw new ToolError("這一刀調不動：碰到前後的片段，或剪掉的只有停頓、沒有字。改用 cut_text、restore_sentences，或 cut_time。");
  mergeSince(before, "修剪");
  const what = [done.start ? `剪的開頭${done.start < 0 ? "早" : "晚"}了 ${Math.abs(done.start)} 毫秒` : "", done.end ? `剪的結尾${done.end < 0 ? "早" : "晚"}了 ${Math.abs(done.end)} 毫秒` : ""].filter(Boolean).join("，");
  return { edit: true, label: tr("微調 {at} 那一刀", { at: say }), text: `${what}。${lengthLine(derivedOf(mediaId))}` };
}

function crossfade(mediaId: string, args: Args): ToolOut {
  const { tl } = open(mediaId);
  const at = timeOf(args.at, "at");
  const ms = num(args.ms, "ms") ?? 200;
  // 每條沒鎖的軌上前後相連（或疊著）的地方；同一個位置的一起處理
  const seams = tl.tracks.flatMap((x) => (x.locked ? [] : x.clips.flatMap((c, i) => (i && endOf(x.clips[i - 1]) >= c.startMs ? [{ a: x.clips[i - 1], b: c }] : []))));
  const best = seams.reduce<number | null>((m, s) => (m === null || Math.abs(s.b.startMs - at) < Math.abs(m - at) ? s.b.startMs : m), null);
  if (best === null || Math.abs(best - at) > NEAR_MS) throw new ToolError("這個時間前後 2 秒內沒有兩段接在一起的地方。");
  const here = seams.filter((s) => s.b.startMs === best);
  const before = pastNow();
  const say = formatDuration(best);
  if (ms <= 0) {
    const had = here.filter((s) => endOf(s.a) > s.b.startMs || ownXfade(s.a, s.b) !== null);
    if (!had.length) throw new ToolError("這裡本來就沒有交叉淡化。");
    for (const s of had) setXfade(s.b.id, null);
    mergeSince(before, "拿掉交叉淡化");
    return { edit: true, label: tr("拿掉 {at} 的交叉淡化", { at: say }), text: "拿掉了，兩段直接接。" };
  }
  const ids = here.filter((s) => endOf(s.a) > s.b.startMs || ownXfade(s.a, s.b) !== null || xfadeFit(s.a, s.b, sourceMs)).map((s) => s.b.id);
  if (!ids.length) throw new ToolError(whyNoXfade(here[0].b.id));
  const fresh = here.filter((s) => ids.includes(s.b.id) && endOf(s.a) <= s.b.startMs && ownXfade(s.a, s.b) === null).map((s) => s.b.id);
  if (fresh.length) addXfade(fresh, false);
  for (const id of ids) {
    const f = findClip(timelineOf(mediaId), id);
    const a = f?.track.clips[f.index - 1];
    if (!f || !a) continue;
    if (endOf(a) > f.clip.startMs) editTimeline(mediaId, "交叉淡化", (x) => ops.setLap(x, id, ms, sourceMs), false);
    else setXfade(id, ms);
  }
  mergeSince(before, "交叉淡化");
  if (pastNow() === before) throw new ToolError("沒有變化：本來就是這個長度。");
  return { edit: true, label: tr("{at} 交叉淡化 {ms} 毫秒", { at: say, ms: Math.round(ms) }), text: `在 ${clock(best)} 加了交叉淡化，設成 ${Math.round(ms)} 毫秒（兩邊放不下的話，實際會短一點）。` };
}

function setTrack(mediaId: string, args: Args): ToolOut {
  const { tl } = open(mediaId);
  const x = trackOf(tl, args.track);
  const name = trackName(tl, x.id);
  if (bool(args.delete)) {
    if (x === tl.tracks[0]) throw new ToolError("主軌不能刪。");
    change(mediaId, "刪除音軌", (y) => ops.removeTrack(y, x.id), "這條軌鎖住了，請使用者先解鎖。", false);
    return { edit: true, label: tr("刪掉「{track}」", { track: name }), text: `刪掉了「${name}」和上面的 ${x.clips.length} 個片段（音檔還在專案裡）。` };
  }
  if (given(args.position)) {
    const to = int(args.position);
    if (x === tl.tracks[0]) throw new ToolError("主軌固定在最上面。");
    const line = audioFrom(tl);
    const [lo, hi] = zoneOf(x) === "voice" ? [2, line] : [line + 1, tl.tracks.length];
    if (to === null || to < lo || to > hi) throw new ToolError(`position 要是 ${lo} 到 ${hi}：「${name}」只能在${zoneName(x)}裡換順序。`);
    change(mediaId, "調整軌道順序", (y) => ops.reorderTrack(y, x.id, to - 1), "沒有變化：本來就在那裡。", false);
    return { edit: true, label: tr("把「{track}」移到第 {n} 條", { track: name, n: to }), text: `移好了，「${name}」現在是第 ${to} 條。` };
  }
  const gain = num(args.gain_db, "gain_db");
  const patch = {
    ...(given(args.name) ? { name: text(args.name, 40) } : {}),
    ...(gain !== undefined ? { gainDb: round1(Math.max(-60, Math.min(24, gain))) } : {}),
    ...(bool(args.muted) !== undefined ? { muted: bool(args.muted) } : {}),
    ...(bool(args.locked) !== undefined ? { locked: bool(args.locked) } : {}),
    ...(bool(args.duck) !== undefined ? { duck: bool(args.duck) } : {}),
  };
  if (!Object.keys(patch).length) throw new ToolError("要給一樣要改的：name、gain_db、muted、locked、duck、position 或 delete。");
  if (patch.duck && zoneOf(x) === "voice") throw new ToolError("這一條是錄音，不用自動變小聲。");
  const what = [patch.name ? `改名「${patch.name}」` : "", patch.gainDb !== undefined ? `音量 ${signed(patch.gainDb)}` : "", patch.muted !== undefined ? (patch.muted ? "靜音" : "取消靜音") : "", patch.locked !== undefined ? (patch.locked ? "鎖住" : "解鎖") : "", patch.duck !== undefined ? `講話時自動變小聲${patch.duck ? "打開" : "關掉"}` : ""].filter(Boolean).join("、");
  change(mediaId, "調整音軌", (y) => ops.setTrack(y, x.id, patch), "沒有變化：本來就是這樣。", false);
  return { edit: true, label: tr("「{track}」：{what}", { track: name, what }), text: `「${name}」：${what}。` };
}

function timelineOption(mediaId: string, args: Args): ToolOut {
  const { tl } = open(mediaId);
  const act = text(args.action, 30);
  if (act === "auto_join_on" || act === "auto_join_off") {
    needMain(tl);
    const on = act === "auto_join_on";
    const now = change(mediaId, "主軌自動接合", (x) => ops.setAutoJoin(x, on), `主軌自動接合本來就${on ? "開著" : "關著"}。`);
    return { edit: true, label: on ? tr("打開主軌自動接合") : tr("關掉主軌自動接合"), text: `${on ? "打開了，主軌的空白會收掉" : "關掉了，之後剪掉會留空白"}。${lengthLine(now)}` };
  }
  if (act === "close_gaps" && given(args.at)) {
    const x = given(args.track) ? trackOf(tl, args.track) : tl.tracks[0];
    if (x.locked) throw new ToolError(`「${trackName(tl, x.id)}」鎖住了，請使用者先解鎖。`);
    const gap = gapAtMs(x, timeOf(args.at, "at"));
    if (!gap) throw new ToolError("這個時間沒有空白。");
    const now = change(mediaId, "收掉空白", (y) => ops.closeGap(y, x.id, gap), "沒有變化。");
    return { edit: true, label: tr("收掉 {at} 的空白", { at: formatDuration(gap.startMs) }), text: `收掉了 ${clock(gap.startMs)}–${clock(gap.endMs)}。${lengthLine(now)}` };
  }
  if (act === "close_gaps") {
    needMain(tl);
    const now = change(mediaId, "收掉空白", ops.closeAllGaps, "主軌上沒有空白。");
    return { edit: true, label: tr("收掉主軌的空白"), text: `收掉了。${lengthLine(now)}` };
  }
  if (act === "add_track") {
    const zone = zoneIn(args.zone) ?? "audio";
    let made = "";
    const now = change(mediaId, "新增音軌", (x) => {
      const r = ops.addTrack(x, undefined, undefined, zone);
      made = r.id;
      return given(args.name) ? ops.setTrack(r.tl, r.id, { name: text(args.name, 40) }) : r.tl;
    }, "沒有變化。", false);
    return { edit: true, label: tr("多開一條音軌"), text: `在${zone === "voice" ? "錄音" : "音效"}區多了一條，是第 ${now.tl.tracks.findIndex((x) => x.id === made) + 1} 條。` };
  }
  if (act === "remove_empty_tracks") {
    change(mediaId, "刪除空的音軌", ops.removeEmptyTracks, "沒有空的音軌。", false);
    return { edit: true, label: tr("刪掉空的音軌"), text: "刪掉了。" };
  }
  throw new ToolError("action 要是 auto_join_on、auto_join_off、close_gaps、add_track 或 remove_empty_tracks。");
}

/** 第 N 句講完的地方（成品時間）。那一句複製過就用正片那一份。 */
function endOfSentence(mediaId: string, v: unknown): number {
  const { t } = need(mediaId);
  const i = sentence(t, v, "after_sentence");
  const runs = runsOf(timelineOf(mediaId), mediaId, { startMs: t.sentences[i].startMs, endMs: t.sentences[i].endMs });
  if (!runs.length) throw new ToolError(`第 ${nth(i)} 句已經剪掉了，換一句或給時間。`);
  return runs[runs.length - 1].endMs;
}

/** 對話那邊等工具最多等一分鐘；他慢慢找的話先回，選好照樣放。 */
const PICK_WAIT_MS = 50_000;
/** 一次只開一個選檔視窗：AI 一口氣要好幾個檔的時候一個接一個。 */
let picking: Promise<unknown> = Promise.resolve();

/** 專案裡沒有的音檔：打開選檔視窗，使用者選好就放到講好的位置。選檔是他自己選，取消就什麼都不做。 */
async function pickThenAdd(mediaId: string, args: Args, wait: Pick<Wait, "busy" | "onStop">): Promise<ToolOut> {
  open(mediaId);
  // 位置有問題現在就講，不要等他選完檔才說放不了
  if (given(args.after_sentence)) endOfSentence(mediaId, args.after_sentence);
  else if (given(args.at) && !["start", "end"].includes(text(args.at, 20))) timeOf(args.at, "at");
  const what = text(args.what, 30) || tr("音檔");
  let [stopped, late] = [false, false];
  wait.onStop(() => (stopped = true));
  const task = picking.then(async (): Promise<ToolOut | null> => {
    if (stopped) return null;
    wait.busy(tr("等你選檔：{what}", { what }));
    const [path] = await pickOpenFiles([{ name: tr("音訊 / 影片"), extensions: MEDIA_EXTENSIONS }]);
    if (!path || stopped) return null;
    const id = await useProject.getState().openMedia(path, { activate: false });
    if (stopped) return null;
    const before = pastNow();
    const out = withOrigin("ai", () => addAudio(mediaId, { ...args, audio: id }));
    const made = editsSince(before);
    own(made);
    if (late) toast.success(out.label);
    return { ...out, made };
  });
  picking = task.catch(() => {});
  let timer: ReturnType<typeof setTimeout> | undefined;
  const slow = new Promise<"slow">((r) => (timer = setTimeout(() => r("slow"), PICK_WAIT_MS)));
  const done = await Promise.race([task, slow]);
  clearTimeout(timer);
  if (done === "slow") {
    late = true;
    void task.catch((e) => toast.error(errMessage(e)));
    return { label: tr("等你選檔：{what}", { what }), text: `選檔視窗還開著，他還在找「${what}」。選好會自動放到你講的位置，不用再叫一次，也不要說已經放好了；其他的事先接著做。` };
  }
  if (!done) return { label: tr("沒有選檔：{what}", { what }), text: `他沒有選檔（按了取消），「${what}」沒有放。其他他要的事照樣接著做，最後跟他說這個沒放。` };
  return { ...done, text: `他選好了。${done.text}他還有要別的音檔的話，接著叫下一個。` };
}

/** 起點音量跟使用者自己放的時候一樣：錄音原音量，配樂、音效小聲。 */
function addAudio(mediaId: string, args: Args): ToolOut {
  const { tl } = open(mediaId);
  const { media } = useProject.getState();
  const q = text(args.audio, 200);
  const others = media.filter((m) => m.id !== mediaId && m.probe);
  const item = others.find((m) => m.id === q) ?? others.find((m) => m.name === q) ?? others.find((m) => q && m.name.toLowerCase().includes(q.toLowerCase()));
  if (!item) throw new ToolError(others.length ? `專案裡沒有這個音檔。有的是：${others.map((m) => `「${m.name}」`).join("、")}。都不是他要的，就給 pick: true 打開選檔視窗讓他選。` : "專案裡還沒有別的音檔。給 pick: true 打開選檔視窗，使用者選好就會直接放到你講的位置。");
  const full = Math.round(item.probe!.duration_ms);
  const [inMs, cut] = [given(args.from_time) ? timeOf(args.from_time, "from_time") : 0, given(args.length) ? timeOf(args.length, "length") : full];
  const len = Math.min(cut, full - inMs);
  if (len < 20) throw new ToolError(`這個音檔只有 ${clock(full)}。`);
  const at = given(args.after_sentence) ? "sentence" : text(args.at, 20) || "start";
  // 節目最後＝錄音區最晚結束的那一條；補錄的可能比主錄音還後面
  const over = Math.max(...tl.tracks.filter((x) => zoneOf(x) === "voice").map(trackEnd));
  const bed = at === "end" ? placeBed("outro", len, over) : null;
  const startMs = at === "start" ? 0 : bed ? bed.outStartMs : at === "sentence" ? endOfSentence(mediaId, args.after_sentence) : timeOf(args.at, "at");
  const voice = zoneIn(args.zone) === "voice";
  const music = !voice && (isMusic(len) || at === "start" || at === "end");
  const fade = Math.round(Math.max(0, Math.min(num(args.fade_ms, "fade_ms") ?? (music ? 2000 : 0), len / 3)));
  const duck = !voice && (bool(args.duck) ?? music);
  const gainDb = round1(Math.max(-60, Math.min(24, num(args.gain_db, "gain_db") ?? (voice ? 0 : at === "start" || at === "end" ? -12 : music ? -18 : -6))));
  const before = pastNow();
  placeAudio(mediaId, { mediaId: item.id, inMs, outMs: inMs + len, startMs, ...(gainDb ? { gainDb } : {}), ...(fade ? { fadeInMs: fade, fadeOutMs: fade } : {}) }, voice ? "voice" : { name: tr(music ? "配樂" : "音效"), duck });
  if (pastNow() === before) throw new ToolError("放不進去。");
  const long = at === "end" && bed?.longerThanEpisode ? "這個音樂比節目還長，會從頭蓋到尾，記得跟使用者說。" : "";
  return { edit: true, label: tr("把「{name}」放在 {at}", { name: item.name, at: formatDuration(startMs) }), text: `放好了：${clock(startMs)}–${clock(startMs + len)}，${signed(gainDb)}${fade ? `，頭尾淡化 ${fade} ms` : ""}${duck ? "，講話時自動變小聲" : ""}。${long}${lengthLine(derivedOf(mediaId))}` };
}

function editMarker(mediaId: string, args: Args): ToolOut {
  open(mediaId);
  const list = useEdits.getState().markers[mediaId] ?? [];
  const n = int(args.marker);
  const m = n === null ? undefined : list[n - 1];
  if (!m) throw new ToolError(list.length ? `marker 要是 1 到 ${list.length}（照 get_state 列的順序）。` : "現在沒有標記。");
  if (bool(args.delete)) {
    useEdits.getState().removeMarker(mediaId, m.id);
    return { edit: true, label: tr("拿掉標記「{title}」", { title: m.title }), text: "拿掉了。" };
  }
  const title = text(args.title, 60);
  const color = colorIn(args.color);
  const to = given(args.at) || given(args.before_sentence) ? spotOf(mediaId, args) : null;
  if (!title && color === undefined && !to) throw new ToolError("要給新的 title、color、at（或 before_sentence），或 delete: true。");
  const ms = to ? Math.round(toSrc(derivedOf(mediaId), to.at)) : m.ms;
  if ((title || m.title) === m.title && (color ?? m.color) === m.color && ms === m.ms) throw new ToolError("沒有變化：本來就是這樣。");
  useEdits.getState().updateMarker(mediaId, m.id, { ...(title ? { title } : {}), ...(color !== undefined ? { color } : {}), ms });
  return { edit: true, label: to ? tr("標記「{title}」移到{to}", { title: title || m.title, to: to.say }) : title ? tr("標記改成「{title}」", { title }) : tr("標記「{title}」換顏色", { title: m.title }), text: "改好了。" };
}

function showPart(mediaId: string, args: Args): ToolOut {
  if (bool(args.stop)) {
    open(mediaId);
    pause();
    return { label: tr("停止播放"), text: "停了。" };
  }
  const p = where(mediaId, args);
  const r: CutRange = p.runs[0];
  useTimeline.getState().setRange(r);
  if (bool(args.play)) {
    playRange(r.startMs, r.endMs);
    return { label: tr("播 {span} 給你聽", { span: p.say }), text: `在播 ${clock(r.startMs)}–${clock(r.endMs)}，也選起來了。` };
  }
  seek(r.startMs);
  return { label: tr("選起{span}", { span: p.say }), text: `選起來了（${clock(r.startMs)}–${clock(r.endMs)}），播放頭在開頭。` };
}

const WINDOWS = {
  export: () => openRender(),
  captions: () => openDialog("captions"),
  intro_outro: () => openDialog("introOutro"),
  glossary: () => openDialog("glossary"),
  shortcuts: () => openDialog("shortcuts"),
  sound: () => useSoundPanel.getState().show("sound"),
  effects: () => useSoundPanel.getState().show("effect"),
} as const;

function fixWords(mediaId: string, args: Args): ToolOut {
  const { t } = need(mediaId);
  if (bool(args.revert)) {
    if (!revertRun(mediaId)) throw new ToolError("回不去：上次改完之後，逐字稿又被動過了，或沒有改過。");
    return { label: tr("逐字稿改回原本的字"), text: "改回去了。" };
  }
  const [wrong, right] = [text(args.wrong, 60), text(args.right, 60)];
  if (!wrong || !right) throw new ToolError("要給 wrong（現在寫的）和 right（要改成的）。");
  const only = given(args.sentence) ? sentence(t, args.sentence, "sentence") : null;
  const all = findFixes(t, [{ right, wrongs: [{ text: wrong, ask: false }] }]).filter((f) => only === null || f.sentence === only);
  const n = fixNow(mediaId, all);
  if (!n) throw new ToolError(all.length ? "字數差太多，塞不進原本的位置，請使用者在逐字稿上改。" : `逐字稿裡找不到「${wrong}」。`);
  return { label: tr("逐字稿「{wrong}」改成「{right}」（{n} 處）", { wrong, right, n }), text: `改了 ${n} 處（第 ${[...new Set(all.map((f) => nth(f.sentence)))].slice(0, 20).join("、")} 句）。只改字，不動聲音；這不在剪輯的復原裡，要改回去再呼叫一次給 revert: true。` };
}

const S = (properties: Record<string, unknown>, required: string[] = []) => ({ type: "object", properties, ...(required.length ? { required } : {}), additionalProperties: false });
const ZONE = { type: "string", enum: ["voice", "audio"] } as const;
const AT = { type: "string", description: 'm:ss' } as const;
const FLAG = { type: "boolean" } as const;
const DB = { type: "number" } as const;

export const EDIT_TOOLS: ToolSpec[] = [
  {
    name: "get_timeline",
    description: "看時間軸：每條軌道（屬於錄音區還是音效區（配樂也在這裡）、音量、靜音、鎖）、上面的片段（id、成品起訖、音量、淡化）、加過的效果、分軌麥克風、專案裡其他音檔。片段很多時給 start、end 只看一段。",
    inputSchema: S({ start: AT, end: AT }),
    run: (id, args) => ({ label: tr("看時間軸"), text: timelineText(id, args) }),
  },
  {
    name: "copy_part",
    description: `把主軌的一段複製一份插到別的地方，後面往後推，原本的留著；move: true 就是搬過去。用句子編號把幾段放到最前面當精華，用 copy_to_front（會接在現有的精華後面）；這個用在別的位置，或用時間、選取來講的時候。${WHERE_HELP}要搬（或複製）整章就給 chapter（第幾章，照 get_state 列的），不要自己換成句子。放到哪裡：使用者講「放在某章後面／前面」就給 after_chapter 或 before_chapter（第幾章，會落在整章的尾巴或開頭，不會插進中間）；其他用 at："start"（最前面）、"end" 或 "m:ss"，或 before_sentence。`,
    inputSchema: S({ ...WHERE, chapter: LINE, at: { type: "string" }, before_sentence: LINE, after_chapter: LINE, before_chapter: LINE, move: FLAG, name: { type: "string", description: "複製出來的那一份叫什麼" } }),
    run: copyPart,
  },
  {
    name: "cut_time",
    description: "照成品時間剪掉一段（start 到 end，所有沒鎖的軌道一起剪、後面補上）。keep_only: true 是反過來，只留這一段。能用句子編號講的就用 cut_sentences，比較不會切到字。",
    inputSchema: S({ start: AT, end: AT, keep_only: FLAG }),
    run: cutTime,
  },
  { name: "split_at", description: "只切一刀，不剪掉東西。at 給成品時間，或給 before_sentence；track 是第幾條軌，不給就是主軌。", inputSchema: S({ at: AT, before_sentence: LINE, track: NUM }), run: split },
  {
    name: "edit_clip",
    description: "動一個片段（clip 是 get_timeline 列的 id）。action：delete 拿掉；trim 修頭尾（head_ms、tail_ms，正的剪短、負的拉長）；move 移到 at 或別條 track（配樂、音效、另外加的錄音用這個；搬到另一區，沒調過的音量和淡化會照那一區的樣子換）；join 把只是切開的地方跟後一段接回去。",
    inputSchema: S({ clip: { type: "string" }, action: { type: "string", enum: ["delete", "trim", "move", "join"] }, head_ms: DB, tail_ms: DB, at: AT, track: NUM }, ["clip", "action"]),
    run: editClip,
  },
  {
    name: "adjust_cut",
    description: "微調剪過的地方，讓它接得更順：at 是那一刀的成品時間，start_ms 是剪的開頭要早（負）或晚（正）幾毫秒，end_ms 是剪的結尾；50 的倍數，最多 1000。前一句尾巴被切到就 start_ms 給正的，後一句開頭被切到就 end_ms 給負的，停頓太長就反過來。reset: true 回到調整之前。",
    inputSchema: S({ at: AT, start_ms: DB, end_ms: DB, reset: FLAG }, ["at"]),
    run: adjustCut,
  },
  { name: "crossfade", description: "在 at 旁邊兩段接起來的地方加交叉淡化，或改長度；ms 是總長（預設 200），給 0 是拿掉。使用者沒要就不要自己加。", inputSchema: S({ at: AT, ms: { type: "number", minimum: 0 } }, ["at"]), run: crossfade },
  {
    name: "set_track",
    description: "改一整條軌（track 從 1 算，1 是主軌）：name、gain_db（整條的音量，不是再加多少）、muted、locked、duck（有人講話時自動變小聲，配樂用）、position 移到第幾條（只能在自己那一區裡）、delete 刪掉整條。鎖是使用者上的，他說要解才解。",
    inputSchema: S({ track: NUM, name: { type: "string" }, gain_db: DB, muted: FLAG, locked: FLAG, duck: FLAG, position: NUM, delete: FLAG }, ["track"]),
    run: setTrack,
  },
  {
    name: "timeline_option",
    description: "整條時間軸的動作：auto_join_on／auto_join_off（剪掉後要不要自動補上）、close_gaps（收掉主軌空白；給 at 就只收那一處，track 是第幾條軌）、add_track（可以給 name；zone 給 voice 是加錄音軌，不給是音效軌（放配樂也用這種））、remove_empty_tracks。",
    inputSchema: S({ action: { type: "string", enum: ["auto_join_on", "auto_join_off", "close_gaps", "add_track", "remove_empty_tracks"] }, name: { type: "string" }, zone: ZONE, at: AT, track: NUM }, ["action"]),
    run: timelineOption,
  },
  {
    name: "add_audio",
    description: '把專案裡已經有的音檔放進時間軸：預設當配樂、片頭片尾、音效；是另外錄的人聲就給 zone: voice，放進錄音區、原音量（沒有逐字稿，不會跟著主錄音一起剪）。audio 是 get_timeline 列的 id 或檔名；at 給 "start"（片頭）、"end"（片尾，結束在節目最後）或 m:ss。可以不給：gain_db、fade_ms、duck（講話時變小聲）、from_time（從音檔的哪裡開始）、length（用多長，m:ss）。要放在某一句講完的地方就給 after_sentence（句子編號），不用給 at。使用者講了放哪裡就照他的，沒講音效要放哪裡就先問。專案裡沒有他要的檔：給 pick: true（不用給 audio）和 what（要他選的是什麼，例如「片頭音樂」），會打開選檔視窗、等他選好、直接放到那個位置，再把結果告訴你。他一句話要好幾個檔，就一個一個叫，每個都要叫到，不用停下來等他說「選好了」。',
    inputSchema: S({ audio: { type: "string" }, at: { type: "string" }, gain_db: DB, fade_ms: DB, duck: FLAG, from_time: AT, length: AT, zone: ZONE, after_sentence: LINE, pick: FLAG, what: { type: "string" } }),
    run: addAudio,
    later: async (mediaId, args, wait) => {
      if (bool(args.pick)) return pickThenAdd(mediaId, args, wait);
      const before = pastNow();
      const out = addAudio(mediaId, args);
      return { ...out, made: editsSince(before) };
    },
  },
  { name: "edit_marker", description: "改標記的名字、顏色、位置（at 或 before_sentence），或拿掉（marker 是第幾個，照 get_state 列的順序，從 1 算）。", inputSchema: S({ marker: NUM, title: { type: "string" }, color: { type: "string" }, at: AT, before_sentence: LINE, delete: FLAG }, ["marker"]), run: editMarker },
  { name: "show_part", description: `在時間軸上幫使用者選起一段；play: true 就直接播給他聽，stop: true 停止播放。你自己聽不到這個。${WHERE_HELP}`, inputSchema: S({ ...WHERE, play: FLAG, stop: FLAG }), run: showPart },
  {
    name: "open_window",
    description: "打開視窗讓使用者自己按：export 輸出成品（預設就會同時存聲音檔和 SRT 字幕檔，不用另外開字幕視窗；要先設好格式、範圍、檔名就用 prepare_export）、captions 只要字幕或逐字稿（SRT、VTT、純文字）、intro_outro 片頭片尾音樂、glossary 詞表、shortcuts 快捷鍵、sound 聲音面板、effects 效果面板。輸出一定由他按，你不能替他輸出。",
    inputSchema: S({ window: { type: "string", enum: Object.keys(WINDOWS) } }, ["window"]),
    run: (id, args) => {
      open(id);
      const go = WINDOWS[text(args.window, 20) as keyof typeof WINDOWS];
      if (!go) throw new ToolError(`window 要是：${Object.keys(WINDOWS).join("、")}。`);
      go();
      return { label: tr("打開視窗"), text: "打開了，請使用者自己按。" };
    },
  },
  {
    name: "fix_words",
    description: "改逐字稿上的錯字（人名、專有名詞），整集一起改；給 sentence 就只改那一句。只改字、不動聲音。revert: true 把上一次改的改回去。",
    inputSchema: S({ wrong: { type: "string" }, right: { type: "string" }, sentence: LINE, revert: FLAG }),
    run: fixWords,
  },
];

