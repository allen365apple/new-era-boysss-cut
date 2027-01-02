// 最後更新：2027-01-02 17:03（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：拉章節邊界放開才寫進專案
// 在時間軸上做的每一件事：剪、切、修、搬、貼、音量、接點、標記。
// 直接操作 store，滑鼠、快捷鍵、選單、逐字稿、章節共用。鎖住的軌道動不了時講一聲。
import { explainXfadeOnce } from "./xfadeHint";
import { baseOf, coverage, cutWordIds, wordCut, wordRestore, type Cut, type CutRange } from "../analysis/cuts";
import type { JoinPlan } from "../analysis/join";
import { joinsNear, ownXfade, sameThrough, xfadeFit } from "../engine/mix";
import { heardMs, seek, seekSrc } from "../engine/player";
import { t } from "../i18n";
import { allText, blocksOf, COPY_AT, copyCut, shownOf } from "../transcript/copies";
import { cutRuns, textOfSelection, type Marked } from "../transcript/paragraphs";
import { seamOf } from "../transcript/seam";
import { useEdits } from "../store/edits";
import { shownSections, useSectionTrial } from "../store/trial";
import { useProject } from "../store/project";
import { usePlayback } from "../store/playback";
import { activeRange, selectedClips, useTimeline } from "../store/timeline";
import { useTranscript } from "../store/transcript";
import { useUi } from "../store/ui";
import { derivedOf, editTimeline, sourceMs, timelineOf } from "../tracks/current";
import { teaserAtStart } from "../analysis/shownotes";
import { derive, srcRanges, toSrc } from "../tracks/derive";
import { clipAtMs, clipId, durationOf, endOf, findClip, lenOf, MIN_CLIP_MS, type Clip, type Timeline, type Track } from "../tracks/model";
import * as ops from "../tracks/ops";
import type { Zone } from "../tracks/zones";
import { namedParts, partColor } from "../tracks/parts";
import { erase, heardIn, moveEdge, nextColor, paint, sectionRuns, SLIVER_MS, upTo, type Heard, type Section } from "../tracks/sections";
import { copyToClipboard, toast } from "../ui";
import { withOrigin } from "../journal/store";
import { clearSelectedLane, laneSource, muteSelectedLane } from "../stems/actions";
import { clipsSaid, heardAt, saidIn, stepName } from "./said";
import { planAudio, planVoice, type AudioTrack, type Placed } from "./mediaPlan";

const active = () => useProject.getState().activeMediaId;
const transcriptOf = (id: string) => useTranscript.getState().byMedia[id] ?? null;
const sel = useTimeline.getState;

const LOCKED = "這一軌鎖住了";

/** 改目前的時間軸（一筆復原）。沒有改到、又碰到鎖住的軌道就講原因。 */
function change(label: string, fn: (tl: Timeline, id: string) => Timeline, follow = true, touched: readonly Track[] = [], merge?: string): boolean {
  const id = active();
  if (!id) return false;
  const done = editTimeline(id, label, (tl) => fn(tl, id), follow, merge);
  if (!done && touched.some((x) => x.locked)) toast.info(t(LOCKED));
  return done;
}

const tracksWith = (tl: Timeline, ids: readonly string[]) => tl.tracks.filter((x) => x.clips.some((c) => ids.includes(c.id)));

/** 這段來源裡有沒有還聽得到的字。 */
function hasWordIn(id: string): (r: CutRange) => boolean {
  const words = transcriptOf(id)?.words ?? [];
  return (r) => cutWordIds(words, r).length > 0;
}

const withoutJoin = (tl: Timeline, which: (c: Clip) => boolean): Timeline => ({
  ...tl,
  tracks: tl.tracks.map((x) => (x.clips.some((c) => c.join && which(c)) ? { ...x, clips: x.clips.map(({ join, ...c }) => (join && !which(c) ? { ...c, join } : c)) } : x)),
});

// ---- 剪掉、放回來 ----

/** 剪掉主錄音的幾段（來源時間），後面自動接上。本來就都剪掉了回 false。 */
export function cutRanges(mediaId: string, ranges: readonly CutRange[], label = stepName("cut", saidIn(mediaId, ranges))): boolean {
  const done = editTimeline(mediaId, label, (tl) => ops.rememberRemoved(tl, ops.cutSource(tl, mediaId, ranges, hasWordIn(mediaId)), mediaId, ranges));
  if (!done && timelineOf(mediaId).tracks[0].locked) toast.info(t(LOCKED));
  return done;
}

/** 剪掉成品的這一段。同一段錄音別的地方還有的話，那一份不動。 */
export const cutOut = (mediaId: string, out: CutRange, label: string): boolean => {
  const done = editTimeline(mediaId, label, (tl) => ops.cutRange(tl, out.startMs, out.endMs));
  if (!done && timelineOf(mediaId).tracks[0].locked) toast.info(t(LOCKED));
  return done;
};

/** 這幾段剪掉之後成品多長（只算，不動時間軸）。 */
export const outAfterCut = (mediaId: string, ranges: readonly CutRange[]): number => durationOf(ops.cutSource(timelineOf(mediaId), mediaId, ranges, hasWordIn(mediaId)));

/**
 * 把主軌上的幾段複製到最前面當精華；正片裡的原位不動，後面整個往後推。
 * 前面已經有精華就接在它後面。段落裡剪掉過的地方不會帶過去。
 * 複製出來的那一份取名「開頭精華」、換一個跟章節不一樣的顏色（前面已經有精華就跟它同名同色）。
 */
export function copyToFront(mediaId: string, ranges: readonly CutRange[], title = ""): boolean {
  const tl = timelineOf(mediaId);
  const at = teaserAtStart(derivedOf(mediaId).keeps)?.endMs ?? 0;
  const front = at ? namedParts(tl).find((p) => p.startMs < at && p.endMs >= at - 1) : undefined;
  const name = title || front?.name || t("開頭精華");
  const color = front?.color ?? partColor(sectionsOf(mediaId));
  const hasWord = hasWordIn(mediaId);
  const put = ranges.flatMap((r) =>
    tl.tracks[0].clips.flatMap((c) => {
      const inMs = Math.max(c.inMs, r.startMs);
      const outMs = Math.min(c.outMs, r.endMs);
      if (c.mediaId !== mediaId || c.muted || endOf(c) <= at || outMs <= inMs) return [];
      // 前後的字都剪掉了、只剩一點停頓的碎片不帶
      if (!hasWord({ startMs: inMs, endMs: outMs })) return [];
      const { fadeInMs: _in, fadeOutMs: _out, xfade: _x, join: _j, ...rest } = c;
      return [{ ...rest, name, color, inMs, outMs }];
    }),
  );
  if (tl.tracks[0].locked) toast.info(t(LOCKED));
  return editTimeline(mediaId, "精華放到最前面", (x) => {
    const next = ops.insertOnMain(x, put, at);
    // 前面那一份還沒有自己的顏色（舊專案）：接上去的時候一起換，才會是同一段
    return next !== x && front && front.color === undefined && front.name === name ? ops.setClip(next, front.ids, { color }) : next;
  }, false);
}

/** 剪掉幾個字：前後的停頓一起處理乾淨。 */
export const cutWords = (mediaId: string, range: CutRange): boolean => withOrigin("words", () => cutRanges(mediaId, [wordCut(transcriptOf(mediaId), derivedOf(mediaId).cuts, range)]));

/**
 * 把主錄音的一段放回來。那裡沒有剪過回 false。
 * asBefore：只回到剪掉它之前的樣子，更早就剪掉的不跟著回來（章節用；range 要跟當初剪的一樣）。
 */
export function restoreRange(mediaId: string, range: CutRange, { words = false, asBefore = false }: { words?: boolean; asBefore?: boolean } = {}): boolean {
  const { cuts } = derivedOf(mediaId);
  const r = words ? wordRestore(transcriptOf(mediaId), cuts, range) : range;
  const hits = (x: CutRange) => x.startMs < r.endMs && x.endMs > r.startMs;
  const joined = cuts.filter((c) => c.join && hits(c));
  // 接順的時候多剪的，跟著原本要剪的那段一起回來
  const extra = joined
    // 手動調過的：只放回幾個字時，要放多少 wordRestore 已經算好了
    .filter((c) => hits(baseOf(c)) && !(words && c.join?.hand))
    .flatMap((c) => {
      const b = baseOf(c);
      // 只放回其中一截，另一頭手動調好的不要動
      const head = !c.join?.hand || r.startMs <= b.startMs + 1;
      const tail = !c.join?.hand || r.endMs >= b.endMs - 1;
      return [
        { startMs: c.startMs, endMs: head ? Math.min(c.endMs, b.startMs) : c.startMs },
        { startMs: tail ? Math.max(c.startMs, b.endMs) : c.endMs, endMs: c.endMs },
      ];
    });
  const ends = new Set(joined.map((c) => c.endMs));
  const done = editTimeline(mediaId, stepName("back", saidIn(mediaId, [r], { gone: true })), (tl) => {
    const next = extra.filter((x) => x.endMs > x.startMs).reduce((x, y) => ops.restoreSource(x, mediaId, y, sourceMs(mediaId)), ops.restoreSource(tl, mediaId, r, sourceMs(mediaId), asBefore));
    // 剩下還剪著的已經不是 AI 接的那一刀
    return next === tl || !ends.size ? next : withoutJoin(next, (c) => c.mediaId === mediaId && ends.has(c.inMs));
  });
  if (!done && timelineOf(mediaId).tracks[0].locked) toast.info(t(LOCKED));
  return done;
}

/** 剪掉精華（複製出來的那一份）裡的幾個字：只剪那一份，正片不動；其他軌跟著內容移。r 是成品時間。 */
function cutCopied(mediaId: string, r: CutRange): boolean {
  const tr = transcriptOf(mediaId);
  const d = derivedOf(mediaId);
  const c = tr ? copyCut(shownOf(tr, d), d, r) : r;
  return withOrigin("words", () => change(stepName("cut", heardAt(mediaId, [r])), (x) => ops.cutOnTrack(x, x.tracks[0].id, c.startMs, c.endMs), true, d.tl.tracks.slice(0, 1)));
}

/** Delete：剪掉選到的字、範圍或片段；選的是空白就收掉。 */
export function deleteSelected(): boolean {
  const id = active();
  const s = sel();
  if (!id) return false;
  const tl = timelineOf(id);
  // 分軌拆開時選的是其中一條的一段：只有那一條在那裡沒聲音，片段不動、後面不補上來
  if (s.lane) return muteSelectedLane();
  let done: boolean;
  // 選著交叉淡化：拿掉的是淡化。自己加的把記號拿掉；疊出來的兩段各修到正中間，直接接
  if (s.seam) done = change("拿掉交叉淡化", (x) => dropXfade(x, s.seam!), false, tracksWith(tl, [s.seam]));
  else if (s.gap) done = change("收掉空白", (x) => ops.closeGap(x, s.gap!.track, s.gap!), true, tl.tracks.filter((x) => x.id === s.gap!.track));
  else if (s.words) done = cutWords(id, s.words);
  else if (s.range?.word) done = cutCopied(id, s.range);
  else if (s.range) done = change(stepName("cut", heardAt(id, [s.range])), (x) => ops.cutRange(x, s.range!.startMs, s.range!.endMs), true, tl.tracks);
  else done = s.clips.length > 0 && change(stepName("cut", clipsSaid(id, selectedClips())), (x) => ops.removeClips(x, s.clips), true, tracksWith(tl, s.clips));
  if (done) sel().clearSelection();
  return done;
}

/** 只留下選到的，其他剪掉。 */
export function keepOnly(): boolean {
  const s = sel();
  const r = activeRange(s);
  if (!r) return false;
  const done = change("只保留選取", (tl) => {
    if (!s.clips.length) return ops.cutRange(ops.cutRange(tl, r.endMs, Math.max(r.endMs, ...tl.tracks.flatMap((x) => x.clips.map(endOf)))), 0, r.startMs);
    const rows = tracksWith(tl, s.clips);
    return ops.removeClips(tl, rows.flatMap((x) => x.clips.map((c) => c.id)).filter((c) => !s.clips.includes(c)));
  });
  if (done) sel().clearSelection();
  return done;
}

/**
 * 選到的地方在主錄音的哪裡。選範圍時，順序沒有被調換過就是連續的一段（中間剪掉的也算在內）；
 * 選片段時一段算一段，前後連著選的才併在一起。
 * bodyOnly：不算複製出來的那一份（精華）。
 */
export function selectedSource(bodyOnly = false): CutRange[] {
  const id = active();
  const s = sel();
  if (!id) return [];
  if (s.words) return [s.words];
  if (s.clips.length) {
    const { copies } = derivedOf(id);
    const want = new Set(bodyOnly ? s.clips.filter((c) => !copies.has(c)) : s.clips);
    const out: CutRange[] = [];
    for (const x of timelineOf(id).tracks) {
      let last: CutRange | null = null;
      for (const c of x.clips) {
        if (!want.has(c.id) || c.mediaId !== id) last = null;
        else if (last && c.inMs >= last.endMs) last.endMs = c.outMs;
        else out.push((last = { startMs: c.inMs, endMs: c.outMs }));
      }
    }
    return out;
  }
  const r = activeRange(s);
  const d = derivedOf(id);
  const out: CutRange[] = [];
  for (const x of r ? srcRanges(d, r, bodyOnly) : []) {
    const last = out[out.length - 1];
    // 中間是剪掉的才併起來；是搬到別處的，那一塊沒有選到
    if (last && x.startMs >= last.endMs && (x.startMs - last.endMs < 1 || coverage(d.cuts, { startMs: last.endMs, endMs: x.startMs }) >= 0.999)) last.endMs = x.endMs;
    else out.push({ ...x });
  }
  return out;
}

/** 選到的地方在逐字稿上標哪裡。跳著選好幾段的不標；選到精華就標精華自己的那一段字，不標正片。 */
export function markedInText(): Marked | null {
  const id = active();
  const s = sel();
  if (s.words) return s.words;
  if (!id || !(s.clips.length || s.range)) return null;
  const src = selectedSource(true);
  const body: Marked | null = src.length === 1 ? src[0] : src.length && s.range ? { ...src[0], parts: src } : null;
  const d = derivedOf(id);
  if (!d.copies.size) return body;
  let r: CutRange | null = s.range;
  if (s.clips.length) {
    const row = d.tl.tracks[0].clips;
    const at = row.flatMap((c, i) => (d.copies.has(c.id) && s.clips.includes(c.id) ? [i] : []));
    const [a, b] = [at[0], at[at.length - 1]];
    r = at.length && b - a === at.length - 1 ? { startMs: row[a].startMs, endMs: endOf(row[b]) } : null;
  }
  if (!r || !d.keeps.some((k) => d.copies.has(k.clipId) && k.outStartMs < r.endMs && k.outEndMs > r.startMs)) return body;
  const also = { startMs: COPY_AT + r.startMs, endMs: COPY_AT + r.endMs };
  return body ? { ...body, also } : also;
}

export function selectionHasCut(): boolean {
  const id = active();
  return !!id && selectedSource(true).some((r) => coverage(derivedOf(id).cuts, r) > 0);
}

/** 把選取裡剪掉的放回來。只對正片：精華裡剪掉的要用復原。 */
export function restoreSelected(): boolean {
  const id = active();
  const words = !!sel().words;
  if (!id) return false;
  if (sel().lane) return clearSelectedLane();
  const done = selectedSource(true).reduce((d, r) => restoreRange(id, r, { words }) || d, false);
  if (done) sel().clearSelection();
  return done;
}

// ---- 分割、修剪 ----

/** 播放線下面的片段：選到的優先，再來主軌，再來其他軌。 */
function underPlayhead(tl: Timeline, at: number): Clip[] {
  const picked = selectedClips().filter((c) => c.startMs < at && endOf(c) > at);
  if (picked.length) return picked;
  for (const x of tl.tracks) {
    const c = clipAtMs(x, at);
    if (c) return [c];
  }
  return [];
}

/** 播放線正好在切口上。 */
export function onSeam(): boolean {
  const id = active();
  const at = heardMs();
  return !!id && timelineOf(id).tracks.some((x) => x.clips.some((c) => Math.abs(c.startMs - at) < MIN_CLIP_MS || Math.abs(endOf(c) - at) < MIN_CLIP_MS));
}

/** 在播放線切一刀。切不了（離邊緣太近、沒有片段）回 false。 */
export function splitAtPlayhead(): boolean {
  const id = active();
  if (!id) return false;
  const at = heardMs();
  const tl = timelineOf(id);
  const ids = underPlayhead(tl, at).map((c) => c.id);
  if (tracksWith(tl, ids).some((x) => x.locked)) {
    toast.info(t(LOCKED));
    return true;
  }
  const done = change("分割", (x) => ops.splitAt(x, at, ids));
  // 原本選著的片段現在是兩段：不清掉的話，接著按 Delete 會兩段一起不見
  if (done) sel().clearSelection();
  // 切下去的地方剛好被播放線蓋住：閃一下才看得出真的切了
  if (done) sel().flashAt(at);
  return done;
}

/** 右鍵的「在這裡切一刀」。 */
export const splitClip = (id: string, ms: number): boolean => {
  const media = active();
  const done = !!media && change("分割", (x) => ops.splitAt(x, ms, [id]), true, tracksWith(timelineOf(media), [id]));
  if (done) sel().flashAt(ms);
  return done;
};

/**
 * 剪掉播放線到這一段開頭（before）或結尾（after）之間的內容。
 * 主軌一定補上，不看「自動接合」：按這個鍵就是要剪掉一段再接起來。
 */
export function trimToPlayhead(side: "before" | "after"): boolean {
  const id = active();
  if (!id) return false;
  const at = heardMs();
  const tl = timelineOf(id);
  const c = underPlayhead(tl, at)[0];
  if (!c) return false;
  const row = findClip(tl, c.id)!.track;
  const dur = sourceMs(c.mediaId);
  const join = row.kind === "main";
  return change("修剪", (x) => (side === "before" ? ops.trim(x, c.id, "head", at - c.startMs, dur, join) : ops.trim(x, c.id, "tail", at - endOf(c), dur, join)), true, [row]) || !!row.locked;
}

// ---- 複製、貼上、換軌 ----

interface Item {
  clip: Clip;
  row: number;
  /** 從哪一條拿的：之後多開了別的軌，第幾條會變。 */
  track: string;
}
let clipboard: Item[] = [];

/** 選到的東西變成一份可以貼的片段；選的是範圍就只拿範圍裡的。 */
function pick(tl: Timeline): Item[] {
  const s = sel();
  const r = s.clips.length ? null : s.gap ? null : activeRange(s);
  return tl.tracks.flatMap((x, row) =>
    x.clips.flatMap((c) => {
      if (!r) return s.clips.includes(c.id) ? [{ clip: c, row, track: x.id }] : [];
      const a = Math.max(r.startMs, c.startMs);
      const b = Math.min(r.endMs, endOf(c));
      return b - a >= 20 ? [{ clip: { ...c, inMs: c.inMs + a - c.startMs, outMs: c.inMs + b - c.startMs, startMs: a }, row, track: x.id }] : [];
    }),
  );
}

export function copySelected(): boolean {
  const id = active();
  const list = id ? pick(timelineOf(id)) : [];
  if (list.length) clipboard = list;
  return list.length > 0;
}

/** 複製。在逐字稿上選的字，文字也放進系統剪貼簿，可以貼到別的程式；時間軸上照樣能貼成片段。 */
export function copyWithText(): void {
  copySelected();
  const id = active();
  const { words, range } = sel();
  const tr = id ? transcriptOf(id) : null;
  const marked = words || range?.word ? markedInText() : null;
  if (!id || !marked || !tr) return;
  const d = derivedOf(id);
  const text = textOfSelection(allText(tr, shownOf(tr, d)), marked, new Set(d.cuts.flatMap((c) => c.wordIds)), useUi.getState().textView === "para", blocksOf(tr, shownOf(tr, d), d));
  if (text) void copyToClipboard(text);
}

export const canPaste = (): boolean => clipboard.length > 0;

function put(from: readonly Item[], at: number, label: string): boolean {
  const id = active();
  if (!id || !from.length) return false;
  let tl = timelineOf(id);
  const items = from.map((x) => {
    const row = tl.tracks.findIndex((t) => t.id === x.track);
    return { clip: x.clip, row: row < 0 ? x.row : row };
  });
  const top = Math.min(...items.map((x) => x.row));
  const need = Math.max(...items.map((x) => x.row)) + 1;
  while (tl.tracks.length < need) tl = ops.addTrack(tl).tl;
  const r = ops.paste(tl, items, at, tl.tracks[top].id);
  if (!r.ids.length) {
    toast.info(t(LOCKED));
    return false;
  }
  change(label, () => r.tl, false);
  sel().setClips(r.ids);
  return true;
}

/** 貼在播放線的位置。 */
export const pasteAtPlayhead = (): boolean => put(clipboard, heardMs(), "貼上");

/** 緊接在後面再放一份。 */
export function duplicateSelected(): boolean {
  const id = active();
  if (!id) return false;
  const tl = timelineOf(id);
  const items = pick(tl);
  if (!items.length) return false;
  const end = Math.max(...items.map((x) => endOf(x.clip)));
  // 主軌自動接合時指在最後一格，才會接在這一段後面而不是切開下一段
  return put(items, tl.autoJoin && items.some((x) => x.row === 0) ? end - 1 : end, "複製一份");
}

/** 選到的片段移到上面或下面那一條軌；下面沒有軌道了就多開一條。 */
export function moveToTrack(dir: 1 | -1): boolean {
  const id = active();
  const picked = selectedClips();
  if (!id || !picked.length) return false;
  let tl = timelineOf(id);
  const lead = picked[0];
  const row = findClip(tl, lead.id)!.trackIndex + dir;
  if (row < 0) return false;
  if (row >= tl.tracks.length) tl = ops.addTrack(tl).tl;
  return dropClips(tl, picked.map((c) => c.id), lead.id, { track: tl.tracks[row].id, startMs: lead.startMs }, false);
}

/** 拖的是哪一段。 */
function movedName(base: Timeline, lead: string): string {
  const [id, c] = [active(), findClip(base, lead)?.clip];
  const s = id && c ? clipsSaid(id, [c]) : "";
  return s ? t("移動{s}", { s }) : "移動片段";
}

/** 把片段放到新的位置（拖曳放開、換軌）。base 是已經加好新軌道的時間軸。 */
export function dropClips(base: Timeline, ids: readonly string[], lead: string, drop: ops.Drop, copy: boolean): boolean {
  const r = ops.moveClips(base, ids, lead, drop, copy);
  if (r.tl === base) return false;
  const done = change(copy ? "複製片段" : movedName(base, lead), () => r.tl, false);
  if (done) sel().setClips(r.ids);
  return done;
}

/**
 * 整群左右搬 by 毫秒，不換軌。主軌自動接合開著時主軌會自己靠回去，別軌卻照搬，聲音就對不齊了：
 * 主軌沒有跟著搬同樣多就整群都不動，stuck = true。
 */
export function moveGroup(base: Timeline, ids: readonly string[], lead: string, by: number): { tl: Timeline; ids: string[]; stuck: boolean } {
  const f = findClip(base, lead);
  const none = { tl: base, ids: [...ids], stuck: false };
  if (!f) return none;
  const r = ops.moveClips(base, ids, lead, { track: f.track.id, startMs: f.clip.startMs + by });
  const moved = (findClip(r.tl, lead)?.clip.startMs ?? 0) - f.clip.startMs;
  const want = f.trackIndex ? moved : Math.round(by);
  const main = base.tracks[0];
  const torn = !main.locked && main.clips.some((c) => ids.includes(c.id) && Math.abs((findClip(r.tl, c.id)?.clip.startMs ?? 0) - c.startMs - want) > 1);
  return base.autoJoin && torn ? { ...none, stuck: true } : { ...r, stuck: false };
}

/** 整群拖曳放開。被自動接合擋住就說一聲，給一顆按鈕：關掉自動接合再搬，一次復原兩件事一起回來。 */
export function dropGroup(base: Timeline, ids: readonly string[], lead: string, by: number): boolean {
  const go = (from: Timeline) => {
    const r = moveGroup(from, ids, lead, by);
    const done = r.tl !== base && change(movedName(base, lead), (tl) => (tl === base ? r.tl : tl), false);
    if (done) sel().setClips(r.ids);
    return done;
  };
  if (!moveGroup(base, ids, lead, by).stuck) return go(base);
  toast.info(t("主軌自動接合開著，整群搬不動"), { label: t("關掉再搬"), onClick: () => void go(ops.setAutoJoin(base, false)) });
  return false;
}

/** 拖曳放開：把拖的時候看到的樣子存起來。拖到一半剪輯被別的動作改掉了就不算。 */
/** 拿掉接點上的交叉淡化，不管是自己加的還是兩段疊出來的。後面的片段不動。 */
const dropXfade = (tl: Timeline, id: string): Timeline => ops.setLap(ops.setXfade(tl, id, null), id, 0, sourceMs);

/** 接點的交叉淡化：定長度，null = 拿掉。id 是接點後面那一段。 */
export function setXfade(id: string, ms: number | null): boolean {
  return change(ms ? "交叉淡化" : "拿掉交叉淡化", (x) => (ms ? ops.setXfade(x, id, ms) : dropXfade(x, id)), false);
}

/** 播放線離接點這麼近以內，按一下就加在那個接點。 */
const NEAR_JOIN_MS = 2000;

/**
 * 加上交叉淡化（0.2 秒，放不下就縮；檔案的頭尾沒有多的聲音可以借，就讓後面那段往前疊）。不指定就加在播放線旁邊的接點，每條軌同一個位置的一起加；
 * 已經加過的不動。沒有加到任何一個回 false。
 */
export function addXfade(at?: readonly string[], byHand = true): boolean {
  const id = active();
  if (!id) return false;
  const tl = timelineOf(id);
  const ids = at ?? joinsNear(tl, usePlayback.getState().outMs, NEAR_JOIN_MS, sourceMs);
  let [same, lapped] = [ids.length > 0, false];
  const add = (x: Timeline, c: string) => {
    const f = findClip(x, c);
    const prev = f?.track.clips[f.index - 1];
    if (!f || !prev || ownXfade(prev, f.clip)) return x;
    const fit = xfadeFit(prev, f.clip, sourceMs);
    if (!fit) return x;
    same &&= sameThrough(prev, f.clip);
    lapped ||= fit.lap;
    return fit.lap ? ops.lapOver(x, c, fit.ms) : ops.setXfade(x, c, fit.ms);
  };
  const next = ids.reduce(add, tl);
  const done = next !== tl && change("加上交叉淡化", (x) => (x === tl ? next : x), lapped, tracksWith(tl, ids));
  // 加得上去但聽不出來，不講的話會以為壞了
  if (done && same) toast.info(t("加好了。這裡只是切開、沒剪掉東西，聽起來會一樣"));
  else if (done && byHand) explainXfadeOnce();
  return done;
}

/** 把交叉淡化加在這個接點（id 是接點後面那一段），每條軌同一個位置的一起加。這個接點加不了回 false。 */
export function addXfadeAt(id: string): boolean {
  const media = active();
  const tl = media ? timelineOf(media) : null;
  const f = tl && findClip(tl, id);
  if (!tl || !f) return false;
  const prev = f.track.clips[f.index - 1];
  // 兩段已經疊著：本來就是交叉淡化了
  if (prev && endOf(prev) > f.clip.startMs) return true;
  const ids = joinsNear(tl, f.clip.startMs, 1, sourceMs);
  if (!ids.includes(id)) return false;
  addXfade(ids);
  return true;
}

/** 這個接點為什麼加不了交叉淡化（id 是接點後面那一段）。 */
export function whyNoXfade(id: string): string {
  const media = active();
  const f = media ? findClip(timelineOf(media), id) : null;
  const [a, b] = [f?.track.clips[f.index - 1], f?.clip];
  if (a?.muted || b?.muted) return t("接點旁邊有一段是靜音的，加不了交叉淡化");
  if (a?.fadeOutMs || b?.fadeInMs) return t("這裡已經有淡入或淡出，先拉掉才能加交叉淡化");
  return t("接點旁邊的片段太短，或中間只剪掉一點點，放不下交叉淡化");
}

/** 快捷鍵、工具列用：選著接點就加在那裡，不然加在播放線旁邊的接點；加不了就講原因。 */
export function addXfadeWithToast(): void {
  const id = active();
  if (!id) return;
  const picked = sel().seam;
  if (picked) return void (addXfadeAt(picked) || toast.info(whyNoXfade(picked)));
  const near = joinsNear(timelineOf(id), usePlayback.getState().outMs, NEAR_JOIN_MS, sourceMs);
  if (!near.length) toast.info(t("播放線旁邊沒有剪接點。把播放線移到兩段中間再按，或把這個圖示拖到兩段中間"));
  else addXfade(near);
}

export function applyDraft(label: string, base: Timeline, next: Timeline, follow: boolean): void {
  change(label, (tl) => (tl === base ? next : tl), follow);
}

export const sayLocked = (): void => void toast.info(t(LOCKED));

// ---- 選取與跳轉 ----

export function selectAll(): void {
  const id = active();
  if (id) sel().setClips(timelineOf(id).tracks.flatMap((x) => (x.locked ? [] : x.clips.map((c) => c.id))));
}

/** 播放線後面（1）或前面（-1）的片段全部選起來，每一條軌都算；播放線壓著的那一段也算，鎖住的軌不選。 */
export function selectFromPlayhead(dir: 1 | -1): void {
  const at = heardMs();
  selectWhere((c) => (dir > 0 ? endOf(c) > at + 1 : c.startMs < at - 1));
}

/** 從點到的那一段往後（1）或往前（-1）全部選起來，每一條軌都算。別軌橫跨過來的（例如墊在下面的配樂）不選，搬的時候才不會把另一邊也帶走。 */
export function selectFromClip(id: string, dir: 1 | -1): void {
  const media = active();
  const f = media ? findClip(timelineOf(media), id) : null;
  if (!f) return;
  if (f.track.locked) return sayLocked();
  selectWhere((c) => (dir > 0 ? c.startMs >= f.clip.startMs - 1 : endOf(c) <= endOf(f.clip) + 1));
}

function selectWhere(hit: (c: Clip) => boolean): void {
  const id = active();
  if (!id) return;
  const { tracks } = timelineOf(id);
  const ids = tracks.flatMap((x) => (x.locked ? [] : x.clips.filter(hit).map((c) => c.id)));
  if (ids.length) sel().setClips(ids);
  else if (tracks.some((x) => x.clips.some(hit))) sayLocked();
}

export function selectAtPlayhead(): void {
  const id = active();
  const c = id ? underPlayhead(timelineOf(id), heardMs())[0] : undefined;
  if (c) sel().setClips([c.id]);
}

/** 往前、往後跳到最近的剪接點。 */
export function stepEdit(dir: 1 | -1): void {
  const id = active();
  if (!id) return;
  const at = heardMs();
  const points = timelineOf(id).tracks.flatMap((x) => x.clips.flatMap((c) => [c.startMs, endOf(c)]));
  const next = dir > 0 ? Math.min(...points.filter((p) => p > at + 5)) : Math.max(0, ...points.filter((p) => p < at - 5));
  if (Number.isFinite(next)) seek(next);
}

// ---- 音量、靜音、淡入淡出 ----

type ClipEdit = (tl: Timeline, clips: Clip[]) => Timeline;

/**
 * 對選到的片段做一件事。選的是範圍或字，就先在頭尾切開，只動主錄音的聲音。
 * 切在離邊緣太近的地方切不動，所以認片段時放寬一點。
 */
function forSelected(tl: Timeline, id: string, fn: ClipEdit): Timeline {
  const s = sel();
  if (s.clips.length) return fn(tl, selectedClips(s.clips));
  const r = activeRange(s);
  if (!r) return tl;
  const mine = (x: Timeline) => x.tracks.flatMap((row) => (row.locked ? [] : row.clips.filter((c) => c.mediaId === id && endOf(c) > r.startMs && c.startMs < r.endMs)));
  let next = tl;
  for (const ms of [r.startMs, r.endMs]) next = ops.splitAt(next, ms, mine(next).map((c) => c.id));
  const list = mine(next).filter((c) => c.startMs >= r.startMs - 40 && endOf(c) <= r.endMs + 40);
  return list.length ? fn(next, list.sort((a, b) => a.startMs - b.startMs)) : tl;
}

function onSelected(label: string, fn: ClipEdit): boolean {
  const id = active();
  return !!id && change(label, (tl) => forSelected(tl, id, fn), false, timelineOf(id).tracks);
}

const addGain =
  (db: number): ClipEdit =>
  (tl, clips) =>
    clips.reduce((x, c) => ops.setClip(x, [c.id], { gainDb: Math.round(Math.max(-60, Math.min(24, (c.gainDb ?? 0) + db)) * 10) / 10 }), tl);

export const gainSelected = (db: number): boolean => onSelected("音量", addGain(db));

/** 調完音量會變成什麼樣子，還沒套用（試聽用）。 */
export const previewGain = (mediaId: string, db: number): Timeline => forSelected(timelineOf(mediaId), mediaId, addGain(db));

/** 靜音；全部都靜音了就恢復。 */
export const muteSelected = (): boolean => onSelected("靜音", (tl, clips) => ops.setClip(tl, clips.map((c) => c.id), { muted: !clips.every((c) => c.muted) }));

const FADE_MS = 1500;

/** 開頭淡入、結尾淡出：最多 1.5 秒，短的取四分之一。已經有淡化就拿掉。 */
export const fadeSelected = (side: "in" | "out" | "both"): boolean =>
  onSelected("淡入淡出", (tl, clips) => {
    const first = clips[0];
    const last = clips.reduce((a, c) => (endOf(c) > endOf(a) ? c : a));
    const size = (c: Clip) => Math.round(Math.min(FADE_MS, lenOf(c) / 4));
    let next = tl;
    if (side !== "out") next = ops.setClip(next, [first.id], { fadeInMs: side === "in" && first.fadeInMs ? 0 : size(first) });
    if (side !== "in") next = ops.setClip(next, [last.id], { fadeOutMs: side === "out" && last.fadeOutMs ? 0 : size(last) });
    return next;
  });

// ---- 軌道 ----

/** merge：拉音量時每一格都立刻生效，但整次拖曳只算一筆復原。 */
export function setTrack(id: string, patch: Parameters<typeof ops.setTrack>[2], label: string, merge?: string): void {
  change(label, (tl) => ops.setTrack(tl, id, patch), false, [], merge);
}

/** near 有給就開在它旁邊（同一區），不然開在 zone 那一區的最後。 */
export function addTrack(near?: { id: string; where: "above" | "below" } | null, zone: Zone = "audio"): void {
  change("新增音軌", (tl) => ops.addTrack(tl, near ?? undefined, undefined, zone).tl, false);
}

export function removeTrack(id: string): void {
  const media = active();
  change("刪除音軌", (tl) => ops.removeTrack(tl, id), false, media ? timelineOf(media).tracks.filter((x) => x.id === id) : []);
}

export function removeEmptyTracks(): void {
  change("刪除空的音軌", ops.removeEmptyTracks, false);
}

export function closeAllGaps(): void {
  const id = active();
  change("收掉空白", ops.closeAllGaps, true, id ? [timelineOf(id).tracks[0]] : []);
}

export function selectTrack(track: string): void {
  const id = active();
  const x = id ? timelineOf(id).tracks.find((r) => r.id === track) : undefined;
  if (x?.locked) return sayLocked();
  if (x) sel().setClips(x.clips.map((c) => c.id));
}

export function reorderTrack(id: string, to: number): void {
  change("調整軌道順序", (tl) => ops.reorderTrack(tl, id, to), false);
}

/** 主軌自動接合。打開時中間的空白會全部收掉。 */
export function toggleAutoJoin(): void {
  const id = active();
  if (!id) return;
  const tl = timelineOf(id);
  const gaps = ops.hasGaps(tl.tracks[0]);
  change("主軌自動接合", (x) => ops.setAutoJoin(x, !x.autoJoin));
  if (!tl.autoJoin && gaps) toast.info(t("主軌的空白收掉了"));
}

/** 放一段別的音檔：找得到空位的同類軌道就放那裡，不然多開一條。track 是 "voice" 就放進錄音區。 */
export function placeAudio(mediaId: string, clip: Omit<Clip, "id">, track: AudioTrack | "voice"): void {
  const c: Clip = { ...clip, id: clipId() };
  editTimeline(mediaId, "放進音檔", (tl) => (track === "voice" ? planVoice(tl, c) : planAudio(tl, c, track)), false);
  if (active() === mediaId) sel().setClips([c.id]);
}

/** 把算好的結果存起來（一筆復原）並選起來。base 是算的時候的時間軸，之後又改過就不算。 */
export function commitMedia(base: Timeline, placed: Placed, label = "放進音檔"): boolean {
  const media = active();
  const done = !!media && editTimeline(media, label, (tl) => (tl === base ? placed.tl : tl), false);
  if (done) sel().setClips([placed.clip]);
  return done;
}

/** 切開而已的兩段接回去。 */
export const mergeClips = (id: string): boolean => change("接回去", (tl) => ops.mergeWithNext(tl, id));

export const closeGap = (track: string, gap: CutRange): boolean => change("收掉空白", (tl) => ops.closeGap(tl, track, gap));

// ---- 接點 ----

/** 主錄音原本剪掉 old，改成剪掉 next，並記下（或拿掉）AI 接順的紀錄。 */
function moveHole(mediaId: string, old: CutRange, next: CutRange, join: Clip["join"], label: string): void {
  const dur = sourceMs(mediaId);
  editTimeline(mediaId, label, (tl) => {
    let x = ops.cutSource(tl, mediaId, [next], hasWordIn(mediaId));
    if (old.startMs < next.startMs) x = ops.restoreSource(x, mediaId, { startMs: old.startMs, endMs: Math.min(old.endMs, next.startMs) }, dur);
    if (old.endMs > next.endMs) x = ops.restoreSource(x, mediaId, { startMs: Math.max(old.startMs, next.endMs), endMs: old.endMs }, dur);
    const tracks = x.tracks.map((row, i) =>
      i
        ? row
        : {
            ...row,
            clips: row.clips.map((c) => {
              if (c.mediaId !== mediaId || c.inMs !== Math.round(next.endMs)) return c;
              const { join: _old, ...rest } = c;
              return join ? { ...rest, join } : rest;
            }),
          },
    );
    return { ...x, tracks };
  });
}

/** 套用 AI 找到的接點（一筆復原）。 */
export const applyJoin = (mediaId: string, cut: Cut, plan: JoinPlan): void => withOrigin("ai-join", () => moveHole(mediaId, cut, plan.range, { base: baseOf(cut), reason: plan.reason }, "接順"));

/** 回到接順之前的範圍。 */
export const revertJoin = (mediaId: string, cut: Cut): void => withOrigin("revert", () => moveHole(mediaId, cut, baseOf(cut), undefined, "還原接點"));

/** 微調一次移多少；隔不到這麼久又按，算同一次復原。 */
const NUDGE_MS = 50;
const NUDGE_RUN_MS = 1000;
/** 兩刀之間的字都剪掉了，中間剩下不到這麼長就一起剪；更長的可能是沒寫出來的笑聲（同 wordCut）。 */
const LEFTOVER_MS = 2000;
let nudged = { at: 0, id: "", endMs: -1, n: 0 };

/**
 * 逐字稿上點開的那一刀：剪的開頭或結尾早一點（-1）、晚一點（1）。跟剪字一樣，後面一定跟著接上，
 * 不管主軌自動接合有沒有開。連著按算一次復原。
 *
 * 字的時間常常不準，所以讓他聽著調，不被旁邊的字擋住；回傳調完之後剪掉的範圍，
 * 剪掉的字可能因此多一個、少一個。調完一定還能再調，不然就不動：至少留一個剪掉的字，
 * 碰到隔壁那一刀就併成一刀。
 */
export function nudgeCut(mediaId: string, run: CutRange, side: "start" | "end", dir: 1 | -1): Cut | null {
  const was = derivedOf(mediaId);
  const seam = seamOf(was, run);
  if (!seam) return null;
  const { cut } = seam;
  const dur = sourceMs(mediaId);
  const words = transcriptOf(mediaId)?.words ?? [];
  /** 動過的那一刀現在在哪；沒有剪掉的字就是 null，接不起來 seam 是 null。gone = 剪掉的字。 */
  const look = (tl: Timeline) => {
    const d = derive(tl, mediaId, dur, words);
    const now = d.cuts.find((c) => (side === "start" ? c.endMs === cut.endMs : c.startMs === cut.startMs));
    const gone = new Set(d.cuts.flatMap((c) => c.wordIds));
    const whole = now?.wordIds.length ? cutRuns(words, gone).find((r) => r.from <= now.wordIds[0] && r.to >= now.wordIds[0]) : undefined;
    return whole ? { gone, seam: seamOf(d, whole) } : null;
  };
  const at = Date.now();
  const n = at - nudged.at < NUDGE_RUN_MS && nudged.id === `${mediaId}:${cut.startMs}` && nudged.endMs === cut.endMs ? nudged.n : nudged.n + 1;
  let next: Cut | null = null;
  const done = withOrigin("nudge", () => editTimeline(
    mediaId,
    "修剪",
    (tl) => {
      const id = side === "start" ? seam.left : seam.right;
      let x = ops.trim(tl, id, side === "start" ? "tail" : "head", dir * NUDGE_MS, dur, true);
      if (x === tl) return tl;
      let now = look(x);
      if (now && !now.seam) {
        const rest = findClip(x, id)?.clip;
        const { gone } = now;
        // 剛好剪到一半的字算剪掉了，剩下那半個不用留
        if (!rest || lenOf(rest) > LEFTOVER_MS || cutWordIds(words, { startMs: rest.inMs, endMs: rest.outMs }).some((w) => !gone.has(w))) return tl;
        x = ops.dropMain(x, id);
        now = look(x);
      }
      if (!now?.seam) return tl;
      next = now.seam.cut;
      // 記得原本剪的是哪裡：從章節放回來才會整段回來
      const bases = was.cuts.filter((c) => c.startMs < next!.endMs && c.endMs > next!.startMs).map(baseOf);
      const base = { startMs: Math.min(...bases.map((b) => b.startMs)), endMs: Math.max(...bases.map((b) => b.endMs)) };
      const same = base.startMs === next.startMs && base.endMs === next.endMs;
      return ops.setJoin(x, now.seam.right, same ? undefined : { base, reason: cut.join?.reason ?? "", hand: true });
    },
    true,
    `nudge:${n}`,
  ));
  if (done && next) {
    const { startMs, endMs } = next as Cut;
    nudged = { at, id: `${mediaId}:${startMs}`, endMs, n };
    return next;
  }
  toast.info(t(timelineOf(mediaId).tracks[0].locked ? LOCKED : "不能再移了"));
  return null;
}

// ---- 章節（塗顏色） ----

const NO_SECTIONS: Section[] = [];
export const sectionsOf = (mediaId: string): Section[] => useEdits.getState().sections[mediaId] ?? NO_SECTIONS;
const heardOn =
  (mediaId: string): Heard =>
  (r) =>
    heardIn(derivedOf(mediaId), r);

/**
 * 把選到的塗成一個章節，沒選就從上一個章節結束的地方塗到播放線。
 * color 不給就自動挑一個跟旁邊不一樣的，給 null 是拿掉顏色。停著的時候順便打開命名。
 */
export function paintSelected(color?: number | null): void {
  const id = active();
  if (!id) return;
  const s = sel();
  const list = sectionsOf(id);
  // 塗的是精華：只換那一份的顏色，不會變成改正片那一章
  const copy = pickedCopies(id);
  if (copy) return void colorPart(id, copy.ids, color === undefined ? partColor(list, copy.color) : color);
  const heard = heardOn(id);
  let ranges: CutRange[];
  if (s.lane) {
    // 分軌其中一條的一段：章節是整段節目的事，塗的是那一段時間
    ranges = laneSource(id, s.lane);
    if (!ranges.length) return void toast.info(t("只能用在主要的錄音上"));
  } else if (s.clips.length || s.range || s.words) {
    ranges = selectedSource();
    if (!ranges.length) return void toast.info(t("只能用在主要的錄音上"));
  } else {
    const to = upTo(list, toSrc(derivedOf(id), heardMs()));
    if ("at" in to) return s.setNaming(to.at.id);
    if (heard(to.range) < SLIVER_MS) return void toast.info(t("先選一段，或播到這一段的結尾"));
    ranges = [to.range];
  }
  const { commit } = useEdits.getState();
  if (color === null) return void commit(id, "拿掉章節顏色", { sections: ranges.reduce((x, r) => erase(x, r, heard), list) });
  const pick = color ?? nextColor(list, { startMs: ranges[0].startMs, endMs: ranges[ranges.length - 1].endMs });
  let next = list;
  const ids: string[] = [];
  for (const r of ranges) {
    const done = paint(next, r, pick, heard);
    next = done.list;
    ids.push(done.id);
  }
  commit(id, "上色分章節", { sections: next });
  // 播放中不跳出來搶鍵盤，之後點一下名字就能改
  if (usePlayback.getState().playing) return;
  const made = [...new Set(ids)].filter((x) => next.some((y) => y.id === x));
  s.setNaming(made[made.length - 1], made.slice(0, -1));
}

export function setSection(mediaId: string, ids: readonly string[], patch: Partial<Pick<Section, "title" | "color">>): void {
  useEdits.getState().commit(mediaId, "調整章節", { sections: sectionsOf(mediaId).map((s) => (ids.includes(s.id) ? { ...s, ...patch } : s)) });
}

/** 時間軸上的一段取名字；空的就是拿掉名字。 */
export function namePart(mediaId: string, ids: readonly string[], name: string): boolean {
  return editTimeline(mediaId, name ? "取名字" : "拿掉名字", (tl) => ops.setClip(tl, ids, name ? { name } : { name, color: undefined }), false);
}

/** 時間軸上的一段換顏色，不動正片的章節；null 是改回照章節的。 */
export function colorPart(mediaId: string, ids: readonly string[], color: number | null): boolean {
  return editTimeline(mediaId, "換顏色", (tl) => ops.setClip(tl, ids, { color: color ?? undefined }), false);
}

/** 選到的全部是複製出來的（開頭精華）：回那幾份的片段，還有現在的顏色。 */
function pickedCopies(mediaId: string): { ids: string[]; color?: number } | null {
  const s = sel();
  const { tl, copies } = derivedOf(mediaId);
  if (!copies.size || s.lane) return null;
  const main = tl.tracks[0].clips;
  const { range } = s;
  const hit = s.clips.length ? main.filter((c) => s.clips.includes(c.id)) : range ? main.filter((c) => c.startMs < range.endMs && endOf(c) > range.startMs) : [];
  if (!hit.length || (s.clips.length && hit.length !== s.clips.length) || !hit.every((c) => copies.has(c.id))) return null;
  const parts = namedParts(tl).filter((p) => p.ids.some((id) => hit.some((c) => c.id === id)));
  return { ids: [...new Set([...hit.map((c) => c.id), ...parts.flatMap((p) => p.ids)])], color: hit[0].color };
}

export function removeSection(mediaId: string, id: string): void {
  useEdits.getState().commit(mediaId, "拿掉章節顏色", { sections: sectionsOf(mediaId).filter((s) => s.id !== id) });
}

/** 拉章節的邊界：只動畫面上的那一份，放開才寫進專案（每動一格就寫，整個畫面都要跟著重算）。 */
export function dragSectionEdge(mediaId: string, id: string, side: "start" | "end", srcMs: number): void {
  useSectionTrial.setState({ now: { mediaId, base: sectionsOf(mediaId), list: moveEdge(shownSections(mediaId), id, side, srcMs, heardOn(mediaId)) } });
}

/** 放開了：復原一次就回到拉之前。 */
export function dropSectionEdge(): void {
  const { now } = useSectionTrial.getState();
  if (now?.base === sectionsOf(now?.mediaId ?? "")) useEdits.getState().commit(now.mediaId, "移動章節邊界", { sections: now.list }, false);
  useSectionTrial.setState({ now: null });
}

/** 把整個章節選起來。 */
export function selectSection(mediaId: string, id: string): void {
  const s = sectionsOf(mediaId).find((x) => x.id === id);
  if (!s) return;
  const runs = sectionRuns(derivedOf(mediaId), [s]);
  if (runs.length === 1) sel().setRange(runs[0]);
  else sel().setWords({ startMs: s.startMs, endMs: s.endMs });
}

// ---- 標記（釘在主錄音上，剪別的地方不會跑掉） ----

export function addMarkerAtPlayhead(): string | null {
  const id = active();
  if (!id) return null;
  const at = heardMs();
  // 標記就下在播放線底下，被蓋住看不出來：閃一下
  sel().flashAt(at, true);
  return useEdits.getState().addMarker(id, toSrc(derivedOf(id), at));
}

export function stepMarker(dir: 1 | -1): void {
  const id = active();
  if (!id) return;
  const at = toSrc(derivedOf(id), heardMs());
  const list = useEdits.getState().markers[id] ?? [];
  const before = list.filter((m) => m.ms < at - 5);
  const next = dir > 0 ? list.find((m) => m.ms > at + 5) : before[before.length - 1];
  if (next) seekSrc(next.ms);
}
