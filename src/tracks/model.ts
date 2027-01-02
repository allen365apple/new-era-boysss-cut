// 最後更新：2027-01-02 13:52（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：中場配樂改成跟開頭一樣空出時間，後面往後讓；以前墊著放的不動
// 時間軸的資料：好幾條軌道，每條上面放片段。設計見 docs/timeline-v2.md。
// 時間一律是整數毫秒：48 kHz 下 1 毫秒剛好 48 個 frame，畫面、播放、輸出三邊才不會有進位差。
import type { CutRange, Join } from "../analysis/cuts";

export interface Clip {
  id: string;
  mediaId: string;
  /** 用到來源的哪一段。 */
  inMs: number;
  outMs: number;
  /** 放在剪完的時間軸的哪裡。 */
  startMs: number;
  /** 自己取的名字（「開頭精華」）；沒有就照章節顯示。 */
  name?: string;
  /** 自己的顏色（COLORS 的編號），蓋過章節的：複製出來的精華跟正片是同一段來源，不另外記就會變成同一個顏色。 */
  color?: number;
  gainDb?: number;
  fadeInMs?: number;
  fadeOutMs?: number;
  muted?: boolean;
  /** 這一段前面的接點是 AI 接順過、或手動調過的。 */
  join?: Join;
  /** 這一段跟前一段接起來的地方，人自己加的交叉淡化。沒有就是直接接。 */
  xfade?: Xfade;
  /** 這一段是一鍵加的開頭／中場配樂，要跟著哪個接點走。 */
  cue?: Cue;
}

export type CueKind = "opening" | "break";

/** 順手替前後段補的淡化。配樂拿掉時還是這個數字，就跟著拿掉。 */
export interface CueFade {
  id: string;
  ms: number;
}

/**
 * 配樂跟著的接點。要讓出的空白記在配樂這邊，不記在錄音片段上：
 * 配樂刪掉，空白自己就沒了；錄音怎麼切、怎麼搬都不用每個動作記得帶著它。
 */
export interface Cue {
  kind: CueKind;
  /** 音樂開頭比右邊的內容早多少。 */
  leadMs: number;
  /** 主軌的哪一段前面要讓出空白、讓多少。沒有 next 的中場是以前的放法：墊在講話下面，不空時間。 */
  next?: string;
  gapMs?: number;
  /** 接點是為了放這首才切開的：拿掉的時候接回去。 */
  cut?: true;
  /** 接上的那份錄音自己帶來的配樂：一樣跟著接點、留著空白，只是按鈕管的是另一首。 */
  extra?: true;
  /** 左邊尾巴補的淡出、右邊開頭補的淡入。 */
  out?: CueFade;
  in?: CueFade;
}

/**
 * 人加的交叉淡化。記下當時接在來源的哪裡（不記片段的 id：前一段再被切一刀，靠接點的那一半 id 會換）：
 * 之後接點動過（修剪、搬走、換了鄰居）就對不上，等於沒加，不用每個動作都記得清掉它。
 */
export interface Xfade {
  /** 前一段是哪個錄音。 */
  src: string;
  /** 前一段當時的 outMs、這一段當時的 inMs。 */
  out: number;
  in: number;
  /** 總長（毫秒）。 */
  ms: number;
}

/** main 主要錄音（照逐字稿剪的那一條）；voice 另外加的錄音；audio 音效配樂。前兩種是「錄音」區，見 zones.ts。 */
export type TrackKind = "main" | "voice" | "audio";

export interface Track {
  id: string;
  kind: TrackKind;
  name?: string;
  muted?: boolean;
  locked?: boolean;
  /** 有人說話時自動壓低。 */
  duck?: boolean;
  gainDb?: number;
  /** 依起點排序。 */
  clips: Clip[];
}

/** 用字或章節剪掉的一段（來源時間），以及剪掉之前主軌在那裡的樣子。放回來時才能跟原本一樣。 */
export interface Removed extends CutRange {
  clips: Clip[];
  /** 那裡原本就切開、但前後連著的地方。 */
  splits: number[];
}

export interface Timeline {
  /** 主軌自動接合：前後永遠相連。 */
  autoJoin: boolean;
  /** 第一條一定是主軌，接著是其他錄音，最後是音效配樂。 */
  tracks: Track[];
  /** 新的在後面；整段都放回來了就不留。 */
  removed?: Removed[];
}

/** 切出來、修出來的片段最短這麼長。 */
export const MIN_CLIP_MS = 40;

export const lenOf = (c: Pick<Clip, "inMs" | "outMs">) => c.outMs - c.inMs;
export const endOf = (c: Pick<Clip, "inMs" | "outMs" | "startMs">) => c.startMs + c.outMs - c.inMs;
export const mainOf = (tl: Timeline): Track => tl.tracks[0];
export const trackEnd = (t: Pick<Track, "clips">) => t.clips.reduce((e, c) => Math.max(e, endOf(c)), 0);
/** 整條時間軸多長（最晚結束的那一段）。 */
export const durationOf = (tl: Timeline) => tl.tracks.reduce((e, t) => Math.max(e, trackEnd(t)), 0);

let seq = 0;
/** 時間加流水號加亂數：重新整理後新的 id 也不會撞到存檔裡的。 */
const newId = (kind: string) => `${kind}${Date.now().toString(36)}${(seq++).toString(36)}${Math.random().toString(36).slice(2, 5)}`;
export const clipId = () => newId("c");
export const trackId = () => newId("t");
export const sectionId = () => newId("k");

export function newTimeline(mediaId: string, durationMs: number): Timeline {
  const outMs = Math.round(durationMs);
  return {
    autoJoin: true,
    tracks: [
      { id: "main", kind: "main", clips: outMs > 0 ? [{ id: "c0", mediaId, inMs: 0, outMs, startMs: 0 }] : [] },
      { id: "t1", kind: "audio", clips: [] },
    ],
  };
}

export interface Found {
  track: Track;
  clip: Clip;
  trackIndex: number;
  index: number;
}

export function findClip(tl: Timeline, id: string): Found | null {
  for (let trackIndex = 0; trackIndex < tl.tracks.length; trackIndex++) {
    const track = tl.tracks[trackIndex];
    const index = track.clips.findIndex((c) => c.id === id);
    if (index >= 0) return { track, clip: track.clips[index], trackIndex, index };
  }
  return null;
}

/** 起點在 ms 或之前的最後一段；都在後面回 -1。 */
export function lastStartingBy(clips: readonly Clip[], ms: number): number {
  let lo = 0;
  let hi = clips.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (clips[mid].startMs <= ms) lo = mid + 1;
    else hi = mid - 1;
  }
  return hi;
}

/** ms 落在哪一段；空白處回 null。正好在兩段之間算後一段；重疊的地方算後面那段。 */
export function clipAtMs(track: Pick<Track, "clips">, ms: number): Clip | null {
  const i = lastStartingBy(track.clips, ms);
  for (let j = i; j >= Math.max(0, i - 1); j--) if (ms < endOf(track.clips[j])) return track.clips[j];
  return null;
}

/** ms 落在哪段空白（結尾之後不算）。 */
export function gapAtMs(track: Pick<Track, "clips">, ms: number): CutRange | null {
  if (ms < 0 || clipAtMs(track, ms)) return null;
  const i = lastStartingBy(track.clips, ms);
  const next = track.clips[i + 1];
  if (!next) return null;
  return { startMs: i >= 0 ? Math.max(endOf(track.clips[i]), i > 0 ? endOf(track.clips[i - 1]) : 0) : 0, endMs: next.startMs };
}

/** 兩段前後相連、來源也接得起來：切開而已，聽起來是連續的。 */
/** 這一段實際開多大聲：自己的加上整條軌的。 */
export const gainOf = (t: Track, c: Clip) => (c.gainDb ?? 0) + (t.gainDb ?? 0);

export const continuous = (a: Clip, b: Clip) => a.mediaId === b.mediaId && a.outMs === b.inMs && endOf(a) === b.startMs && (a.gainDb ?? 0) === (b.gainDb ?? 0) && !a.muted === !b.muted;
