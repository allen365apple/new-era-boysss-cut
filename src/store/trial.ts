// 最後更新：2027-01-02 15:41（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：新檔：正在拉、還沒寫進專案的音量
// 正在拉、還沒寫進專案的音量。左邊的數字、播放、波形看這一份；專案、復原、存檔都不知道有它。
import { create } from "zustand";
import type { Stems } from "../stems/model";
import type { Timeline } from "../tracks/model";

export interface Trial {
  mediaId: string;
  /** 在拉哪一支拉桿：track:軌道、lane:分軌、part（分軌上選的那一段）。 */
  key: string;
  db: number;
  /** 照這個音量的話，時間軸（或分軌）會是什麼樣子。沒給的那一份照專案裡的。 */
  timeline?: Timeline;
  stems?: Stems;
}

export const useTrial = create<{ now: Trial | null }>(() => ({ now: null }));

/** null = 放開了，或不要了。 */
export const tryGain = (now: Trial | null): void => useTrial.setState({ now });

/** 這一支拉桿旁邊的數字：正在拉就是手上的，不然是專案裡的。 */
export const useTriedDb = (key: string, saved: number): number => useTrial((s) => (s.now?.key === key ? s.now.db : saved));
