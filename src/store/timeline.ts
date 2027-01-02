// 最後更新：2027-01-02 14:11（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：註解跟著改名「搬移」
import { create } from "zustand";
import type { CutRange } from "../analysis/cuts";
import { derivedOf, timelineOf } from "../tracks/current";
import { outSpan } from "../tracks/derive";
import { endOf, type Clip } from "../tracks/model";
import { usePlayback } from "./playback";
import { useProject } from "./project";

// 縮放、捲動、選取都用剪完之後的時間。只有逐字稿選的字例外：字是釘在錄音上的。
/** 最多放大到一秒這麼寬（一毫秒 2 px）。波形是 5 毫秒一格，再大只是把同樣的格子拉寬。 */
export const MAX_PX_PER_SEC = 2000;
/** 按一次放大、縮小差幾倍。 */
export const ZOOM_STEP = 1.5;
/** 選取的範圍最短這麼長，比這短當作沒選。 */
const MIN_RANGE_MS = 20;

export interface GapSelection extends CutRange {
  track: string;
}

/** 分軌拆開時選的：某一條（混音或某支麥克風）上的一段，剪完之後的時間。 */
export interface LaneSelection extends CutRange {
  lane: string;
  track: string;
}

/** 一段時間。word：在逐字稿上複製出來的那一份（精華）選的字，剪掉時照剪字的規矩，只動那一份。 */
export interface RangeSelection extends CutRange {
  word?: boolean;
}

/** 選取的東西，六種只會有一種。 */
interface Selection {
  /** 片段的 id。 */
  clips: string[];
  /** 兩段之間的空白。 */
  gap: GapSelection | null;
  /** 一段時間：剛標好入點和出點、或選了一章。 */
  range: RangeSelection | null;
  /** 逐字稿正片選的字（主錄音的時間）。 */
  words: CutRange | null;
  /** 接點上的交叉淡化：接點後面那一段的 id。 */
  seam: string | null;
  /** 分軌其中一條上的一段。不算在 activeRange 裡：剪掉、搬動那些是對整個片段做的，這個只改那一條。 */
  lane: LaneSelection | null;
}

type Marks = Pick<TimelineStore, "markInMs" | "markOutMs">;

/** 有沒有標著入點或出點。 */
export const hasMarks = (s: Marks = useTimeline.getState()): boolean => s.markInMs !== null || s.markOutMs !== null;

/** 選著的正好是入點到出點那一段。 */
const onMarks = (s: Marks & Pick<Selection, "range">) => !!s.range && s.range.startMs === s.markInMs && s.range.endMs === s.markOutMs;

const NOTHING: Selection & Pick<TimelineStore, "moving"> = { clips: [], gap: null, range: null, words: null, seam: null, lane: null, moving: false };

interface TimelineStore extends Selection {
  /** 按了「搬移」，正在挑要放到哪裡。選別的東西就不搬了。 */
  moving: boolean;
  /** null = 看全長。 */
  pxPerSec: number | null;
  /** 看全長時的比例，也是縮小的下限。剪短之後不會自己放大，要按「符合畫面」才重算。 */
  fitPxPerSec: number;
  /** 時間軸看得到的寬度（px）。 */
  viewWidth: number;
  /** 畫面左緣是剪完之後的第幾毫秒。 */
  viewStartMs: number;
  /** 剪完的長度。 */
  durMs: number;
  /** 入點、出點：要輸出的那一段。跟選取分開記，點片段、清除選取都不會動到，要清只能清它自己。不存進專案。 */
  markInMs: number | null;
  markOutMs: number | null;
  /** 磁吸（N）。 */
  snap: boolean;
  /** 滑過波形就聽得到（Shift+S）。 */
  skim: boolean;
  showLoudness: boolean;
  /** 時間軸下面那條總覽條開著嗎。 */
  showOverview: boolean;
  /** 剛切了一刀、剛下標記的地方（剪完之後的毫秒）：畫面在那裡閃一下。n 每次加一，同一個位置連切兩次也會再閃。 */
  flash: { ms: number; n: number; whole: boolean } | null;
  /** whole：連時間尺一起閃（下標記），不然只閃軌道那一塊（切一刀）。 */
  flashAt: (ms: number, whole?: boolean) => void;
  /** 軌道太多放不下時往下捲了多少（px）。 */
  viewTop: number;
  /** 拉過高度的軌道。 */
  rowH: Record<string, number>;
  /** 正在改名字的章節。 */
  naming: string | null;
  /** 跟它同一次塗的其他幾段，名字和顏色一起改。 */
  mates: readonly string[];
  setNaming: (section: string | null, mates?: readonly string[]) => void;
  setViewTop: (px: number) => void;
  /** px 給 null 就回到預設高度。 */
  setRowH: (track: string, px: number | null) => void;
  /** 左邊放軌道名字的那一欄多寬；null = 預設。只記在這台電腦。 */
  headW: number | null;
  setHeadW: (px: number | null) => void;
  /** 主錄音的分軌各自多高：哪個錄音 → 哪一條 → 多高（當比例用）。只是畫面的排法，不進復原、不進專案檔。 */
  laneH: Record<string, Record<string, number>>;
  /** null = 這個錄音的分軌回到平分。 */
  setLaneH: (mediaId: string, sizes: Record<string, number> | null) => void;
  /** 哪幾個錄音的麥克風收起來了，只留混音一條。一樣只是畫面。 */
  laneFold: readonly string[];
  toggleLaneFold: (mediaId: string) => void;
  toggleSnap: () => void;
  toggleSkim: () => void;
  toggleLoudness: () => void;
  toggleOverview: () => void;
  /** I / O：回傳這一下有沒有湊成完整的一段。 */
  markIn: (ms: number) => boolean;
  markOut: (ms: number) => boolean;
  clearMark: (side: "in" | "out") => void;
  /** 入點、出點都拿掉。 */
  clearMarks: () => void;
  /** 剪輯改了：入點、出點跟著內容走。move 回傳原本那個位置現在在哪。中間剪光了就當沒標。 */
  moveMarks: (move: (ms: number) => number) => void;
  setClips: (ids: string[]) => void;
  setGap: (g: GapSelection) => void;
  setSeam: (rightClip: string) => void;
  setLaneRange: (l: LaneSelection) => void;
  /** 分軌拆開來修：開著的時候在其中一條上拖，選的是那一條，不是整個片段。不存進專案，每次開都是連著的。 */
  unlinked: boolean;
  toggleUnlinked: () => void;
  setRange: (r: CutRange | null, word?: boolean) => void;
  setWords: (r: CutRange) => void;
  clearSelection: () => void;
  setMoving: (on: boolean) => void;
  setViewWidth: (px: number) => void;
  /** refit：剛開檔、換檔，看全長時重新貼齊。 */
  setDuration: (ms: number, refit: boolean) => void;
  /** 縮放。anchorX = 固定住的位置（px）；不給就固定播放線，播放線不在畫面上時把它帶到中間。 */
  zoomBy: (factor: number, anchorX?: number) => void;
  setPxPerSec: (px: number | null) => void;
  /** 看全長；已經是全長就回到剛才放大的大小（⇧Z）。 */
  toggleFit: () => void;
  /** 按「符合畫面」之前放多大。 */
  zoomed: number | null;
  zoomToSelection: () => void;
  setViewStart: (ms: number) => void;
}

/** 夾在 [fit, MAX]。 */
export const clampZoom = (px: number, fit: number): number => Math.max(0.01, fit, Math.min(MAX_PX_PER_SEC, px));

/** 從目前的比例乘上倍率；回到全長（含誤差）就回 null。 */
export function nextZoom(cur: number | null, fit: number, factor: number): number | null {
  const next = clampZoom((cur ?? fit) * factor, fit);
  return next <= fit * 1.001 ? null : next;
}

/** 看全長時右邊留一點空，最後一段的邊緣才抓得到。 */
const FIT_MARGIN_PX = 24;

type View = Pick<TimelineStore, "pxPerSec" | "fitPxPerSec" | "viewWidth" | "viewStartMs" | "durMs">;

export const pxPerSecOf = (s: Pick<TimelineStore, "pxPerSec" | "fitPxPerSec">) => s.pxPerSec ?? s.fitPxPerSec;

const fitOf = (durMs: number, width: number) => Math.max(0.01, (Math.max(40, width - FIT_MARGIN_PX) * 1000) / Math.max(1, durMs));

/** 最後一段後面留多少空：整條長度的一半，放暫時用的片段、先複製一份擺旁邊。 */
export const TAIL_RATIO = 0.5;

/**
 * 最多能捲到哪裡（畫面左邊的時間）。結尾後面一定捲得到半條長度的空白，
 * 看全長時也一樣；放大到很大時，至少還能把結尾拉到畫面裡面一點。
 */
export function maxStartMs(s: View): number {
  const visible = (s.viewWidth / pxPerSecOf(s)) * 1000;
  const tail = s.durMs + s.durMs * TAIL_RATIO - visible;
  return Math.max(0, tail, s.pxPerSec === null ? 0 : s.durMs - visible * 0.9);
}

function clampStart(s: View, ms: number): number {
  return Math.max(0, Math.min(ms, maxStartMs(s)));
}

const withStart = (s: View, patch: Partial<View>, ms: number): Partial<View> => ({ ...patch, viewStartMs: clampStart({ ...s, ...patch }, ms) });

function readBool(key: string, fallback: boolean): boolean {
  try {
    const v = localStorage.getItem(key);
    return v == null ? fallback : v === "1";
  } catch {
    return fallback;
  }
}

function save(key: string, v: string): void {
  try {
    localStorage.setItem(key, v);
  } catch {
    // 無痕視窗不能存，這次有效就好
  }
}

function keep(key: string, v: boolean): boolean {
  save(key, v ? "1" : "0");
  return v;
}

function readHeights(): Record<string, number> {
  try {
    const v: unknown = JSON.parse(localStorage.getItem("aicut:rowH") ?? "{}");
    return v && typeof v === "object" ? (Object.fromEntries(Object.entries(v).filter(([, h]) => typeof h === "number")) as Record<string, number>) : {};
  } catch {
    return {};
  }
}

/** 左邊那一欄最窄、最寬。 */
export const HEAD_W = { min: 120, max: 360 };
const clampHeadW = (px: number) => Math.round(Math.min(HEAD_W.max, Math.max(HEAD_W.min, px)));

function readHeadW(): number | null {
  try {
    const v = Number(localStorage.getItem("aicut:headW"));
    return v > 0 ? clampHeadW(v) : null;
  } catch {
    return null;
  }
}

function readFold(): string[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem("aicut:laneFold") ?? "[]");
    return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function readLaneH(): Record<string, Record<string, number>> {
  try {
    const v: unknown = JSON.parse(localStorage.getItem("aicut:laneH") ?? "{}");
    if (!v || typeof v !== "object") return {};
    return Object.fromEntries(
      Object.entries(v)
        .filter(([, m]) => m && typeof m === "object")
        .map(([id, m]) => [id, Object.fromEntries(Object.entries(m as object).filter(([, h]) => typeof h === "number" && h >= 0))]),
    );
  } catch {
    return {};
  }
}

export const useTimeline = create<TimelineStore>((set, get) => ({
  ...NOTHING,
  pxPerSec: null,
  fitPxPerSec: 1,
  viewWidth: 800,
  viewStartMs: 0,
  durMs: 0,
  markInMs: null,
  markOutMs: null,
  snap: readBool("aicut:snapEnabled", true),
  // 預設關著：滑鼠經過就出聲會嚇到人
  skim: readBool("aicut:skim", false),
  showLoudness: readBool("aicut:showLoudness", false),
  showOverview: readBool("aicut:showOverview", true),
  flash: null,
  flashAt: (ms, whole = false) => set((s) => ({ flash: { ms, n: (s.flash?.n ?? 0) + 1, whole } })),
  viewTop: 0,
  rowH: readHeights(),
  zoomed: null,
  naming: null,
  mates: [],
  setNaming: (naming, mates = []) => set({ naming, mates }),
  setViewTop: (px) => set((s) => (s.viewTop === px ? s : { viewTop: px })),
  setRowH: (track, px) =>
    set((s) => {
      // 軌道的編號每個專案都不一樣，只留最近拉過的
      const { [track]: _old, ...rest } = s.rowH;
      const rowH = px === null ? rest : Object.fromEntries([...Object.entries(rest).slice(-40), [track, Math.round(px)]]);
      save("aicut:rowH", JSON.stringify(rowH));
      return { rowH };
    }),
  headW: readHeadW(),
  setHeadW: (px) => {
    const headW = px === null ? null : clampHeadW(px);
    save("aicut:headW", String(headW ?? ""));
    set({ headW });
  },
  laneFold: readFold(),
  toggleLaneFold: (mediaId) =>
    set((s) => {
      const rest = s.laneFold.filter((id) => id !== mediaId);
      const laneFold = rest.length === s.laneFold.length ? [...rest.slice(-20), mediaId] : rest;
      save("aicut:laneFold", JSON.stringify(laneFold));
      // 選著的那一段可能在收起來的麥克風上，看不到就不留著
      return { laneFold, lane: null };
    }),
  laneH: readLaneH(),
  setLaneH: (mediaId, sizes) =>
    set((s) => {
      // 只留最近動過的幾個錄音
      const { [mediaId]: _old, ...rest } = s.laneH;
      const laneH = sizes === null ? rest : Object.fromEntries([...Object.entries(rest).slice(-20), [mediaId, Object.fromEntries(Object.entries(sizes).map(([k, v]) => [k, Math.round(v * 10) / 10]))]]);
      save("aicut:laneH", JSON.stringify(laneH));
      return { laneH };
    }),
  toggleSnap: () => set((s) => ({ snap: keep("aicut:snapEnabled", !s.snap) })),
  toggleSkim: () => set((s) => ({ skim: keep("aicut:skim", !s.skim) })),
  toggleLoudness: () => set((s) => ({ showLoudness: keep("aicut:showLoudness", !s.showLoudness) })),
  toggleOverview: () => set((s) => ({ showOverview: keep("aicut:showOverview", !s.showOverview) })),

  markIn: (ms) => {
    const s = get();
    const end = s.markOutMs ?? s.range?.endMs ?? null;
    const whole = end !== null && end > ms + MIN_RANGE_MS;
    set({ ...NOTHING, markInMs: ms, markOutMs: whole ? end : null, range: whole ? { startMs: ms, endMs: end } : null });
    return whole;
  },
  markOut: (ms) => {
    const s = get();
    const start = s.markInMs ?? s.range?.startMs ?? null;
    const whole = start !== null && start < ms - MIN_RANGE_MS;
    set({ ...NOTHING, markOutMs: ms, markInMs: whole ? start : null, range: whole ? { startMs: start, endMs: ms } : null });
    return whole;
  },
  // 選著的正好是入點到出點，標記拿掉就一起放掉；選的是別的（章節）不動它
  clearMark: (side) => set((s) => ({ range: onMarks(s) ? null : s.range, ...(side === "in" ? { markInMs: null } : { markOutMs: null }) })),
  clearMarks: () => set((s) => ({ range: onMarks(s) ? null : s.range, markInMs: null, markOutMs: null })),
  moveMarks: (move) =>
    set((s) => {
      if (!hasMarks(s)) return s;
      let [a, b] = [s.markInMs === null ? null : Math.round(move(s.markInMs)), s.markOutMs === null ? null : Math.round(move(s.markOutMs))];
      if (a !== null && b !== null && b - a < MIN_RANGE_MS) a = b = null;
      if (a === s.markInMs && b === s.markOutMs) return s;
      return { markInMs: a, markOutMs: b, range: !onMarks(s) ? s.range : a !== null && b !== null ? { startMs: a, endMs: b } : null };
    }),
  setClips: (clips) => set({ ...NOTHING, clips }),
  setGap: (gap) => set({ ...NOTHING, gap }),
  setSeam: (seam) => set({ ...NOTHING, seam }),
  setLaneRange: (l) => {
    const [a, b] = [Math.max(0, Math.round(Math.min(l.startMs, l.endMs))), Math.round(Math.max(l.startMs, l.endMs))];
    set({ ...NOTHING, lane: b - a < MIN_RANGE_MS ? null : { lane: l.lane, track: l.track, startMs: a, endMs: b } });
  },
  unlinked: false,
  toggleUnlinked: () => set((s) => ({ unlinked: !s.unlinked, lane: null })),
  setRange: (r, word = false) => {
    const a = r ? Math.max(0, Math.round(Math.min(r.startMs, r.endMs))) : 0;
    const b = r ? Math.round(Math.max(r.startMs, r.endMs)) : 0;
    set({ ...NOTHING, range: b - a < MIN_RANGE_MS ? null : { startMs: a, endMs: b, ...(word ? { word } : {}) } });
  },
  setWords: (words) => set({ ...NOTHING, words }),
  clearSelection: () => set({ ...NOTHING }),
  setMoving: (moving) => set({ moving }),

  setViewWidth: (w) => set((s) => withStart(s, { viewWidth: w, fitPxPerSec: fitOf(s.durMs, w) }, s.viewStartMs)),
  setDuration: (durMs, refit) =>
    set((s) => {
      const fit = fitOf(durMs, s.viewWidth);
      // 剪短了就維持原本的比例，右邊空出來；變長到放不下才縮小
      return withStart(s, { durMs, fitPxPerSec: refit ? fit : Math.min(s.fitPxPerSec, fit) }, s.viewStartMs);
    }),
  setPxPerSec: (px) => {
    const s = get();
    s.zoomBy((px ?? s.fitPxPerSec) / pxPerSecOf(s));
  },
  zoomBy: (factor, anchorX) =>
    set((s) => {
      const from = pxPerSecOf(s) / 1000;
      const pxPerSec = nextZoom(s.pxPerSec, s.fitPxPerSec, factor);
      const to = (pxPerSec ?? s.fitPxPerSec) / 1000;
      let x = anchorX;
      let at = s.viewStartMs + (x ?? 0) / from;
      if (x === undefined) {
        at = usePlayback.getState().outMs;
        x = (at - s.viewStartMs) * from;
        // 播放線不在畫面上就放中間；太靠邊就往裡面收，放大之後才看得到它前後的東西
        x = x < 0 || x > s.viewWidth ? s.viewWidth / 2 : Math.min(s.viewWidth * 0.75, Math.max(s.viewWidth * 0.25, x));
      }
      return withStart(s, { pxPerSec }, at - x / to);
    }),
  toggleFit: () => {
    const s = get();
    // 已經是全長了：回到剛才的大小，還沒放大過就看播放線附近半分鐘
    if (s.pxPerSec === null) s.setPxPerSec(s.zoomed ?? s.viewWidth / 30);
    else set({ zoomed: s.pxPerSec, pxPerSec: null, fitPxPerSec: fitOf(s.durMs, s.viewWidth), viewStartMs: 0 });
  },
  zoomToSelection: () =>
    set((s) => {
      const r = s.lane ?? activeRange(s);
      if (!r) return {};
      const len = Math.max(50, r.endMs - r.startMs);
      const pxPerSec = clampZoom((s.viewWidth * 800) / len, s.fitPxPerSec);
      return withStart(s, { pxPerSec }, r.startMs - len * 0.12);
    }),
  setViewStart: (ms) =>
    set((s) => {
      const viewStartMs = clampStart(s, ms);
      return Math.abs(s.viewStartMs - viewStartMs) < 0.01 ? s : { viewStartMs };
    }),
}));

/** 選取的片段裡還在的，依時間排。 */
export function selectedClips(ids: readonly string[] = useTimeline.getState().clips): Clip[] {
  const id = useProject.getState().activeMediaId;
  if (!id || !ids.length) return [];
  const want = new Set(ids);
  return timelineOf(id)
    .tracks.flatMap((t) => t.clips.filter((c) => want.has(c.id)))
    .sort((a, b) => a.startMs - b.startMs);
}

/**
 * 入點、出點標出來要輸出的那一段。只標了一邊：入點就是到結尾，出點就是從頭開始。沒標回 null。
 * 選片段、選章節不算，按輸出才不會不小心只出一小段。
 */
export function markedRange(endMs: number, s: Marks = useTimeline.getState()): CutRange | null {
  if (!hasMarks(s)) return null;
  const r = { startMs: s.markInMs ?? 0, endMs: Math.min(s.markOutMs ?? endMs, endMs) };
  return r.endMs - r.startMs >= MIN_RANGE_MS ? r : null;
}

/** 選到的範圍，剪完之後的時間。選的字全部都剪掉了就沒有範圍。 */
export function activeRange(s: Selection = useTimeline.getState()): CutRange | null {
  if (s.range) return s.range;
  if (s.gap) return { startMs: s.gap.startMs, endMs: s.gap.endMs };
  const id = useProject.getState().activeMediaId;
  if (s.words && id) {
    return outSpan(derivedOf(id), s.words);
  }
  const clips = selectedClips(s.clips);
  return clips.length ? { startMs: clips[0].startMs, endMs: Math.max(...clips.map(endOf)) } : null;
}
