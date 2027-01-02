// 最後更新：2027-01-02 15:01（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：新增：對著麥克風說話變成文字（剪輯台的辨識）
// 剪輯台這一頭：在這台電腦上辨識（src-tauri/src/dictate.rs），人名照詞表改。
import { listen } from "@tauri-apps/api/event";
import { findFixes, type Entry } from "../analysis/glossary";
import { api, type SpeechEvent } from "../api";
import { glossary } from "../pipeline/glossary";
import type { Recognizer } from "./dictation";

/** 先告訴模型會聽到什麼：句子很短，沒有前後文可以猜，「淡入」「章節二」這些不講會聽錯。 */
const HINT = "請 AI 幫忙剪節目：往前播五秒、剪掉第三段、復原、逐字稿、章節、片段、配樂、淡入、精華。";

/** 詞表上「一定是聽錯」的改掉；要看上下文的不動，人送出前會自己看一眼。 */
export function fixSpoken(text: string, entries: readonly Entry[]): string {
  const one = { words: [{ id: 0, text, startMs: 0, endMs: 0 }], sentences: [{ id: 0, wordIds: [0], text, startMs: 0, endMs: 0 }] };
  return findFixes(one as unknown as Parameters<typeof findFixes>[0], entries)
    .filter((f) => !f.ask)
    .sort((x, y) => y.a - x.a)
    .reduce((s, f) => s.slice(0, f.a) + f.right + s.slice(f.b), text);
}

/** 接在打到一半的字後面。英文和英文中間才要空一格。 */
export function addSpoken(draft: string, said: string): string {
  return draft + (/[A-Za-z0-9,.!?;:]$/.test(draft) && /^[A-Za-z0-9]/.test(said) ? " " : "") + said;
}

export const deskRecognizer: Recognizer = {
  open: (id) => api.dictateOpen(id, HINT),
  finish: async (id, pcm) => fixSpoken(await api.dictateFinish(id, pcm), glossary()),
  cancel: (id) => void api.dictateCancel(id).catch(() => {}),
  setup: async (id, on) => {
    const un = await listen<SpeechEvent>("local-asr", ({ payload: p }) => {
      if (p.job_id !== id) return;
      if (p.event === "engine") on({ what: "engine", pct: null });
      if (p.event === "download") on({ what: "model", pct: p.pct ?? null });
    });
    try {
      await api.dictateSetup(id);
    } finally {
      un();
    }
  },
  cancelSetup: (id) => void api.mediaCancel(id).catch(() => {}),
};
