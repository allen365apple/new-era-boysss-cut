// 最後更新：2027-01-02 18:43（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：步驟換個名字存，退回舊版時舊版不會接錯
// 復原紀錄存起來之前先變小：一步只記「跟前一步差在哪」。
// 剪一刀，後面每一段都往前移，所以每一步的時間軸幾乎整條都是新的物件；六十步原樣存，每剪一刀就要抄四萬個片段。
// 大部分片段只是位置移了同樣多，記成「前一步的第幾段起、連續幾段、移多少」就好。展開後跟原本一模一樣。
import type { Clip, Timeline, Track } from "../tracks/model";
import type { Snapshot } from "./edits";
import type { History } from "./history";

/** 前一步同一條軌的第 from 段起，連續 count 段，都移 shift 毫秒。 */
type Moved = [from: number, count: number, shift: number];
/** rest 裡的 clips、tracks 是空的，只佔位置：展開後連欄位的順序都一樣。 */
interface SlimTrack {
  /** 前一步的第幾條軌；-1 = 那時候還沒有。 */
  of: number;
  /** 沒有這一格 = 整條都沒變。 */
  now?: { rest: Track; clips: (Moved | Clip)[] };
}
type SlimTimeline = { full: Timeline } | { base: number; rest: Timeline; tracks: SlimTrack[] };

type SlimSnapshot = Omit<Snapshot, "timeline"> & { timeline: number | null };
type SlimStep = Omit<History["pool"][number], "before" | "after"> & { before: SlimSnapshot; after: SlimSnapshot };
/** 步驟放在 steps，不叫 pool：退回舊版時，舊版看到沒有 pool 就整份不用，不會把編號當成時間軸接回去。 */
export interface SlimHistory extends Omit<History, "pool"> {
  steps: SlimStep[];
  timelines: SlimTimeline[];
}

const isMoved = (x: Moved | Clip): x is Moved => Array.isArray(x);

/** 除了位置都一樣。 */
function onlyMoved(a: Clip, b: Clip): boolean {
  if (a === b) return true;
  const keys = Object.keys(a) as (keyof Clip)[];
  const other = Object.keys(b);
  // 移了再移回來要是同一個數，小數對不上的就整段記
  return keys.length === other.length && keys.every((k, i) => k === other[i] && (k === "startMs" || a[k] === b[k])) && a.startMs + (b.startMs - a.startMs) === b.startMs;
}

function slimClips(was: readonly Clip[], now: readonly Clip[]): (Moved | Clip)[] {
  const at = new Map(was.map((c, i) => [c.id, i]));
  const out: (Moved | Clip)[] = [];
  for (const c of now) {
    const i = at.get(c.id);
    if (i === undefined || !onlyMoved(was[i], c)) {
      out.push(c);
      continue;
    }
    const last = out[out.length - 1];
    if (last && isMoved(last) && last[0] + last[1] === i && was[i].startMs + last[2] === c.startMs) last[1]++;
    else out.push([i, 1, c.startMs - was[i].startMs]);
  }
  return out;
}

function slim(was: Timeline, now: Timeline): Omit<Extract<SlimTimeline, { base: number }>, "base"> {
  return {
    rest: { ...now, tracks: [] },
    tracks: now.tracks.map((t): SlimTrack => {
      const of = was.tracks.findIndex((x) => x.id === t.id);
      if (of >= 0 && was.tracks[of] === t) return { of };
      return { of, now: { rest: { ...t, clips: [] }, clips: slimClips(was.tracks[of]?.clips ?? [], t.clips) } };
    }),
  };
}

/** 做過的修改不會再變：每一步只比一次，之後每剪一刀只有新的那一步要比。 */
const made = new WeakMap<Timeline, { was: Timeline; slim: ReturnType<typeof slim> }>();

export function slimHistory(h: History): SlimHistory {
  const timelines: SlimTimeline[] = [];
  const at = new Map<Timeline, number>();
  const keep = (t: Timeline | null, was: Timeline | null): number | null => {
    if (!t) return null;
    const had = at.get(t);
    if (had !== undefined) return had;
    const base = was ? at.get(was) : undefined;
    if (!was || base === undefined) timelines.push({ full: t });
    else {
      let x = made.get(t);
      if (x?.was !== was) made.set(t, (x = { was, slim: slim(was, t) }));
      timelines.push({ base, ...x.slim });
    }
    at.set(t, timelines.length - 1);
    return timelines.length - 1;
  };
  const steps: SlimStep[] = [];
  // 從最早的一步開始排，每一步的前一步才會先在裡面
  for (const i of new Set([...h.past, ...[...h.future].reverse(), ...h.pool.keys()])) {
    const { before, after } = h.pool[i];
    const a = { ...before, timeline: keep(before.timeline, null) };
    steps[i] = { ...h.pool[i], before: a, after: { ...after, timeline: keep(after.timeline, before.timeline) } };
  }
  const { pool: _pool, ...rest } = h;
  return { ...rest, steps, timelines };
}

/** 存著的 → 原本的樣子。以前存的沒有變小，原樣回去。 */
export function fullHistory(h: History | SlimHistory): History {
  if (!("timelines" in h)) return h;
  const { timelines, steps, ...rest } = h;
  const made: Timeline[] = [];
  for (const x of timelines) {
    if ("full" in x) {
      made.push(x.full);
      continue;
    }
    const was = made[x.base];
    made.push({
      ...x.rest,
      tracks: x.tracks.map(({ of, now }): Track => {
        if (!now) return was.tracks[of];
        const clips = now.clips.flatMap((c): Clip[] => (isMoved(c) ? was.tracks[of].clips.slice(c[0], c[0] + c[1]).map((k) => (c[2] ? { ...k, startMs: k.startMs + c[2] } : k)) : [c]));
        return { ...now.rest, clips };
      }),
    });
  }
  const fat = (s: SlimSnapshot): Snapshot => ({ ...s, timeline: s.timeline === null ? null : made[s.timeline] });
  return { ...rest, pool: steps.map((p) => ({ ...p, before: fat(p.before), after: fat(p.after) })) };
}
