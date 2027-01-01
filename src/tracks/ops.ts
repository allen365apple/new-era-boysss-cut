// 最後更新：2027-01-02 06:52（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：每一首開頭配樂要的空白都留著（接起來的錄音可能各有一首）
// 時間軸能做的事，一律是「舊的進、新的出」：不碰 store、不改原本的物件，沒有變化就回同一個物件。
// 鎖住的軌道在這一層就動不了，介面只負責講原因。
import type { CutRange } from "../analysis/cuts";
import { clipAtMs, clipId, continuous, endOf, findClip, lastStartingBy, lenOf, MIN_CLIP_MS, trackEnd, trackId, type Clip, type Removed, type Timeline, type Track } from "./model";
import { copiesOf } from "./copies";
import { audioFrom, dress, welcome, zoneOf, type Zone } from "./zones";

const byStart = (a: Clip, b: Clip) => a.startMs - b.startMs || a.inMs - b.inMs;

/** 主軌哪幾段前面要替開頭配樂留空白、留多少。接起來的錄音可能各有一首。 */
type Pads = ReadonlyMap<string, number>;
function padsOf(tl: Timeline): Pads {
  const out = new Map<string, number>();
  for (const t of tl.tracks.slice(1)) for (const { cue } of t.clips) if (cue?.next && cue.gapMs) out.set(cue.next, Math.max(out.get(cue.next) ?? 0, cue.gapMs));
  return out;
}

/**
 * 從頭排一次：同一時間最多兩段，重疊不會超過任何一段的長度（超過的往後讓，不剪掉聲音）。
 * join：前後靠攏，沒有空白（只有開頭配樂要的那一塊留著）；原本就重疊的留著重疊的長度。
 */
function layout(clips: Clip[], join: boolean, pads?: Pads): Clip[] {
  const out: Clip[] = [];
  let lapBefore = 0;
  clips.forEach((c, i) => {
    let startMs = join ? 0 : c.startMs;
    if (i) {
      const p = out[i - 1];
      const want = Math.max(0, (join ? endOf(clips[i - 1]) : endOf(p)) - c.startMs);
      const lap = Math.min(want, lenOf(p) - lapBefore, lenOf(c));
      startMs = join ? endOf(p) - lap : Math.max(c.startMs, endOf(p) - lap);
      lapBefore = Math.max(0, endOf(p) - startMs);
    }
    const pad = join ? pads?.get(c.id) : undefined;
    if (pad) {
      startMs = (i ? endOf(out[i - 1]) : 0) + pad;
      lapBefore = 0;
    }
    out.push(startMs === c.startMs ? c : { ...c, startMs });
  });
  return out;
}

function clampFades(c: Clip): Clip {
  const len = lenOf(c);
  const a = c.fadeInMs ?? 0;
  const b = c.fadeOutMs ?? 0;
  if (a + b <= len) return c;
  const k = len / (a + b);
  return { ...c, fadeInMs: Math.floor(a * k), fadeOutMs: Math.floor(b * k) };
}

function tidyTrack(t: Track, join: boolean, pads?: Pads): Track {
  let clips = t.clips.filter((c) => lenOf(c) >= Math.min(MIN_CLIP_MS, 10)).map(clampFades);
  if (clips.some((c, i) => i > 0 && byStart(clips[i - 1], c) > 0)) clips.sort(byStart);
  clips = layout(clips, join, pads);
  return clips.length === t.clips.length && clips.every((c, i) => c === t.clips[i]) ? t : { ...t, clips };
}

/** 每次改完都過一次：順序、最短長度、重疊、淡化、主軌相連。 */
export function tidy(tl: Timeline): Timeline {
  const pads = padsOf(tl);
  const tracks = tl.tracks.map((t) => tidyTrack(t, tl.autoJoin && t.kind === "main", pads));
  return tracks.every((t, i) => t === tl.tracks[i]) ? tl : { ...tl, tracks };
}

/** 只換掉幾條軌的片段；鎖住的略過。都沒變就回原本的。 */
function mapTracks(tl: Timeline, fn: (t: Track) => Clip[]): Timeline {
  const tracks = tl.tracks.map((t) => {
    if (t.locked) return t;
    const clips = fn(t);
    return clips === t.clips ? t : { ...t, clips };
  });
  return tracks.every((t, i) => t === tl.tracks[i]) ? tl : tidy({ ...tl, tracks });
}

const mapClips = (tl: Timeline, ids: ReadonlySet<string>, fn: (c: Clip) => Clip) =>
  mapTracks(tl, (t) => {
    if (!t.clips.some((c) => ids.has(c.id))) return t.clips;
    const next = t.clips.map((c) => (ids.has(c.id) ? fn(c) : c));
    return next.every((c, i) => c === t.clips[i]) ? t.clips : next;
  });

// ---- 內容移到哪裡去了 ----

/**
 * 主軌改過之後，原本在 ms 的內容現在在哪。內容被剪掉了就是它後面第一段還在的內容；
 * 但後面的都沒動（剪掉的地方留著空白）就留在原地，不要跳過那塊空白。
 * 播放線、其他軌道、都靠這個跟著內容走。
 */
export function remap(before: readonly Clip[], after: readonly Clip[], ms: number): number {
  const i = lastStartingBy(before, ms);
  if (i < 0) return before.length && after.length ? Math.max(0, remap(before, after, before[0].startMs) - (before[0].startMs - ms)) : ms;
  const at = ms < endOf(before[i]) ? i : i > 0 && ms < endOf(before[i - 1]) ? i - 1 : -1;
  if (at < 0) {
    // 在空白裡或結尾之後：跟前一段的結尾保持距離
    const c = before[i];
    const end = contentAt(before, after, c, c.outMs, true) ?? remap(before, after, Math.max(c.startMs, endOf(c) - 1));
    return end + ms - endOf(c);
  }
  for (let j = at; j < before.length; j++) {
    const c = before[j];
    const src = j === at ? c.inMs + ms - c.startMs : c.inMs;
    const hit = contentAt(before, after, c, src, false);
    if (hit !== null) return j > at && hit === c.startMs ? ms : hit;
    // 這一格被剪掉了：同一段裡後面還有沒有留下來的
    let next: Clip | null = null;
    for (const x of after) if (x.mediaId === c.mediaId && x.inMs > src && x.inMs < c.outMs && (!next || x.inMs < next.inMs) && !elsewhere(before, c, x, x.inMs)) next = x;
    if (next) return next.startMs === c.startMs + next.inMs - c.inMs ? ms : next.startMs;
  }
  return after.reduce((e, c) => Math.max(e, endOf(c)), 0);
}

/**
 * x 本來就是另一份：同一段錄音複製過（開頭精華），改之前 x 就已經有 src 這裡的聲音。
 * 剪的是 from 那一份，不能因為另一份還在就跳過去。切開、接回去之後換了片段的不算。
 */
function elsewhere(before: readonly Clip[], from: Clip, x: Clip, src: number, atEnd = false): boolean {
  if (x.id === from.id) return false;
  const was = before.find((c) => c.id === x.id);
  return !!was && (atEnd ? src > was.inMs && src <= was.outMs : src >= was.inMs && src < was.outMs);
}

/** 來源時間 src 在哪裡。先找同一個片段，再找蓋得到這段來源的。atEnd：src 是片段的結尾。 */
function contentAt(before: readonly Clip[], after: readonly Clip[], from: Clip, src: number, atEnd: boolean): number | null {
  const has = (c: Clip) => c.mediaId === from.mediaId && (atEnd ? src > c.inMs && src <= c.outMs : src >= c.inMs && src < c.outMs);
  let best: Clip | null = null;
  for (const c of after) {
    if (!has(c)) continue;
    if (c.id === from.id) return c.startMs + src - c.inMs;
    if (elsewhere(before, from, c, src, atEnd)) continue;
    if (!best || Math.abs(c.startMs - from.startMs) < Math.abs(best.startMs - from.startMs)) best = c;
  }
  return best && best.startMs + src - best.inMs;
}

/** 主軌變長變短之後，其他沒鎖的軌跟著它底下的內容移；不會因此跟前一段撞在一起。 */
export function follow(before: Timeline, after: Timeline): Timeline {
  const a = before.tracks[0].clips;
  const b = after.tracks[0].clips;
  if (a === b || !a.length) return after;
  const tracks = after.tracks.map((t, i) => {
    if (i === 0 || t.locked || !t.clips.length) return t;
    let changed = false;
    let end = -Infinity;
    let oldEnd = -Infinity;
    const clips = t.clips.map((c) => {
      let startMs = Math.max(0, Math.round(remap(a, b, c.startMs)));
      if (c.startMs >= oldEnd) startMs = Math.max(startMs, end);
      oldEnd = Math.max(oldEnd, endOf(c));
      end = Math.max(end, startMs + lenOf(c));
      if (startMs === c.startMs) return c;
      changed = true;
      return { ...c, startMs };
    });
    return changed ? { ...t, clips } : t;
  });
  return tracks.every((t, i) => t === after.tracks[i]) ? after : tidy({ ...after, tracks });
}

const rippled = (before: Timeline, after: Timeline) => (after === before ? before : follow(before, after));

// ---- 分割、刪除 ----

/** 在片段內部 ms（時間軸時間）切一刀。離邊緣太近回 null。 */
function splitClip(c: Clip, ms: number): [Clip, Clip] | null {
  if (ms - c.startMs < MIN_CLIP_MS || endOf(c) - ms < MIN_CLIP_MS) return null;
  const mid = c.inMs + ms - c.startMs;
  const { fadeInMs, fadeOutMs, join, ...rest } = c;
  return [
    { ...rest, outMs: mid, ...(fadeInMs ? { fadeInMs } : {}), ...(join ? { join } : {}) },
    { ...rest, id: clipId(), inMs: mid, startMs: ms, ...(fadeOutMs ? { fadeOutMs } : {}) },
  ];
}

/** 把這幾段在 ms 切開。 */
export function splitAt(tl: Timeline, ms: number, ids: readonly string[]): Timeline {
  const want = new Set(ids);
  const at = Math.round(ms);
  return mapTracks(tl, (t) => {
    if (!t.clips.some((c) => want.has(c.id) && c.startMs < at && endOf(c) > at)) return t.clips;
    let cut = false;
    const next = t.clips.flatMap((c) => {
      const parts = want.has(c.id) ? splitClip(c, at) : null;
      if (parts) cut = true;
      return parts ?? [c];
    });
    return cut ? next : t.clips;
  });
}

/** 刪掉片段。主軌開著自動接合時後面補上，其他情況留空白。 */
export function removeClips(tl: Timeline, ids: readonly string[]): Timeline {
  const gone = new Set(ids);
  const next = mapTracks(tl, (t) => (t.clips.some((c) => gone.has(c.id)) ? t.clips.filter((c) => !gone.has(c.id)) : t.clips));
  return tl.autoJoin ? rippled(tl, next) : next;
}

/** 拿掉主軌的一段，後面一定跟著接上，不管主軌自動接合有沒有開。 */
export function dropMain(tl: Timeline, id: string): Timeline {
  const f = findClip(tl, id);
  if (!f || f.track.id !== tl.tracks[0].id) return tl;
  const x = removeClips(tl, [id]);
  return x === tl || tl.autoJoin ? x : closeGap(x, f.track.id, { startMs: f.clip.startMs, endMs: endOf(f.clip) });
}

/**
 * 定這一段跟前一段之間的交叉淡化多長（總長）。null = 拿掉。
 * 前面沒有片段就不動。
 */
export function setXfade(tl: Timeline, id: string, ms: number | null): Timeline {
  return mapTracks(tl, (t) => {
    const i = t.clips.findIndex((c) => c.id === id);
    const [prev, c] = [t.clips[i - 1], t.clips[i]];
    if (!prev || !c) return t.clips;
    const { xfade: old, ...rest } = c;
    if (ms === null ? !old : old && old.src === prev.mediaId && old.out === prev.outMs && old.in === c.inMs && old.ms === Math.max(0, Math.round(ms))) return t.clips;
    const next: Clip = ms === null ? rest : { ...rest, xfade: { src: prev.mediaId, out: prev.outMs, in: c.inMs, ms: Math.max(0, Math.round(ms)) } };
    return t.clips.map((x) => (x === c ? next : x));
  });
}

/**
 * 定這一段跟前一段疊多長（疊著的地方就是交叉淡化）。兩邊一起伸縮：疊的正中間那一點不動，別的片段也不動；
 * 0 = 不疊了，兩段各修到正中間直接接。來源沒有那麼多聲音、會碰到再隔壁的重疊，就停在放得下的地方。
 * 本來沒疊著的不動（那種接點的交叉淡化是 setXfade）。
 */
export function setLap(tl: Timeline, id: string, ms: number, durationOf: (mediaId: string) => number): Timeline {
  const f = findClip(tl, id);
  const a = f?.track.clips[f.index - 1];
  if (!f || !a || f.track.locked) return tl;
  const b = f.clip;
  const cur = endOf(a) - b.startMs;
  if (cur <= 0) return tl;
  const { clips } = f.track;
  const before = f.index > 1 ? Math.max(0, endOf(clips[f.index - 2]) - a.startMs) : 0;
  const after = clips[f.index + 1] ? Math.max(0, endOf(b) - clips[f.index + 1].startMs) : 0;
  // 一邊最多再長多少：來源的頭尾、疊的地方不能碰到再隔壁那一塊重疊
  const grow = Math.max(0, Math.floor(Math.min(durationOf(a.mediaId) - a.outMs, b.inMs, lenOf(a) - before - cur, lenOf(b) - after - cur)));
  const total = Math.min(grow * 2, Math.max(-cur, Math.round(ms) - cur));
  if (!total) return tl;
  const da = Math.round(total / 2);
  const db = total - da;
  return mapTracks(tl, (t) =>
    t.id !== f.track.id
      ? t.clips
      : t.clips.map((c) => {
          if (c === a) return { ...a, outMs: a.outMs + da };
          if (c !== b) return c;
          // 接點動過就不再是 AI 接順的那個樣子
          const { join: _drop, ...rest } = b;
          return { ...rest, inMs: b.inMs - db, startMs: b.startMs - db };
        }),
  );
}

/**
 * 讓這一段往前疊在前一段上面 ms 這麼長（疊著的地方就是交叉淡化），內容都還在，總長短了 ms。
 * 主軌開著自動接合時後面全部跟著往前；其他情況只有緊接著的那幾段跟著，免得露出一塊空白。
 * 不會碰到再隔壁的重疊；本來沒貼著的不動。
 */
export function lapOver(tl: Timeline, id: string, ms: number): Timeline {
  const f = findClip(tl, id);
  if (!f || !f.index || f.track.locked) return tl;
  const { clips } = f.track;
  const [a, b, c] = [clips[f.index - 1], f.clip, clips[f.index + 1]];
  if (endOf(a) !== b.startMs) return tl;
  const before = f.index > 1 ? Math.max(0, endOf(clips[f.index - 2]) - a.startMs) : 0;
  const after = c ? Math.max(0, endOf(b) - c.startMs) : 0;
  const by = Math.floor(Math.min(ms, lenOf(a) - before, lenOf(b) - after));
  if (by <= 0) return tl;
  const main = f.trackIndex === 0 && tl.autoJoin;
  let last = f.index;
  while (last + 1 < clips.length && (main || clips[last + 1].startMs <= endOf(clips[last]))) last++;
  const next = mapTracks(tl, (t) => (t.id !== f.track.id ? t.clips : t.clips.map((x, i) => (i < f.index || i > last ? x : { ...x, startMs: x.startMs - by }))));
  return main ? rippled(tl, next) : next;
}

/** 記下（或拿掉）這一段前面的接點調過。 */
export function setJoin(tl: Timeline, id: string, join: Clip["join"]): Timeline {
  return mapTracks(tl, (t) =>
    t.clips.map((c) => {
      if (c.id !== id || (!c.join && !join)) return c;
      const { join: _old, ...rest } = c;
      return join ? { ...rest, join } : rest;
    }),
  );
}

/** 從一串片段裡挖掉時間軸上的 [from, to)。 */
function carve(clips: readonly Clip[], from: number, to: number): Clip[] {
  return clips.flatMap((c) => {
    const end = endOf(c);
    if (end <= from || c.startMs >= to) return [c];
    const { fadeInMs, fadeOutMs, join, ...rest } = c;
    const out: Clip[] = [];
    if (from - c.startMs >= MIN_CLIP_MS) out.push({ ...rest, outMs: c.inMs + from - c.startMs, ...(fadeInMs ? { fadeInMs } : {}), ...(join ? { join } : {}) });
    if (end - to >= MIN_CLIP_MS) out.push({ ...rest, id: out.length ? clipId() : c.id, inMs: c.inMs + to - c.startMs, startMs: to, ...(fadeOutMs ? { fadeOutMs } : {}) });
    return out;
  });
}

const shiftFrom = (clips: Clip[], from: number, by: number) => (by ? clips.map((c) => (c.startMs >= from ? { ...c, startMs: c.startMs + by } : c)) : clips);

/** 剪掉時間軸上的一段（入點到出點）：每條沒鎖的軌都剪，後面整個往前補上。 */
export function cutRange(tl: Timeline, fromMs: number, toMs: number): Timeline {
  const from = Math.max(0, Math.round(fromMs));
  const to = Math.round(toMs);
  if (to <= from) return tl;
  return mapTracks(tl, (t) => {
    if (!t.clips.some((c) => endOf(c) > from)) return t.clips;
    return shiftFrom(carve(t.clips, from, to), to, from - to);
  });
}

/** 只在某一條軌上剪掉一段並補上；主軌的話其他軌跟著內容移。 */
export function cutOnTrack(tl: Timeline, track: string, fromMs: number, toMs: number): Timeline {
  const from = Math.max(0, Math.round(fromMs));
  const to = Math.round(toMs);
  if (to <= from) return tl;
  const next = mapTracks(tl, (t) => (t.id === track && t.clips.some((c) => endOf(c) > from && c.startMs < to) ? shiftFrom(carve(t.clips, from, to), to, from - to) : t.clips));
  return track === tl.tracks[0].id ? rippled(tl, next) : next;
}

/** 收掉一段空白：後面的往前補上。 */
export function closeGap(tl: Timeline, track: string, gap: CutRange): Timeline {
  const main = track === tl.tracks[0].id;
  const after = main ? tl.tracks[0].clips.find((c) => c.startMs === gap.endMs)?.id : undefined;
  const next = mapTracks(tl, (t) =>
    t.id === track
      ? shiftFrom(t.clips, gap.endMs, gap.startMs - gap.endMs)
      : // 收掉的是開頭配樂要的那一塊：配樂留在原地，變成墊在講話下面
        after && t.clips.some((c) => c.cue?.gapMs && c.cue.next === after)
        ? t.clips.map((c) => (c.cue?.gapMs && c.cue.next === after ? { ...c, cue: { ...c.cue, gapMs: 0, leadMs: c.cue.leadMs - (gap.endMs - gap.startMs) } } : c))
        : t.clips,
  );
  return track === tl.tracks[0].id ? rippled(tl, next) : next;
}

// ---- 用來源時間剪（逐字稿、章節） ----

/** 剪完剩下不到這麼長、裡面又沒有字，就一起剪掉。 */
const SLIVER_MS = 80;

/**
 * 把來源的這幾段從所有沒鎖的軌拿掉，後面補上。
 * hasWord：這段來源裡有沒有還留著的字（有的話再短也不丟）。
 */
export function cutSource(tl: Timeline, mediaId: string, ranges: readonly CutRange[], hasWord: (r: CutRange) => boolean = () => false): Timeline {
  const rs = ranges.map((r) => ({ startMs: Math.round(r.startMs), endMs: Math.round(r.endMs) })).filter((r) => r.endMs > r.startMs);
  if (!rs.length) return tl;
  const next = mapTracks(tl, (t) => {
    if (!t.clips.some((c) => c.mediaId === mediaId && rs.some((r) => r.startMs < c.outMs && r.endMs > c.inMs))) return t.clips;
    // 補上的量只往「連在一起的後面幾段」傳：其他軌上隔著空白的片段有自己的位置
    let shift = 0;
    let oldEnd = -Infinity;
    const out: Clip[] = [];
    for (const c of t.clips) {
      if (t.kind !== "main" && c.startMs > oldEnd) shift = 0;
      oldEnd = Math.max(oldEnd, endOf(c));
      let parts: CutRange[] = [{ startMs: c.inMs, endMs: c.outMs }];
      if (c.mediaId === mediaId) {
        for (const r of rs)
          parts = parts.flatMap((p) =>
            r.endMs <= p.startMs || r.startMs >= p.endMs ? [p] : [{ startMs: p.startMs, endMs: r.startMs }, { startMs: r.endMs, endMs: p.endMs }].filter((x) => x.endMs > x.startMs),
          );
        parts = parts.filter((p) => (p.startMs === c.inMs && p.endMs === c.outMs) || p.endMs - p.startMs >= SLIVER_MS || (p.endMs - p.startMs >= 10 && hasWord(p)));
      }
      const { fadeInMs, fadeOutMs, join, ...rest } = c;
      let at = c.startMs + shift;
      parts.forEach((p, i) => {
        const keepsHead = p.startMs === c.inMs;
        out.push({ ...rest, id: i ? clipId() : c.id, inMs: p.startMs, outMs: p.endMs, startMs: at, ...(fadeInMs && keepsHead ? { fadeInMs } : {}), ...(join && keepsHead ? { join } : {}), ...(fadeOutMs && p.endMs === c.outMs ? { fadeOutMs } : {}) });
        at += p.endMs - p.startMs;
      });
      shift = at - endOf(c);
    }
    return out;
  });
  return rippled(tl, next);
}

/** 正片沒有用到的來源範圍（被剪掉的部分），依時間排。只剩精華裡那一份的也算剪掉。 */
export function holesOf(tl: Timeline, mediaId: string, durationMs: number): CutRange[] {
  const copies = copiesOf(tl, mediaId);
  const used = tl.tracks.flatMap((t) => t.clips.filter((c) => c.mediaId === mediaId && !copies.has(c.id))).sort((a, b) => a.inMs - b.inMs);
  const out: CutRange[] = [];
  let at = 0;
  for (const c of used) {
    if (c.inMs > at) out.push({ startMs: at, endMs: c.inMs });
    at = Math.max(at, c.outMs);
  }
  if (durationMs > at) out.push({ startMs: at, endMs: Math.round(durationMs) });
  return out;
}

const hits = (a: CutRange, b: CutRange) => a.startMs < b.endMs && a.endMs > b.startMs;
const srcOf = (c: Clip): CutRange => ({ startMs: c.inMs, endMs: c.outMs });

/** 還有一部分沒放回來的才留著。 */
function pruneRemoved(tl: Timeline, mediaId: string): Timeline {
  if (!tl.removed) return tl;
  const holes = holesOf(tl, mediaId, Infinity);
  const left = tl.removed.filter((e) => e.clips[0].mediaId !== mediaId || holes.some((h) => hits(h, e)));
  if (left.length === tl.removed.length) return tl;
  const { removed: _old, ...rest } = tl;
  return left.length ? { ...rest, removed: left } : rest;
}

/** 記下 ranges 剪掉之前的樣子。before、after 是剪之前與之後的時間軸。 */
export function rememberRemoved(before: Timeline, after: Timeline, mediaId: string, ranges: readonly CutRange[]): Timeline {
  if (after === before) return after;
  const copies = copiesOf(before, mediaId);
  const mine = before.tracks[0].clips.filter((c) => c.mediaId === mediaId && !copies.has(c.id));
  const ins = new Set(mine.map((c) => c.inMs));
  const added = ranges.flatMap((x): Removed[] => {
    const r = { startMs: Math.round(x.startMs), endMs: Math.round(x.endMs) };
    const clips = mine.filter((c) => hits(srcOf(c), r));
    return clips.length ? [{ ...r, clips, splits: mine.map((c) => c.outMs).filter((ms) => ms >= r.startMs && ms <= r.endMs && ins.has(ms)) }] : [];
  });
  return added.length ? pruneRemoved({ ...after, removed: [...(after.removed ?? []), ...added] }, mediaId) : after;
}

/** 放回來時剩下不到這麼長的空隙，乾脆整個放回來。 */
const MIN_HOLE_MS = 20;

type Piece = Omit<Clip, "id" | "startMs">;

/** hole 放回來是哪幾塊：剪掉之前有記錄的照原樣，其他的補一段普通的（only 就不補）。 */
function piecesFor(hole: CutRange, mediaId: string, from: readonly Removed[], only: boolean): Piece[] {
  let left = [hole];
  const out: Piece[] = [];
  for (const c of from.flatMap((e) => e.clips)) {
    left = left.flatMap((x) => {
      if (!hits(srcOf(c), x)) return [x];
      const inMs = Math.max(c.inMs, x.startMs);
      const outMs = Math.min(c.outMs, x.endMs);
      const { id: _id, startMs: _at, fadeInMs, fadeOutMs, join, ...rest } = c;
      const head = inMs === c.inMs;
      out.push({ ...rest, inMs, outMs, ...(fadeInMs && head ? { fadeInMs } : {}), ...(join && head ? { join } : {}), ...(fadeOutMs && outMs === c.outMs ? { fadeOutMs } : {}) });
      return [{ startMs: x.startMs, endMs: inMs }, { startMs: outMs, endMs: x.endMs }].filter((y) => y.endMs > y.startMs);
    });
  }
  if (!only) out.push(...left.map((x) => ({ mediaId, inMs: x.startMs, outMs: x.endMs })));
  return out.sort((a, b) => a.inMs - b.inMs);
}

/**
 * 把來源的一段放回主軌：接在原本就在它前面的那段內容後面。
 * 跟前後接得起來就併成同一段，原本就切開的地方照樣切開。
 * asBefore：只回到剪掉那一刻之前的樣子，更早就剪掉的不跟著回來。
 */
export function restoreSource(tl: Timeline, mediaId: string, range: CutRange, durationMs: number, asBefore = false): Timeline {
  const main = tl.tracks[0];
  if (main.locked) return tl;
  const holes: CutRange[] = [];
  for (const h of holesOf(tl, mediaId, durationMs)) {
    let a = Math.max(h.startMs, Math.round(range.startMs));
    let b = Math.min(h.endMs, Math.round(range.endMs));
    if (b <= a) continue;
    if (a - h.startMs < MIN_HOLE_MS) a = h.startMs;
    if (h.endMs - b < MIN_HOLE_MS) b = h.endMs;
    holes.push({ startMs: a, endMs: b });
  }
  if (!holes.length) return tl;
  const near = (tl.removed ?? []).filter((e) => e.clips[0].mediaId === mediaId && holes.some((h) => hits(h, e))).reverse();
  const last = asBefore ? near.find((e) => e.startMs <= range.startMs && e.endMs >= range.endMs && e.clips.some((c) => holes.some((h) => hits(h, srcOf(c))))) : undefined;
  const splits = new Set(near.flatMap((e) => e.splits));
  const copies = copiesOf(tl, mediaId);
  let clips = main.clips.slice();
  for (const h of holes) for (const p of piecesFor(h, mediaId, last ? [last] : near, !!last)) clips = insertSource(clips, p, splits, copies);
  const next = rippled(tl, tidy({ ...tl, tracks: tl.tracks.map((t, i) => (i ? t : { ...t, clips })) }));
  return pruneRemoved(next, mediaId);
}

function insertSource(clips: Clip[], piece: Piece, splits: ReadonlySet<number>, copies: ReadonlySet<string>): Clip[] {
  const { mediaId, inMs, outMs } = piece;
  // 前面最近的內容；都沒有就放在後面最近的內容之前
  let prev = -1;
  let next = -1;
  clips.forEach((c, i) => {
    if (c.mediaId !== mediaId || copies.has(c.id)) return;
    if (c.outMs <= inMs && (prev < 0 || c.outMs > clips[prev].outMs)) prev = i;
    if (c.inMs >= outMs && (next < 0 || c.inMs < clips[next].inMs)) next = i;
  });
  const at = prev >= 0 ? prev + 1 : next >= 0 ? next : clips.length;
  const startMs = prev >= 0 ? endOf(clips[prev]) : next >= 0 ? clips[next].startMs : trackEnd({ clips });
  const len = outMs - inMs;
  let out = [...clips.slice(0, at), { ...piece, id: clipId(), startMs }, ...clips.slice(at).map((c) => ({ ...c, startMs: c.startMs + len }))];
  // 隔壁是精華就不併進去，不然會分不出哪裡是正片
  if (!splits.has(outMs) && !(at < clips.length && copies.has(clips[at].id))) out = mergeAt(out, at);
  return splits.has(inMs) || (at > 0 && copies.has(clips[at - 1].id)) ? out : mergeAt(out, at - 1);
}

/** 第 i 段跟下一段接得起來就併成一段。 */
function mergeAt(clips: Clip[], i: number): Clip[] {
  const a = clips[i];
  const b = clips[i + 1];
  if (!a || !b || !continuous(a, b) || a.fadeOutMs || b.fadeInMs) return clips;
  const joined: Clip = { ...a, outMs: b.outMs, ...(b.fadeOutMs ? { fadeOutMs: b.fadeOutMs } : {}) };
  return [...clips.slice(0, i), joined, ...clips.slice(i + 2)];
}

/** 把切開但聽起來連續的兩段接回去（移除切點）。 */
export function mergeWithNext(tl: Timeline, id: string): Timeline {
  return mapTracks(tl, (t) => {
    const i = t.clips.findIndex((c) => c.id === id);
    return i < 0 ? t.clips : mergeAt(t.clips, i);
  });
}

// ---- 修剪 ----

export type Side = "head" | "tail";

/** 主軌上這一段是不是「修了後面就跟著補」。 */
const ripples = (tl: Timeline, t: Track) => tl.autoJoin && t.kind === "main";

/**
 * 邊緣最多能拉多遠（來源時間的增減，負 = 往前）。join：關著自動接合也當作會補上。
 * 來源沒有了、碰到隔壁、只剩最短長度都會停；同一份錄音的隔壁不會被唸兩次。
 */
export function trimLimits(tl: Timeline, id: string, side: Side, durationMs: number, join = false): [number, number] {
  const f = findClip(tl, id);
  if (!f) return [0, 0];
  const { clip: c, track: t, index: i } = f;
  const before = t.clips[i - 1];
  const after = t.clips[i + 1];
  const room = lenOf(c) - MIN_CLIP_MS;
  const free = !join && !ripples(tl, t);
  // 自由擺放而且跟隔壁重疊時，不能縮到整段都在隔壁裡面
  const inner = free ? (side === "head" ? (after ? after.startMs - c.startMs : room) : before ? endOf(c) - endOf(before) : room) : room;
  if (side === "head") {
    let lo = -c.inMs;
    if (before?.mediaId === c.mediaId && before.outMs <= c.inMs) lo = Math.max(lo, before.outMs - c.inMs);
    if (free) lo = Math.max(lo, Math.min(0, (before ? endOf(before) : 0) - c.startMs));
    return [Math.min(0, lo), Math.max(0, Math.min(room, inner))];
  }
  let hi = Math.max(0, durationMs - c.outMs);
  if (after?.mediaId === c.mediaId && after.inMs >= c.outMs) hi = Math.min(hi, after.inMs - c.outMs);
  if (free && after) hi = Math.min(hi, Math.max(0, after.startMs - endOf(c)));
  return [Math.min(0, -Math.min(room, inner)), Math.max(0, hi)];
}

/** 拉邊緣。delta 是來源時間的增減；主軌自動接合時後面跟著移，其他情況另一側不動。join：關著自動接合也要補上。 */
export function trim(tl: Timeline, id: string, side: Side, delta: number, durationMs: number, join = false): Timeline {
  const [lo, hi] = trimLimits(tl, id, side, durationMs, join);
  const d = Math.round(Math.min(hi, Math.max(lo, delta)));
  const f = findClip(tl, id);
  if (!d || !f || f.track.locked) return tl;
  const push = join || ripples(tl, f.track);
  const next = mapTracks(tl, (t) => {
    if (t.id !== f.track.id) return t.clips;
    return t.clips.map((c, i) => {
      if (c.id === id) {
        if (side === "tail") return { ...c, outMs: c.outMs + d };
        const { join: _drop, ...rest } = c;
        return { ...rest, inMs: c.inMs + d, startMs: push ? c.startMs : c.startMs + d };
      }
      // 接點動過就不再是 AI 接順的那個樣子
      if (side === "tail" && i === f.index + 1) {
        const { join: _drop, ...rest } = c;
        return { ...rest, startMs: push ? c.startMs + d : c.startMs };
      }
      return push && i > f.index ? { ...c, startMs: c.startMs + (side === "tail" ? d : -d) } : c;
    });
  });
  return push ? rippled(tl, next) : next;
}

/** 拖接縫：前一段多幾毫秒、後一段就少幾毫秒，總長不變。 */
export function rollLimits(tl: Timeline, id: string, durationMs: number): [number, number] {
  const f = findClip(tl, id);
  const b = f?.track.clips[f.index + 1];
  if (!f || !b) return [0, 0];
  const a = f.clip;
  return [Math.min(0, Math.max(MIN_CLIP_MS - lenOf(a), -b.inMs)), Math.max(0, Math.min(durationMs - a.outMs, lenOf(b) - MIN_CLIP_MS))];
}

export function roll(tl: Timeline, id: string, delta: number, durationMs: number): Timeline {
  const [lo, hi] = rollLimits(tl, id, durationMs);
  const d = Math.round(Math.min(hi, Math.max(lo, delta)));
  const f = findClip(tl, id);
  if (!d || !f || f.track.locked) return tl;
  const nextId = f.track.clips[f.index + 1].id;
  return mapTracks(tl, (t) =>
    t.id !== f.track.id
      ? t.clips
      : t.clips.map((c) => {
          if (c.id === id) return { ...c, outMs: c.outMs + d };
          if (c.id !== nextId) return c;
          const { join: _drop, ...rest } = c;
          return { ...rest, inMs: c.inMs + d, startMs: c.startMs + d };
        }),
  );
}

// ---- 搬移、複製 ----

/**
 * 放進來的片段蓋掉底下的：整段蓋住的拿掉，蓋在中間的切成前後兩塊，只碰到一部分的留著重疊（交叉淡化）。
 * 原本就疊在一起的兩段又被同時蓋到時，只留離得近的那一段跟它重疊。
 */
function settle(still: readonly Clip[], put: readonly Clip[]): Clip[] {
  let out = still.slice();
  for (const m of put) {
    const [a, b] = [m.startMs, endOf(m)];
    out = out.flatMap((c) => (c.startMs >= a && endOf(c) <= b ? [] : c.startMs <= a && endOf(c) >= b ? carve([c], a, b) : [c]));
    const left = out.filter((c) => c.startMs < a && endOf(c) > a).sort((x, y) => endOf(x) - endOf(y));
    const right = out.filter((c) => c.startMs > a && c.startMs < b).sort(byStart);
    const cap = right[0]?.startMs ?? b;
    out = out.flatMap((c) => {
      const l = left.indexOf(c);
      if (l >= 0) {
        const end = l === left.length - 1 ? Math.min(endOf(c), cap) : a;
        return end - c.startMs >= MIN_CLIP_MS ? [{ ...c, outMs: c.outMs - (endOf(c) - end) }] : [];
      }
      return right.indexOf(c) > 0 ? carve([c], a, b) : [c];
    });
  }
  return [...out, ...put];
}

export interface Drop {
  /** 放到哪一條軌。 */
  track: string;
  /** 這群片段最左邊的起點。 */
  startMs: number;
}

/** 主軌自動接合時放下去的樣子：跟隔壁重疊一點（交叉淡化），或插進某兩段之間。 */
export type MainDrop = { kind: "overlap"; at: number; side: "prev" | "next"; ms: number } | { kind: "insert"; at: number };

/**
 * 一塊 [startMs, startMs + len) 拖到主軌上會怎樣。rest 是其他片段（位置還沒補上）。
 * 只蓋到隔壁不到一半 = 重疊；過了一半 = 換到它的另一邊。
 */
export function planMainDrop(rest: readonly Clip[], home: number | null, startMs: number, len: number): MainDrop {
  const mid = (c: Clip) => c.startMs + lenOf(c) / 2;
  const end = startMs + len;
  if (home !== null) {
    const prev = rest[home - 1];
    const next = rest[home];
    if (prev && startMs < endOf(prev) && startMs > mid(prev)) return { kind: "overlap", at: home, side: "prev", ms: endOf(prev) - startMs };
    if (next && end > next.startMs && end < mid(next)) return { kind: "overlap", at: home, side: "next", ms: end - next.startMs };
    if ((!prev || startMs >= endOf(prev)) && (!next || end <= next.startMs)) return { kind: "insert", at: home };
    let at = home;
    if (prev && startMs <= mid(prev)) while (at > 0 && startMs <= mid(rest[at - 1])) at--;
    else while (at < rest.length && end >= mid(rest[at])) at++;
    return { kind: "insert", at };
  }
  let at = 0;
  while (at < rest.length && startMs > mid(rest[at])) at++;
  return { kind: "insert", at };
}

/** 選到的片段裡，拿得動的（沒鎖）依時間排。 */
export function movable(tl: Timeline, ids: readonly string[]): Clip[] {
  const want = new Set(ids);
  return tl.tracks.flatMap((t) => (t.locked ? [] : t.clips.filter((c) => want.has(c.id)))).sort(byStart);
}

/** 一群片段要放到哪幾條軌：以被拖的那一段為準，其他的保持相對的軌數，超出去的靠邊。 */
function targets(tl: Timeline, clips: readonly Clip[], lead: string, to: string): Map<string, string> {
  const rows = tl.tracks.map((t) => t.id);
  const rowOf = (id: string) => findClip(tl, id)?.trackIndex ?? 0;
  const by = Math.max(0, rows.indexOf(to)) - rowOf(lead);
  return new Map(clips.map((c) => [c.id, rows[Math.min(rows.length - 1, Math.max(0, rowOf(c.id) + by))]]));
}

/**
 * 把片段搬到別的時間或別的軌。copy = 原本的留著，放下去的是新的一份。
 * lead 是滑鼠抓著的那一段，drop.startMs 是它要放的位置。
 */
export function moveClips(tl: Timeline, ids: readonly string[], lead: string, drop: Drop, copy = false): { tl: Timeline; ids: string[] } {
  const picked = movable(tl, ids);
  const head = picked.find((c) => c.id === lead);
  const none = { tl, ids: [...ids] };
  if (!head) return none;
  const to = targets(tl, picked, lead, drop.track);
  if ([...to.values()].some((id) => tl.tracks.find((t) => t.id === id)?.locked)) return none;
  const by = Math.max(-picked[0].startMs, Math.round(drop.startMs) - head.startMs);
  if (!by && !copy && picked.every((c) => to.get(c.id) === findClip(tl, c.id)?.track.id)) return none;
  const main = tl.tracks[0];
  const taken = new Set(copy ? [] : picked.map((c) => c.id));
  const placed = picked.map((c) => ({ from: c, track: to.get(c.id)!, clip: { ...c, id: copy ? clipId() : c.id, startMs: c.startMs + by } }));
  for (const p of placed) {
    delete p.clip.join;
    const [a, b] = [findClip(tl, p.from.id)!.track, tl.tracks.find((t) => t.id === p.track)!];
    p.clip = dress(p.clip, zoneOf(a), zoneOf(b));
  }

  const tracks = tl.tracks.map((t) => {
    const put = placed.filter((p) => p.track === t.id).map((p) => p.clip);
    const rest = taken.size && t.clips.some((c) => taken.has(c.id)) ? t.clips.filter((c) => !taken.has(c.id)) : t.clips;
    if (!put.length) return rest === t.clips ? t : { ...t, clips: rest };
    const crossed = placed.some((p) => p.track === t.id && zoneOf(findClip(tl, p.from.id)!.track) !== zoneOf(t));
    return { ...(crossed ? welcome(t, lenOf(put[0])) : t), clips: t.id === main.id && tl.autoJoin ? dropOnMain(main.clips, rest, put, copy) : settle(rest, put) };
  });
  return { tl: tidy({ ...tl, tracks }), ids: placed.map((p) => p.clip.id) };
}

/** 自動接合的主軌：放下去之後大家重新前後相連。 */
function dropOnMain(before: readonly Clip[], rest: readonly Clip[], put: readonly Clip[], copy: boolean): Clip[] {
  const wasHere = !copy && before.some((c) => c.id === put[0].id);
  const home = wasHere ? before.findIndex((c) => c.id === put[0].id) : null;
  const len = Math.max(...put.map(endOf)) - put[0].startMs;
  const plan = planMainDrop(rest, home, put[0].startMs, len);
  // 先全部靠攏（保留原有的重疊），再決定新來的要不要跟隔壁重疊
  const order = [...rest.slice(0, plan.at), ...put, ...rest.slice(plan.at)];
  const lapOf = (list: readonly Clip[], i: number) => (i > 0 ? Math.max(0, endOf(list[i - 1]) - list[i].startMs) : 0);
  const laps = new Map<string, number>();
  before.forEach((c, i) => laps.set(`${before[i - 1]?.id}|${c.id}`, lapOf(before, i)));
  put.forEach((c, i) => i && laps.set(`${put[i - 1].id}|${c.id}`, lapOf(put, i)));
  let end = 0;
  return order.map((c, i) => {
    let lap = laps.get(`${order[i - 1]?.id}|${c.id}`) ?? 0;
    if (plan.kind === "overlap") {
      if (plan.side === "prev" && c === put[0]) lap = plan.ms;
      if (plan.side === "next" && i === plan.at + put.length) lap = plan.ms;
    }
    const startMs = i ? end - Math.min(lap, end) : 0;
    end = startMs + lenOf(c);
    return { ...c, startMs };
  });
}

/** 貼上：第一段放在 atMs。主軌自動接合時從那裡切開插進去，後面往後推；離片段邊緣太近就插在那個邊。 */
export function paste(tl: Timeline, items: readonly { clip: Clip; row: number }[], atMs: number, track: string): { tl: Timeline; ids: string[] } {
  const rowOf = tl.tracks.findIndex((t) => t.id === track);
  if (!items.length || rowOf < 0) return { tl, ids: [] };
  const first = Math.min(...items.map((x) => x.clip.startMs));
  const top = Math.min(...items.map((x) => x.row));
  const main = tl.tracks[0];
  const placed = items.map((x) => {
    const { join: _drop, ...rest } = x.clip;
    return { row: Math.min(tl.tracks.length - 1, rowOf + x.row - top), clip: { ...rest, id: clipId(), startMs: Math.max(0, Math.round(atMs) + x.clip.startMs - first) } };
  });
  if (placed.some((p) => tl.tracks[p.row].locked)) return { tl, ids: [] };
  const tracks = tl.tracks.map((t, i) => {
    const put = placed.filter((p) => p.row === i).map((p) => p.clip);
    if (!put.length) return t;
    if (t.id !== main.id || !tl.autoJoin) return { ...t, clips: settle(t.clips, put) };
    const under = clipAtMs(t, atMs);
    const parts = under && splitClip(under, Math.round(atMs));
    const clips = parts ? t.clips.flatMap((c) => (c === under ? parts : [c])) : t.clips;
    const at = under && !parts ? t.clips.indexOf(under) + (atMs - under.startMs > lenOf(under) / 2 ? 1 : 0) : lastStartingBy(clips, atMs - (parts ? 1 : 0)) + 1;
    const len = put.reduce((s, c) => s + lenOf(c), 0);
    let start = at > 0 ? endOf(clips[at - 1]) : 0;
    const row = put.map((c) => {
      const x = { ...c, startMs: start };
      start += lenOf(c);
      return x;
    });
    return { ...t, clips: [...clips.slice(0, at), ...row, ...clips.slice(at).map((c) => ({ ...c, startMs: c.startMs + len }))] };
  });
  const next = tidy({ ...tl, tracks });
  return { tl: rippled(tl, next), ids: placed.map((p) => p.clip.id) };
}

/**
 * 在主軌 atMs 插進幾段，後面的內容（每一條沒鎖的軌）整個往後推一樣多，原本的空白照樣留著。
 * 跟貼上不同：貼上在沒開自動接合時會蓋掉底下的。
 */
export function insertOnMain(tl: Timeline, put: readonly Clip[], atMs: number): Timeline {
  const [main] = tl.tracks;
  if (!put.length || main.locked) return tl;
  let end = atMs;
  const added = put.map((c) => {
    const x = { ...c, id: clipId(), startMs: end };
    end += lenOf(c);
    return x;
  });
  const len = end - atMs;
  const push = (c: Clip) => ({ ...c, startMs: c.startMs + len });
  const tracks = tl.tracks.map((t, i) => {
    // 主軌跟前一段疊著的（交叉淡化）開頭會比 atMs 早一點，看結尾才準
    if (!i) return { ...t, clips: [...t.clips.filter((c) => endOf(c) <= atMs), ...added, ...t.clips.filter((c) => endOf(c) > atMs).map(push)] };
    return t.locked ? t : { ...t, clips: t.clips.map((c) => (c.startMs >= atMs ? push(c) : c)) };
  });
  return tidy({ ...tl, tracks });
}

// ---- 片段與軌道的設定 ----

/** 0、false 就把欄位拿掉：存檔與比對都比較乾淨。顏色的 0 是第一個顏色，留著。 */
function patch<T extends object>(o: T, p: Partial<NoInfer<T>>): T {
  const next = { ...o, ...p } as Record<string, unknown>;
  for (const k of Object.keys(p)) if (!next[k] && !(k === "color" && next[k] === 0)) delete next[k];
  return Object.keys({ ...o, ...next }).every((k) => (o as Record<string, unknown>)[k] === next[k]) ? o : (next as T);
}

/** 比這長、又超出搬走那一段的，當成配樂。 */
const LONG_SFX_MS = 3000;

/**
 * 把主軌的這幾個片段（連在一起的一段）搬到 atMs。它底下的音效、整段都在它底下的配樂跟著它走；
 * 比它還長的配樂不是它專屬的，留在原地。其他的跟著各自底下的內容。
 * 原本的地方：自動接合開著就補起來，關著就留空白。不能搬到它自己中間。
 */
export function moveOnMain(tl: Timeline, ids: readonly string[], atMs: number): Timeline {
  const [main] = tl.tracks;
  const mine = main.clips.filter((c) => ids.includes(c.id));
  if (!mine.length || main.locked) return tl;
  const from = mine[0].startMs;
  const to = endOf(mine[mine.length - 1]);
  if (atMs >= from && atMs <= to) return tl;
  const len = to - from;
  // 原本的地方：自動接合開著就補起來，關著就留空白
  const shut = tl.autoJoin ? len : 0;
  const dest = atMs >= to ? atMs - shut : atMs;
  const rest = (ms: number, after: boolean, past: boolean) => ms - (after ? shut : 0) + (past ? len : 0);
  const clips = main.clips.map((c) => {
    if (!ids.includes(c.id)) return { ...c, startMs: rest(c.startMs, endOf(c) > to, endOf(c) > atMs) };
    const { xfade: _x, join: _j, ...x } = c;
    return { ...x, startMs: dest + c.startMs - from };
  });
  const tracks = tl.tracks.map((t, i) => {
    if (i && t.locked) return t;
    const goes = (c: Clip) => (endOf(c) > to && lenOf(c) > Math.max(len, LONG_SFX_MS) ? c.startMs : dest + c.startMs - from);
    const next = i ? t.clips.map((c) => ({ ...c, startMs: c.startMs >= from && c.startMs < to ? goes(c) : rest(c.startMs, c.startMs >= to, c.startMs >= atMs) })) : clips;
    return { ...t, clips: next.sort((a, b) => a.startMs - b.startMs) };
  });
  return tidy({ ...tl, tracks });
}

export function setClip(tl: Timeline, ids: readonly string[], p: Partial<Pick<Clip, "name" | "color" | "gainDb" | "muted" | "fadeInMs" | "fadeOutMs">>): Timeline {
  return mapClips(tl, new Set(ids), (c) => patch(c, p));
}

export function setTrack(tl: Timeline, id: string, p: Partial<Pick<Track, "name" | "muted" | "locked" | "duck" | "gainDb">>): Timeline {
  const tracks = tl.tracks.map((t) => (t.id === id ? patch(t, p) : t));
  return tracks.every((t, i) => t === tl.tracks[i]) ? tl : { ...tl, tracks };
}

export function setAutoJoin(tl: Timeline, on: boolean): Timeline {
  if (tl.autoJoin === on) return tl;
  const next = tidy({ ...tl, autoJoin: on });
  return on ? rippled(tl, next) : next;
}

/** 加一條軌。near：緊接在哪一條的上面或下面，新的跟它同一區；沒給就放在 zone 那一區的最後。回傳新軌的 id。 */
export function addTrack(tl: Timeline, near?: { id: string; where: "above" | "below" }, id: string = trackId(), zone: Zone = "audio"): { tl: Timeline; id: string } {
  const by = near ? tl.tracks.findIndex((t) => t.id === near.id) : -1;
  const to = by < 0 ? zone : zoneOf(tl.tracks[by]);
  const last = to === "voice" ? audioFrom(tl) : tl.tracks.length;
  const at = by < 0 ? last : Math.max(1, by + (near!.where === "below" ? 1 : 0));
  return { tl: { ...tl, tracks: [...tl.tracks.slice(0, at), { id, kind: to, clips: [] }, ...tl.tracks.slice(at)] }, id };
}

export function removeTrack(tl: Timeline, id: string): Timeline {
  const i = tl.tracks.findIndex((t) => t.id === id);
  return i <= 0 || tl.tracks[i].locked ? tl : { ...tl, tracks: tl.tracks.filter((t) => t.id !== id) };
}

/** 上面什麼都沒有的音軌。鎖住的不算。 */
export const emptyTracks = (tl: Timeline): Track[] => tl.tracks.slice(1).filter((t) => !t.clips.length && !t.locked);

export function removeEmptyTracks(tl: Timeline): Timeline {
  const gone = emptyTracks(tl);
  return gone.length ? { ...tl, tracks: tl.tracks.filter((t) => !gone.includes(t)) } : tl;
}

export const hasGaps = (t: Track): boolean => t.clips.some((c, i, a) => c.startMs > (i ? endOf(a[i - 1]) : 0));

/** 收掉主軌所有空白。自動接合關著也一樣，之後還是關著。 */
export function closeAllGaps(tl: Timeline): Timeline {
  if (tl.tracks[0].locked || !hasGaps(tl.tracks[0])) return tl;
  const next = setAutoJoin(tl.autoJoin ? { ...tl, autoJoin: false } : tl, true);
  // 剩下的是開頭配樂要的那一塊，不算空白
  return next.tracks.every((x, i) => x === tl.tracks[i]) ? tl : { ...next, autoJoin: tl.autoJoin };
}

/** 把軌道移到第 to 個位置，只在自己那一區裡動。主軌固定在最上面。 */
export function reorderTrack(tl: Timeline, id: string, to: number): Timeline {
  const from = tl.tracks.findIndex((t) => t.id === id);
  if (from <= 0) return tl;
  const line = audioFrom(tl);
  const [lo, hi] = zoneOf(tl.tracks[from]) === "voice" ? [1, line - 1] : [line, tl.tracks.length - 1];
  const at = Math.min(hi, Math.max(lo, to));
  if (from === at) return tl;
  const tracks = tl.tracks.filter((t) => t.id !== id);
  tracks.splice(at, 0, tl.tracks[from]);
  return { ...tl, tracks };
}
