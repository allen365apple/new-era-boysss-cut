// 最後更新：2027-01-02 14:30（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：新檔：最常用的八個快捷鍵（練習場教的、快捷鍵總表最上面那一排）
import { command } from "./registry";

interface BasicKey {
  id: string;
  does: string;
  /** 這個鍵不是一般的指令（J、K、L 由鍵盤那邊自己處理）。 */
  key?: string;
}

/** 做什麼用最短的話講。鍵從指令那邊拿，改了快捷鍵這裡會跟著變。 */
export const BASIC_KEYS: readonly BasicKey[] = [
  { id: "playback.toggle", does: "播放、停" },
  { id: "j", key: "J", does: "往回" },
  { id: "k", key: "K", does: "停" },
  { id: "l", key: "L", does: "往前、快轉" },
  { id: "edit.blade", does: "切一刀" },
  { id: "edit.trimStart", does: "剪掉前面" },
  { id: "edit.trimEnd", does: "剪掉後面" },
  { id: "edit.undo", does: "復原" },
];

export const shortcutOf = (k: { id: string; key?: string }): string => k.key ?? command(k.id)?.shortcuts?.[0] ?? "";
