// 最後更新：2027-01-02 17:03（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：拉章節邊界時看手上那一份
// 畫面上的章節：使用者塗的顏色加上 AI 分的內容。面板與時間軸看同一份。
import { useMemo } from "react";
import { applySections, transcriptKey, type Outline, type ShownPart } from "../analysis/outline";
import type { Transcript } from "../analysis/types";
import type { Section } from "../tracks/sections";
import { pickOutline, useOutline, type OutlineView } from "./outline";
import { useTranscript } from "./transcript";
import { useSections } from "./trial";

const NO_PARTS: ShownPart[] = [];

export interface Chapters {
  transcript: Transcript | null;
  /** 現在看的那一種用的是哪一份分析；還沒分過是 null。 */
  outline: Outline | null;
  sections: Section[];
  /** 章節面板列的：照顏色，或 AI 自己分的。 */
  parts: ShownPart[];
  /** 照顏色的那一份（時間軸的章節條一律用這份，跟面板看哪一種無關）。 */
  byColor: ShownPart[];
  /** 沒塗顏色就只有 AI 自己分的。 */
  view: OutlineView;
}

/**
 * 面板要列哪一份。`main` 是主要那份（沒塗顏色時 AI 自己分的，或照顏色分的），`kept` 是另外留著的「AI 自己分的」。
 * 沒塗顏色：只有一種，有哪份就列哪份。塗了顏色：照使用者選的；選「AI 自己分」而旁邊沒留，主要那份如果本來就沒看顏色也算。
 */
export function shownChapters(main: Outline | null, kept: Outline | null, sections: readonly Section[], wanted: OutlineView, byColor: ShownPart[]): Pick<Chapters, "outline" | "parts" | "view"> {
  const free = kept ?? (main && !main.basis ? main : null);
  if (!sections.length) {
    const only = main ?? free;
    return { outline: only, parts: only?.parts ?? NO_PARTS, view: "free" };
  }
  if (wanted === "free") return { outline: free, parts: free?.parts ?? NO_PARTS, view: "free" };
  return { outline: main, parts: byColor, view: "color" };
}

export function useChapters(mediaId: string | null): Chapters {
  const transcript = useTranscript((s) => (mediaId ? (s.byMedia[mediaId] ?? null) : null));
  const stored = useOutline((s) => (mediaId ? (s.byMedia[mediaId] ?? null) : null));
  const kept = useOutline((s) => (mediaId ? (s.free[mediaId] ?? null) : null));
  const past = useOutline((s) => (mediaId ? s.past[mediaId] : undefined));
  const wanted = useOutline((s) => (mediaId ? s.view[mediaId] : undefined)) ?? "color";
  const sections = useSections(mediaId);
  const ok = (o: Outline | null) => (o && transcript && o.transcript === transcriptKey(transcript) ? o : null);
  // 復原或重做之後，章節的範圍可能對回被換掉的那一份
  const main = useMemo(() => (transcript ? pickOutline(stored && stored.transcript === transcriptKey(transcript) ? stored : null, past, sections, transcript) : null), [stored, past, sections, transcript]);
  const byColor = useMemo(() => (transcript ? applySections(main, sections, transcript) : NO_PARTS), [main, sections, transcript]);
  return { transcript, sections, byColor, ...shownChapters(main, ok(kept), sections, wanted, byColor) };
}
