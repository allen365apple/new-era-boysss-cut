// 最後更新：2027-01-02 13:54（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：中場配樂空出時間：音樂墊著前一句的尾巴進來、自己播一段、快播完新話題淡進來；以前墊著放的不動
// 純函式：舊的時間軸進、新的出，不碰 store。位置從哪裡來見 analysis/cueSpots.ts。
import { clipId, endOf, findClip, lenOf, mainOf, type Clip, type Cue, type CueFade, type CueKind, type Timeline, type Track } from "./model";
import * as ops from "./ops";

/** 開頭配樂跟前後兩段各疊多少：前一句的尾巴還沒完全收掉音樂就進來，中間才不會空一拍。 */
export const LAP_MS = 200;
const HUSH_MS = 1500;
/** 中場疊得比較多：前一段快講完音樂就墊進來，音樂快播完新話題就開始；中間只有音樂。 */
export const BREAK_LAP = { in: 2000, out: 1500 };
/** 以前墊在講話下面的中場，比新話題的第一句早多少進來。 */
const BREAK_LEAD_MS = 1500;
const BREAK_FADE_MS = 600;

/** 這首配樂現在在時間軸的哪裡；沒有放回 null。接上的錄音帶來的那幾首不算，見 extras。 */
export function cueOf(tl: Timeline, kind: CueKind): { track: Track; clip: Clip; cue: Cue } | null {
  for (const track of tl.tracks.slice(1)) for (const clip of track.clips) if (clip.cue?.kind === kind && !clip.cue.extra) return { track, clip, cue: clip.cue };
  return null;
}
/** 接上的錄音自己帶來的配樂。 */
const extras = (tl: Timeline): { track: Track; clip: Clip; cue: Cue }[] => tl.tracks.slice(1).flatMap((track) => track.clips.flatMap((clip) => (clip.cue?.extra ? [{ track, clip, cue: clip.cue }] : [])));
const KINDS: readonly CueKind[] = ["opening", "break"];

const mapMain = (tl: Timeline, fn: (c: Clip) => Clip): Timeline => ({ ...tl, tracks: tl.tracks.map((t, i) => (i ? t : { ...t, clips: t.clips.map(fn) })) });
const mapCue = (tl: Timeline, id: string, fn: (c: Clip) => Clip): Timeline => ({ ...tl, tracks: tl.tracks.map((t, i) => (i && t.clips.some((c) => c.id === id) ? { ...t, clips: t.clips.map((c) => (c.id === id ? fn(c) : c)) } : t)) });

// ---- 放進去 ----

export interface CueMusic {
  mediaId: string;
  /** 用音檔的哪一段。 */
  inMs: number;
  outMs: number;
  /** 聽起來要加減多少（軌道自己的音量這裡會扣掉）。 */
  gainDb: number;
  name: string;
  fadeInMs?: number;
  fadeOutMs?: number;
}

/** 前後段可以補多長的淡化，不會吃到字。null = 那一邊不用補。cut：接點是為了放配樂才切開的。 */
export interface CueRoom {
  cut?: boolean;
  out: CueFade | null;
  in: CueFade | null;
}

/**
 * 這段時間空著的音軌：放過配樂的那一條，不然就是還沒用過的；都沒有就多開一條。別的軌可能放著音效，不去動它。
 * 不開「講話時變小聲」：音量已經照人聲算好比較小，再壓就幾乎聽不到了；想要的人軌道上有那顆鈕。
 */
function putMusic(tl: Timeline, startMs: number, m: CueMusic, cue: Cue, trackName: string): Timeline {
  const end = startMs + m.outMs - m.inMs;
  const free = (t: Track) => t.clips.every((c) => endOf(c) <= startMs || c.startMs >= end);
  const ok = (t: Track) => t.kind === "audio" && !t.locked && !t.muted && free(t);
  const ours = (t: Track) => t.name === trackName || (t.name?.startsWith(`${trackName} `) ?? false);
  const found = tl.tracks.find((t) => ok(t) && t.clips.some((c) => c.cue)) ?? tl.tracks.find((t) => ok(t) && !t.clips.length && (!t.name || ours(t)));
  // 兩首疊在一起才會有第二條，名字要分得出來
  const same = tl.tracks.filter((t) => t.id !== found?.id && ours(t)).length;
  const name = same ? `${trackName} ${same + 1}` : trackName;
  const base = found ? { tl, id: found.id } : ops.addTrack(tl);
  return {
    ...base.tl,
    tracks: base.tl.tracks.map((t) => {
      if (t.id !== base.id) return t;
      const gainDb = Math.round((m.gainDb - (t.gainDb ?? 0)) * 10) / 10;
      const clip: Clip = {
        id: clipId(),
        mediaId: m.mediaId,
        inMs: m.inMs,
        outMs: m.outMs,
        startMs,
        name: m.name,
        ...(gainDb ? { gainDb } : {}),
        ...(m.fadeInMs ? { fadeInMs: m.fadeInMs } : {}),
        ...(m.fadeOutMs ? { fadeOutMs: m.fadeOutMs } : {}),
        cue,
      };
      // 空的軌當作新的用：以前留下來的「講話時變小聲」不算
      const { duck, ...row } = t;
      return { ...row, ...(duck && t.clips.length ? { duck } : {}), ...(t.name ? {} : { name }), clips: [...t.clips, clip].sort((a, b) => a.startMs - b.startMs) };
    }),
  };
}

function soften(tl: Timeline, { out, in: into }: CueRoom): Timeline {
  if (!out && !into) return tl;
  return mapMain(tl, (c) => ({ ...c, ...(out?.id === c.id ? { fadeOutMs: out.ms } : {}), ...(into?.id === c.id ? { fadeInMs: into.ms } : {}) }));
}

/** 已經有淡化的那一邊照人拉的，不去蓋掉。 */
function roomLeft(tl: Timeline, r: CueRoom): CueRoom {
  const [o, i] = [r.out && findClip(tl, r.out.id)?.clip, r.in && findClip(tl, r.in.id)?.clip];
  return { out: o && r.out!.ms >= 10 && !o.fadeOutMs ? r.out : null, in: i && r.in!.ms >= 10 && !i.fadeInMs ? r.in : null };
}

/** 這一段前面，配樂已經要了多少空白。 */
const gapBefore = (tl: Timeline, next: string | undefined): number => (next ? Math.max(0, ...tl.tracks.slice(1).flatMap((t) => t.clips.map((c) => (c.cue?.next === next ? (c.cue.gapMs ?? 0) : 0)))) : 0);

/**
 * 放在主軌 atMs 的接點上（那裡要已經切開，見 cutAt），後面的錄音和別的軌整個往後讓：前面講完 → 音樂 → 後面才開始。
 * hush：接點前後各有多久沒人講話（開頭用來決定疊多少，中場疊固定的長度）。主軌鎖著就放不了，回原本的。
 */
export function placeMusic(tl: Timeline, kind: CueKind, atMs: number, music: CueMusic, room: CueRoom, trackName: string, hush: { in: number; out: number } = { in: 0, out: 0 }): Timeline {
  const main = mainOf(tl);
  if (main.locked) return tl;
  const k = main.clips.findIndex((c) => c.startMs >= atMs - 1);
  const [left, right] = [k < 0 ? main.clips[main.clips.length - 1] : main.clips[k - 1], k < 0 ? undefined : main.clips[k]];
  const len = music.outMs - music.inMs;
  // 開頭：前後本來就有一小段沒人講話的，音樂蓋過去，不要停頓完了才進來。音樂很短的話，至少一半是自己播
  const lap = (side: "in" | "out") => Math.min(kind === "break" ? BREAK_LAP[side] : Math.max(LAP_MS, Math.min(HUSH_MS, hush[side] - 50)), Math.floor(len / 4));
  const startMs = left ? Math.max(0, endOf(left) - lap("in")) : 0;
  const edge = left ? endOf(left) : 0;
  // 開頭和中場放在同一個接點：照長的那首讓
  const gapMs = Math.max(0, startMs + len - lap("out") - edge, gapBefore(tl, right?.id));
  const soft = roomLeft(tl, room);
  const from = right?.startMs ?? Infinity;
  const by = right ? edge + gapMs - right.startMs : 0;
  // 一律自己推：自動接合關著的時候 tidy 不會幫忙讓位
  const moved: Timeline = { ...tl, tracks: tl.tracks.map((t) => (t.locked ? t : { ...t, clips: t.clips.map((c) => (c.startMs >= from ? { ...c, startMs: c.startMs + by } : c)) })) };
  const cue: Cue = { kind, leadMs: edge + gapMs - startMs, ...(right ? { next: right.id, gapMs, ...(room.cut ? { cut: true as const } : {}) } : {}), ...(soft.out ? { out: soft.out } : {}), ...(soft.in ? { in: soft.in } : {}) };
  // 中場是講到一半停下來，音樂慢慢進來；開頭要一下就進來
  const fadeInMs = music.fadeInMs ?? (kind === "break" ? Math.min(BREAK_FADE_MS, Math.floor(len / 4)) : undefined);
  return ops.tidy(putMusic(soften(moved, soft), startMs, { ...music, ...(fadeInMs ? { fadeInMs } : {}) }, cue, trackName));
}

/** 在主軌 ms 切開（已經是接點就不用）。離片段邊緣太近切不了的，當作那個邊緣就是接點。 */
export function cutAt(tl: Timeline, ms: number): { tl: Timeline; ms: number } {
  const c = mainOf(tl).clips.find((x) => x.startMs < ms && endOf(x) > ms);
  if (!c) return { tl, ms };
  const next = ops.splitAt(tl, ms, [c.id]);
  return next !== tl ? { tl: next, ms: Math.round(ms) } : { tl, ms: ms - c.startMs < endOf(c) - ms ? c.startMs : endOf(c) };
}

/** 拿掉配樂：讓出的空白收回來，順手補的淡化也還原。 */
export function removeCue(tl: Timeline, kind: CueKind): Timeline {
  const was = cueOf(tl, kind);
  if (!was || was.track.locked) return tl;
  return keep(tl, { ...tl, tracks: tl.tracks.map((t) => (t.id === was.track.id ? { ...t, clips: t.clips.filter((c) => c.id !== was.clip.id) } : t)) });
}

// ---- 之後再剪、再搬，配樂跟著接點 ----

/** 主軌改過之後再排一次，別的軌跟著內容。 */
function settle(tl: Timeline): Timeline {
  const next = ops.tidy(tl);
  return next === tl ? tl : ops.follow(tl, next);
}

/**
 * 「開頭」「中場」兩顆鈕各管一份：切成兩半的認前半，複製出來的那一份、搬進主軌的都只是普通片段。
 * 接上的錄音自己帶來、有空出時間的例外（跟著別的接點）：留著它的空白，不然下次剪接就會蓋到人聲。
 */
export function single(before: Timeline, after: Timeline): Timeline {
  let tl = after;
  const plain = ({ cue: _cue, ...c }: Clip): Clip => c;
  for (const kind of KINDS) {
    const all = tl.tracks.slice(1).flatMap((t) => t.clips.filter((c) => c.cue?.kind === kind));
    if (all.length < 2) continue;
    const was = cueOf(before, kind)?.clip.id;
    const mine = all.find((c) => c.id === was) ?? all.find((c) => !c.cue!.extra);
    const known = new Set([...extras(before).map((x) => x.clip.id), ...(mine ? [mine.id] : [])]);
    const taken = new Set(all.flatMap((c) => (known.has(c.id) && c.cue!.next ? [c.cue!.next] : [])));
    const to = new Map<string, Clip>();
    for (const c of all) {
      const { next, gapMs, extra } = c.cue!;
      if (known.has(c.id)) continue;
      if (next && gapMs && !taken.has(next)) {
        taken.add(next);
        if (!extra) to.set(c.id, { ...c, cue: { ...c.cue!, extra: true } });
      } else to.set(c.id, plain(c));
    }
    if (to.size) tl = { ...tl, tracks: tl.tracks.map((t, n) => (n && t.clips.some((c) => to.has(c.id)) ? { ...t, clips: t.clips.map((c) => to.get(c.id) ?? c) } : t)) };
  }
  return mainOf(tl).clips.some((c) => c.cue) ? mapMain(tl, (c) => (c.cue ? plain(c) : c)) : tl;
}

/** 配樂不在了：空白收回來，補的淡化拿掉；為了放它才切的那一刀也接回去，換幾次位置都不會留下一堆切點。 */
function forget(before: Timeline, after: Timeline, was: { clip: Clip; cue: Cue }): Timeline {
  const tl = giveBack(before, after, was);
  const { cut, next } = was.cue;
  const list = mainOf(tl).clips;
  const i = cut ? list.findIndex((c) => c.id === next) : 0;
  if (i < 1) return tl;
  const left = list[i - 1].id;
  const one = ops.mergeWithNext(tl, left);
  if (mainOf(one).clips.length === list.length) return tl;
  // 後面那一段併進前面了：別首配樂記著它尾巴補過淡出的，改記併好的那一段
  const moved = one.tracks.slice(1).flatMap((t) => t.clips.filter((c) => c.cue?.out?.id === next));
  return moved.reduce((x, c) => mapCue(x, c.id, (y) => ({ ...y, cue: { ...y.cue!, out: { ...y.cue!.out!, id: left } } })), one);
}

/** 空白收回來，補的淡化拿掉（人後來自己調過的不動）。 */
function giveBack(before: Timeline, after: Timeline, was: { clip: Clip; cue: Cue }): Timeline {
  const { out, in: into, gapMs, next } = was.cue;
  let tl = after;
  const mine = (c: Clip) => (out?.id === c.id && c.fadeOutMs === out.ms) || (into?.id === c.id && c.fadeInMs === into.ms);
  if (!mainOf(tl).locked && mainOf(tl).clips.some(mine))
    tl = mapMain(tl, (c) => {
      if (!mine(c)) return c;
      const { fadeOutMs, fadeInMs, ...rest } = c;
      return { ...rest, ...(fadeOutMs && !(out?.id === c.id && fadeOutMs === out.ms) ? { fadeOutMs } : {}), ...(fadeInMs && !(into?.id === c.id && fadeInMs === into.ms) ? { fadeInMs } : {}) };
    });
  // 另一首也要同一塊空白：留給它
  if (!gapMs || tl.autoJoin || gapBefore(tl, next)) return settle(tl);
  // 自動接合關著：空白是實際排出來的，要自己往前推
  const list = mainOf(tl).clips;
  const i = list.findIndex((c) => c.id === next);
  const from = list[i]?.startMs ?? 0;
  const edge = i > 0 ? endOf(list[i - 1]) : 0;
  const old = mainOf(before).clips.find((c) => c.id === next)?.startMs;
  return i < 0 || old !== from || from <= edge ? settle(tl) : ops.closeGap(tl, mainOf(tl).id, { startMs: Math.max(edge, from - gapMs), endMs: from });
}

/** 原本在接點左邊的是 true。 */
type Sides = Map<string, { left: boolean; ms: number }>;

/** 新冒出來的片段算哪一邊的：換了編號的原本那一段 > 又複製了一份（多半是再補一段精華） > 來源離誰最近。 */
function sideOf(c: Clip, before: readonly Clip[], after: readonly Clip[], old: Sides): { left: boolean; ms: number } {
  const over = (x: Clip) => (x.mediaId === c.mediaId ? Math.min(x.outMs, c.outMs) - Math.max(x.inMs, c.inMs) : 0);
  const heir = before.filter((b) => over(b) >= lenOf(b) / 2 && !after.some((x) => x.id === b.id)).sort((a, b) => over(b) - over(a))[0];
  if (heir) return { left: old.get(heir.id)!.left, ms: lenOf(c) };
  // 沒把握的只用來分高下，不跟原本的片段爭
  const light = 0.001 * Math.min(lenOf(c), 60_000);
  if (after.some((x) => x !== c && old.has(x.id) && over(x) >= Math.min(lenOf(x), lenOf(c)) / 2)) return { left: true, ms: light };
  const far = (x: Clip) => (x.mediaId === c.mediaId ? Math.max(0, x.inMs - c.outMs, c.inMs - x.outMs) : Infinity);
  const near = before.reduce<Clip | null>((a, b) => (!a || far(b) < far(a) ? b : a), null);
  return { left: near && Number.isFinite(far(near)) ? old.get(near.id)!.left : true, ms: light };
}

/** 主軌改過之後，原本在 next 前面的那個接點現在是第幾段的前面。 */
export function seamAfter(before: readonly Clip[], after: readonly Clip[], next: string | undefined): number {
  const at = next === undefined ? before.length : before.findIndex((c) => c.id === next);
  if (at < 0) return -1;
  const old: Sides = new Map(before.map((c, i) => [c.id, { left: i < at, ms: lenOf(c) }]));
  const sides = after.map((c) => old.get(c.id) ?? sideOf(c, before, after, old));
  let [lo, hi] = [0, after.length];
  // 兩邊貼著接點的那兩段還挨在一起，接點就還在那裡，不管別的搬到哪裡去
  const [a, b] = [after.findIndex((c) => c.id === before[at - 1]?.id), after.findIndex((c) => c.id === next)];
  if (a >= 0 && b > a && after.slice(a + 1, b).every((c) => !old.has(c.id))) [lo, hi] = [a + 1, b];
  let [best, cost] = [lo, Infinity];
  for (let k = lo; k <= hi; k++) {
    const miss = sides.reduce((s, x, i) => s + (x.left !== i < k ? x.ms : 0), 0);
    if (miss <= cost) [best, cost] = [k, miss];
  }
  return best;
}

/** 配樂總共還剩多長：切成好幾塊、挖掉中間的都算。 */
function heardMs(before: Timeline, after: Timeline, was: Clip, now: Clip): number {
  const known = new Set(before.tracks.flatMap((t) => t.clips.map((c) => c.id)));
  const bits = after.tracks.slice(1).flatMap((t) => t.clips.filter((c) => c.id !== now.id && !known.has(c.id) && c.mediaId === was.mediaId && c.inMs >= now.outMs && c.outMs <= was.outMs));
  return lenOf(now) + bits.reduce((s, c) => s + lenOf(c), 0);
}

const sameMain = (a: Timeline, b: Timeline) => a.tracks[0].clips === b.tracks[0].clips || (a.tracks[0].clips.length === b.tracks[0].clips.length && a.tracks[0].clips.every((c, i) => c.id === b.tracks[0].clips[i].id && c.startMs === b.tracks[0].clips[i].startMs && lenOf(c) === lenOf(b.tracks[0].clips[i])));

const moveTo = (tl: Timeline, id: string, startMs: number, cue: Cue, locked: boolean): Timeline => mapCue(tl, id, (c) => ({ ...c, ...(locked ? {} : { startMs: Math.max(0, Math.round(startMs)) }), cue }));

function keepGap(before: Timeline, after: Timeline, was: { clip: Clip; cue: Cue }, now: { track: Track; clip: Clip; cue: Cue }): Timeline {
  const [a, b] = [mainOf(before).clips, mainOf(after).clips];
  const grown = heardMs(before, after, was.clip, now.clip) - lenOf(was.clip);
  const still = sameMain(before, after);
  if (still && !grown && now.clip.startMs === was.clip.startMs) return after;
  const k = still ? a.findIndex((c) => c.id === now.cue.next) : seamAfter(a, b, now.cue.next);
  const right = b[k];
  // 後面沒有錄音了：不用再讓空白。按鈕管的還認得，接上的錄音帶來的就當普通的配樂
  if (!right) return still ? after : settle(mapCue(after, now.clip.id, ({ cue, ...c }) => (cue!.extra ? c : { ...c, cue: (({ next: _n, gapMs: _g, ...rest }) => rest)(cue!) })));
  if (still && !grown) {
    // 人自己拖了配樂：記住新的相對位置。拖到完全離開那塊空白，就當成普通的配樂，空白收掉
    const edge = k > 0 ? endOf(b[k - 1]) : 0;
    const off = !!now.cue.gapMs && (endOf(now.clip) <= edge || now.clip.startMs >= right.startMs);
    if (!off) return mapCue(after, now.clip.id, (c) => ({ ...c, cue: { ...now.cue, leadMs: right.startMs - now.clip.startMs } }));
    return forget(before, mapCue(after, now.clip.id, ({ cue: _c, ...c }) => c), was);
  }
  const gap = now.cue.gapMs ?? 0;
  const room = Math.max(0, gap + grown);
  const leadMs = now.cue.leadMs + (gap ? room - gap : 0);
  // 前面那一段整個剪掉了：沒有尾巴可以疊，音樂從 0 開始，後面要多讓一點才不會蓋到第一句
  const gapMs = gap ? (k ? room : Math.max(room, leadMs)) : 0;
  const cue: Cue = { ...now.cue, next: right.id, ...(now.cue.gapMs === undefined ? {} : { gapMs }), leadMs };
  let tl = mapCue(after, now.clip.id, (c) => ({ ...c, cue }));
  if (!tl.autoJoin && gapMs !== gap && !mainOf(tl).locked) {
    const shifted = mapMain(tl, (c) => (c.startMs >= right.startMs ? { ...c, startMs: c.startMs + gapMs - gap } : c));
    tl = ops.follow(tl, shifted);
  }
  tl = settle(tl);
  const to = findClip(tl, right.id)!.clip.startMs - cue.leadMs;
  return ops.tidy(moveTo(tl, now.clip.id, to, cue, !!now.track.locked));
}

/** 以前墊在講話下面、沒有空出時間的中場：照原本的樣子跟著那一句，不自動改成新的放法。 */
function keepUnder(before: Timeline, after: Timeline, was: { clip: Clip; cue: Cue }, now: { track: Track; clip: Clip; cue: Cue }): Timeline {
  const at = was.clip.startMs + was.cue.leadMs;
  if (sameMain(before, after)) {
    if (now.clip.startMs === was.clip.startMs) return after;
    // 人自己拖了配樂：還蓋得到那個接點就記新的距離，拖遠了就改跟著新的地方
    const lead = at - now.clip.startMs;
    const leadMs = lead >= 0 && lead <= lenOf(now.clip) ? lead : Math.min(BREAK_LEAD_MS, lenOf(now.clip));
    return mapCue(after, now.clip.id, (c) => ({ ...c, cue: { ...now.cue, leadMs } }));
  }
  const to = ops.remap(mainOf(before).clips, mainOf(after).clips, at);
  const startMs = Math.max(0, Math.round(to - was.cue.leadMs));
  if (startMs === now.clip.startMs) return after;
  return ops.tidy(moveTo(after, now.clip.id, startMs, now.cue, !!now.track.locked));
}

/** 一首挪開了主軌，先算好的另一首就離開了它的接點：全部照各自的接點再對一次。 */
function align(tl: Timeline): Timeline {
  const at = new Map(mainOf(tl).clips.map((c) => [c.id, c.startMs]));
  const list = tl.tracks.slice(1).flatMap((t) => (t.locked ? [] : t.clips.filter((c) => c.cue?.gapMs && c.cue.next && at.has(c.cue.next))));
  if (list.length < 2) return tl;
  const next = list.reduce((x, c) => {
    const to = Math.max(0, at.get(c.cue!.next!)! - c.cue!.leadMs);
    return to === c.startMs ? x : moveTo(x, c.id, to, c.cue!, false);
  }, tl);
  return next === tl ? tl : ops.tidy(next);
}

function keep(before: Timeline, after: Timeline): Timeline {
  if (before === after || ![before, after].some((x) => x.tracks.some((t) => t.clips.some((c) => c.cue)))) return after;
  let tl = single(before, after);
  for (const was of extras(before)) {
    const now = extras(tl).find((x) => x.clip.id === was.clip.id);
    tl = now ? keepGap(before, tl, was, now) : forget(before, tl, was);
  }
  for (const kind of KINDS) {
    const was = cueOf(before, kind);
    if (!was) continue;
    const now = cueOf(tl, kind);
    if (!now) tl = forget(before, tl, was);
    else if (now.clip.id === was.clip.id) tl = kind === "opening" || now.cue.next ? keepGap(before, tl, was, now) : keepUnder(before, tl, was, now);
  }
  return sameMain(before, tl) ? tl : align(tl);
}

/**
 * 每一次改時間軸之後都過一次（store/edits.ts 的 commit）：前後段剪掉、補回、整章搬走，配樂都還在原本那個接點上；
 * 配樂被拿掉，讓出的空白和補的淡化跟著收掉。剛放進去、換了位置的那一次不動它。
 */
export function keepCues(before: Timeline, after: Timeline): Timeline {
  let tl = keep(before, after);
  // 按鈕管的那一首拿掉了，還有接上的錄音帶來的：換它管最前面的那一首
  for (const kind of KINDS) {
    const [left] = cueOf(tl, kind) ? [] : extras(tl).filter((x) => x.cue.kind === kind).sort((a, b) => a.clip.startMs - b.clip.startMs);
    if (left) tl = mapCue(tl, left.clip.id, (c) => (({ extra: _e, ...cue }) => ({ ...c, cue }))(c.cue!));
  }
  return tl;
}
