// 最後更新：2027-01-02 14:51（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：告訴 AI 的章節時間跟畫面上一樣，配樂不算進去
// 給 AI 看的章節清單。「第幾章」一律是這份清單的順序（照成品聽到的先後），每個工具都從這裡換算。
import { applySections, type ShownPart } from "../analysis/outline";
import type { CutRange } from "../analysis/cuts";
import type { Transcript } from "../analysis/types";
import { chapterRows, type ChapterRow } from "../store/chapterRows";
import { shownChapters } from "../store/chapters";
import { useEdits } from "../store/edits";
import { freeOutlineOf, outlineOf } from "../store/outline";
import { useTranscript } from "../store/transcript";
import { formatDuration } from "../time";
import type { Derived } from "../tracks/derive";
import { int, nth, open, ToolError } from "./kit";

/** 現在畫面上的章節（照顏色的那一份；沒塗顏色就是 AI 自己分的）。 */
export function chaptersOf(mediaId: string, t: Transcript): ShownPart[] {
  const sections = useEdits.getState().sections[mediaId] ?? [];
  const main = outlineOf(mediaId);
  return shownChapters(main, freeOutlineOf(mediaId), sections, "color", applySections(main, sections, t)).parts;
}

/** 章節面板上的那一份清單，一段一行。 */
export function rowsNow(mediaId: string, d: Derived): ChapterRow[] {
  const t = useTranscript.getState().byMedia[mediaId];
  return t ? chapterRows(chaptersOf(mediaId, t), d, t, useEdits.getState().sections[mediaId]) : [];
}

export interface Listed {
  part: ShownPart;
  /** 在成品的哪幾處；整章剪掉了是空的。 */
  rows: ChapterRow[];
}

export function listedChapters(mediaId: string, d: Derived): Listed[] {
  const out: Listed[] = [];
  for (const r of rowsNow(mediaId, d)) {
    if (!r.part) continue;
    let one = out.find((x) => x.part === r.part);
    if (!one) out.push((one = { part: r.part, rows: [] }));
    if (r.at) one.rows.push(r);
  }
  return out;
}

const span = (r: CutRange) => `${formatDuration(r.startMs)}–${formatDuration(r.endMs)}`;

export function chapterLines(mediaId: string, d: Derived): string {
  const list = listedChapters(mediaId, d);
  if (!list.length) return "章節：還沒分。";
  const rows = list.map(({ part: p, rows: at }, i) => {
    const state = !at.length ? "（整段已剪掉）" : at.length > 1 ? `被別的內容隔成 ${at.length} 處：${at.map((r) => span(r.own!)).join("、")}` : span(at[0].own!);
    return `${i + 1}. 第 ${nth(p.from)}–${nth(p.to)} 句，${state}：「${p.title}」`;
  });
  return `章節（${list.length} 段，照成品的先後）：\n${rows.join("\n")}`;
}

/** AI 說的第幾章。 */
export function chapterAt(mediaId: string, v: unknown, name: string): Listed & { n: number } {
  const { d } = open(mediaId);
  const list = listedChapters(mediaId, d);
  const n = int(v);
  const hit = n === null ? undefined : list[n - 1];
  if (!hit) throw new ToolError(list.length ? `${name} 要是 1 到 ${list.length}（照 get_state 列的順序）。` : "這一集還沒有分章節，改用句子編號或時間講。");
  return { ...hit, n: n! };
}

/** 哪幾章現在被別的內容隔開（之前就隔開的不算）。 */
export function splitChapters(mediaId: string, d: Derived, before: readonly Listed[]): Listed[] {
  return listedChapters(mediaId, d).filter((x) => x.rows.length > Math.max(1, before.find((b) => b.part.from === x.part.from)?.rows.length ?? 1));
}

export const splitLine = (list: readonly Listed[]): string =>
  list.map(({ part, rows }) => `注意：「${part.title}」現在被隔成 ${rows.length} 處（${rows.map((r) => span(r.own!)).join("、")}）。`).join("");
