// 最後更新：2027-01-02 14:19（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：剛放在播放線那裡的，留一個「改放建議的位置」
import { create } from "zustand";
import type { CueSpot } from "../analysis/cueSpots";
import type { CueMusic } from "../tracks/cues";
import type { Derived } from "../tracks/derive";
import type { CueKind, Timeline } from "../tracks/model";

export interface CuePlacing {
  mediaId: string;
  kind: CueKind;
  spots: readonly CueSpot[];
  i: number;
  music: CueMusic;
  /** 開始挑的時候的時間軸：中途被別的動作改過就不挑了。 */
  from: Timeline;
  /** 這首配樂還沒放（或先拿掉）的樣子，每個位置都從這裡算。 */
  base: Timeline;
  /** 放在第 i 個位置的樣子。 */
  d: Derived;
  clip: string;
  /** 開始挑之前播放線在哪，取消就放回去。 */
  headMs: number;
  /** 為了這次才加進專案的音樂，取消就收掉。 */
  fresh: boolean;
}

/** 剛放在播放線那裡的那一首：時間軸還是那一份，才問要不要改放建議的位置。 */
export interface CueJust {
  mediaId: string;
  kind: CueKind;
  tl: Timeline;
}

export const useCuePlace = create<{ now: CuePlacing | null; busy: CueKind | null; just: CueJust | null }>(() => ({ now: null, busy: null, just: null }));
