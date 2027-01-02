// 最後更新：2027-01-02 20:47（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：算出有幾條別的軌調過片段音量（那些帶不過來，要講）
// 別人的時間軸 → 這裡主軌的片段。
//
// 難的不是讀檔，是「對位」：對方剪的常是錄音機的原始檔（一集好幾個），這裡開的是接好的一份。
// 做法：對方用到的檔照檔名排（跟這裡接檔的順序一樣），一個接一個算出各自從哪裡開始；
// 長度加起來要跟現在這份一樣長，不一樣就不匯入 —— 寧可說對不起來，也不要剪在錯的地方。
// 各檔的長度要用實際量到的：對方檔案裡寫的只準到一格，三個檔累積下來接點會偏掉。
import { formatMs } from "../time";
import { clipId, MIN_CLIP_MS, type Clip } from "../tracks/model";
import { ForeignError, type Foreign, type ForeignClip, type ForeignSource, type ForeignTrack } from "./foreign";

export interface Target {
  mediaId: string;
  /** 檔名。 */
  name: string;
  durationMs: number;
}

export interface Placed {
  clips: Clip[];
  /** 剪完多長。 */
  keptMs: number;
  /** 另外幾條軌的剪法跟主要那條不一樣（沒有匯入）。 */
  others: number;
  /** 沒匯入的片段：用了別的檔、有變速、或太短。 */
  skipped: number;
  /** 片段之間的空白（匯入後前後接起來）。 */
  gaps: number;
  /** 照那邊的長度帶過來的淡化：兩段之間的交叉淡化、頭尾的淡入淡出。 */
  fades: number;
  /** 帶不過來的淡化：旁邊的片段沒匯入，或片段的頭尾沒有多的聲音可以疊。 */
  lostFades: number;
  /** 跟著主軌一起剪、但自己有調片段音量的軌：音量只帶主軌的。 */
  otherGains: number;
}

export const E_MISSING = "找不到「{name}」，算不出它在這份錄音的哪一段。把它放回原本的位置，或放到這份錄音旁邊，再匯入一次";
export const E_LENGTH = "時間軸用的錄音（{a}）跟現在開的這一份（{b}）不一樣長，對不起來";
export const E_NONE = "時間軸裡沒有用得上的片段";

/** 兩邊長度差在這以內（毫秒）算一樣長。跟接分軌錄音用的是同一個標準。 */
const SAME_MS = 100;
const GAIN_DB = 30;

const stem = (name: string) => name.replace(/\.[^.]+$/, "").toLowerCase();
const byName = (a: ForeignSource, b: ForeignSource) => a.name.localeCompare(b.name, undefined, { numeric: true });
const shape = (t: ForeignTrack) => t.clips.map((c) => [c.source, Math.round(c.inMs), Math.round(c.outMs), Math.round(c.startMs)].join(":")).join(",");

/** 當主軌的那一條：第一條有東西的。 */
const mainOf = (f: Foreign) => f.tracks.find((t) => t.clips.length);

function usedBy(f: Foreign, t: ForeignTrack): ForeignSource[] {
  const ids = new Set(t.clips.filter((c) => !c.warp).map((c) => c.source));
  return f.sources.filter((s) => ids.has(s.id));
}

/** 主軌用到的檔，照檔名排：這裡接檔也照這個順序。 */
export function mainSources(f: Foreign): ForeignSource[] {
  const main = mainOf(f);
  return main ? usedBy(f, main).sort(byName) : [];
}

/** 剪法跟主軌一模一樣、只是用另一個檔的軌：每個人各錄一個檔、一起剪的。主軌只用一個檔才算得出來。 */
export function mates(f: Foreign): ForeignSource[] {
  const main = mainOf(f);
  if (!main || mainSources(f).length !== 1) return [];
  const near = (a: number, b: number) => Math.abs(a - b) < f.frameMs / 2;
  const mine = main.clips.filter((c) => !c.warp);
  const ids = new Set<string>();
  for (const t of f.tracks) {
    const src = t.clips[0]?.source;
    if (t === main || !src || src === mine[0].source || t.clips.length !== mine.length) continue;
    if (t.clips.every((c, i) => c.source === src && !c.warp && !c.off && near(c.inMs, mine[i].inMs) && near(c.outMs, mine[i].outMs) && near(c.startMs, mine[i].startMs))) ids.add(src);
  }
  return f.sources.filter((s) => ids.has(s.id)).sort(byName);
}

/** 同一個錄音在時間軸檔裡登記了兩次：併成一個，不然會把它接兩次。to：來源的 id → 它其實是哪一個。 */
export function unite(f: Foreign, to: Readonly<Record<string, string>>): Foreign {
  const is = (id: string) => to[id] ?? id;
  return { ...f, sources: f.sources.filter((s) => is(s.id) === s.id), tracks: f.tracks.map((t) => ({ ...t, clips: t.clips.map((c) => (is(c.source) === c.source ? c : { ...c, source: is(c.source) })) })) };
}

/** 現在開的就是對方用的其中一個檔（檔名一樣）：只對那一個。 */
function sameFile(used: readonly ForeignSource[], target: Target): ForeignSource | null {
  const hit = used.filter((s) => stem(s.name) === stem(target.name));
  return hit.length === 1 ? hit[0] : null;
}

/** 要去量實際長度的來源檔（照檔名排）。現在開的就是其中一個檔時不用量。 */
export function sourcesToMeasure(f: Foreign, target: Target): ForeignSource[] {
  const main = mainOf(f);
  if (!main) return [];
  const used = usedBy(f, main);
  return sameFile(used, target) ? [] : [...used].sort(byName);
}

/** 每個來源檔在這份錄音的哪裡開始、多長。 */
function layout(f: Foreign, used: readonly ForeignSource[], target: Target, lens: Readonly<Record<string, number>>): Map<string, { off: number; len: number }> {
  const one = sameFile(used, target);
  if (one) return new Map([[one.id, { off: 0, len: target.durationMs }]]);
  const order = [...used].sort(byName);
  // 只有一個檔、量不到、但它自己說的長度跟這份一樣（差一格以內）：就是同一份錄音換了檔名
  if (order.length === 1 && lens[order[0].id] === undefined && order[0].durMs !== undefined && Math.abs(order[0].durMs - target.durationMs) <= f.frameMs + SAME_MS) return new Map([[order[0].id, { off: 0, len: target.durationMs }]]);
  const out = new Map<string, { off: number; len: number }>();
  let off = 0;
  for (const s of order) {
    const len = lens[s.id];
    if (len === undefined || !(len > 0)) throw new ForeignError(E_MISSING, { name: s.name });
    out.set(s.id, { off, len });
    off += len;
  }
  if (Math.abs(off - target.durationMs) > SAME_MS) throw new ForeignError(E_LENGTH, { a: formatMs(off), b: formatMs(target.durationMs) });
  return out;
}

/**
 * 對到現在這份錄音上。lens：量到的各來源檔長度（毫秒），用來源的 id 查。
 * only：只用這幾個來源（其他的找不到檔案），別的片段不匯入。對不起來丟 ForeignError。
 */
export function place(f: Foreign, target: Target, lens: Readonly<Record<string, number>>, newId: () => string = clipId, only?: ReadonlySet<string>): Placed {
  const main = mainOf(f);
  if (!main) throw new ForeignError(E_NONE);
  const used = usedBy(f, main).filter((s) => !only || only.has(s.id));
  if (!used.length) throw new ForeignError(E_NONE);
  const spots = layout(f, used, target, lens);
  const mine = shape(main);
  const others = new Set(f.tracks.filter((t) => t.clips.length).map(shape)).size - (mine ? 1 : 0);
  const mate = new Set(mates(f).map((s) => s.id));
  const otherGains = f.tracks.filter((x) => x !== main && x.clips.some((c) => c.gainDb) && (shape(x) === mine || mate.has(x.clips[0].source))).length;
  const clips: Clip[] = [];
  /** 每一段在對方時間軸上從哪到哪、前面是不是空白（淡化要靠這個找到是哪個接點）。 */
  const there: { from: number; to: number; gap: boolean }[] = [];
  // 時間一律整數毫秒
  const total = Math.round(target.durationMs);
  let [skipped, gaps] = [0, 0];
  let prev: ForeignClip | null = null;
  const end = (c: ForeignClip) => c.startMs + c.outMs - c.inMs;
  for (const c of [...main.clips].sort((a, b) => a.startMs - b.startMs)) {
    const spot = spots.get(c.source);
    if (!spot || c.warp) {
      skipped++;
      continue;
    }
    // 檔頭檔尾對齊到實際的邊：對方只準到一格，不對齊的話兩個檔相接的地方會多出幾毫秒的假剪接
    const from = c.inMs < 0.5 ? 0 : c.inMs;
    const to = spot.len - c.outMs < f.frameMs + 1 ? spot.len : c.outMs;
    const inMs = Math.max(0, Math.min(total, Math.round(spot.off + from)));
    const outMs = Math.max(0, Math.min(total, Math.round(spot.off + to)));
    if (outMs - inMs < MIN_CLIP_MS) {
      skipped++;
      continue;
    }
    const gap = prev ? c.startMs - end(prev) > f.frameMs / 2 : false;
    if (gap) gaps++;
    prev = c;
    const gainDb = c.gainDb ? Math.max(-GAIN_DB, Math.min(GAIN_DB, c.gainDb)) : 0;
    const last = clips[clips.length - 1];
    // 來源連著的兩段（只切開、沒剪掉東西）合成一段
    if (last && !gap && last.outMs === inMs && (last.gainDb ?? 0) === gainDb && !!last.muted === !!c.off) {
      last.outMs = outMs;
      there[there.length - 1].to = end(c);
      continue;
    }
    there.push({ from: c.startMs, to: end(c), gap });
    clips.push({ id: newId(), mediaId: target.mediaId, inMs, outMs, startMs: 0, ...(gainDb ? { gainDb } : {}), ...(c.off ? { muted: true } : {}) });
  }
  if (!clips.length) throw new ForeignError(E_NONE);
  let at = 0;
  for (const c of clips) {
    c.startMs = at;
    at += c.outMs - c.inMs;
  }
  // 淡化：那邊設多長這裡就多長。交叉淡化是兩段各往外多用一點、疊在一起（那邊也是這樣做的）。
  const near = f.frameMs / 2 + 0.5;
  const len = (c: Clip) => c.outMs - c.inMs;
  let fades = 0;
  for (const fade of main.fades) {
    const ms = fade.endMs - fade.startMs;
    const j = there.findIndex((x, i) => i > 0 && !x.gap && x.from >= fade.startMs - near && x.from <= fade.endMs + near);
    if (j > 0) {
      const [a, b] = [clips[j - 1], clips[j]];
      const half = a.muted || b.muted ? 0 : Math.floor(Math.min(ms / 2, total - a.outMs, b.inMs, len(a) / 3, len(b) / 3));
      if (half < 1) continue;
      a.outMs += half;
      b.inMs -= half;
      b.startMs -= half;
      fades++;
      continue;
    }
    const head = there.findIndex((x, i) => (i === 0 || x.gap) && Math.abs(x.from - fade.startMs) <= near);
    const tail = there.findIndex((x, i) => (i === there.length - 1 || there[i + 1].gap) && Math.abs(x.to - fade.endMs) <= near);
    if (head >= 0) clips[head].fadeInMs = Math.round(Math.min(ms, len(clips[head]) / 2));
    else if (tail >= 0) clips[tail].fadeOutMs = Math.round(Math.min(ms, len(clips[tail]) / 2));
    else continue;
    fades++;
  }
  return { clips, keptMs: at, others, skipped, gaps, fades, lostFades: main.fades.length - fades, otherGains };
}
