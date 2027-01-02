// 最後更新：2027-01-02 17:03（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：正在拉的章節邊界也放這裡，放開才寫進專案
// 正在拉、還沒寫進專案的音量與章節邊界。畫面（和播放）看這一份；專案、復原、存檔都不知道有它。
import { create } from "zustand";
import type { Stems } from "../stems/model";
import type { Timeline } from "../tracks/model";
import type { Section } from "../tracks/sections";
import { useEdits } from "./edits";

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

/** 正在拉的章節邊界。另外放：播放和波形都在聽上面那一份，章節跟它們無關。 */
interface TriedSections {
  mediaId: string;
  /** 開始拉的時候專案裡的那一份。專案那邊換了（復原、AI 改的），手上這份就不算。 */
  base: readonly Section[];
  list: Section[];
}

export const useSectionTrial = create<{ now: TriedSections | null }>(() => ({ now: null }));

const NO_SECTIONS: Section[] = [];
const shown = (mediaId: string | null, saved: Section[], now: TriedSections | null) => (now?.mediaId === mediaId && now.base === saved ? now.list : saved);

/** 畫面上的章節：正在拉就是手上的，不然是專案裡的。 */
export function useSections(mediaId: string | null): Section[] {
  const saved = useEdits((s) => (mediaId ? (s.sections[mediaId] ?? NO_SECTIONS) : NO_SECTIONS));
  return useSectionTrial((s) => shown(mediaId, saved, s.now));
}

export const shownSections = (mediaId: string): Section[] => shown(mediaId, useEdits.getState().sections[mediaId] ?? NO_SECTIONS, useSectionTrial.getState().now);
