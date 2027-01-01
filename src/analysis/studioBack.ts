// 最後更新：2027-01-02 07:00（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：新增：在上架工作台改的集數、章節名字，哪幾個要帶回剪輯台
// 純函式。問答的樣子見工作台的 docs/subscription.md「改的名字帶回剪輯台」。
import { CHAPTER_TITLE_MAX, META_MAX } from "./shownotes";

/** 這一集上次帶去工作台的紀錄，跟專案一起存。 */
export interface StudioRef {
  /** 工作台給的編號。 */
  id: string;
  /** 帶過去的章節：送出去的時間 → 剪輯台的哪一段。之後再剪，時間會變，編號不會。 */
  marks: { ms: number; id: string }[];
  /** 已經換過的（"no" 或 章節編號 → 換成什麼）。人在剪輯台改回去之後，同一個名字不再換第二次。 */
  took: Record<string, string>;
}

/** 帶過去的章節最多這麼多段。 */
export const STUDIO_CHAPTERS = 60;
const EPISODE = "no";
const keyOf = (id: string) => `c:${id}`;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

export function sanitizeStudio(raw: unknown): StudioRef | undefined {
  if (!isObj(raw) || typeof raw.id !== "string" || !/^[\w-]{8,64}$/.test(raw.id)) return undefined;
  const marks = (Array.isArray(raw.marks) ? raw.marks : []).filter((m): m is { ms: number; id: string } => isObj(m) && typeof m.ms === "number" && Number.isFinite(m.ms) && typeof m.id === "string").slice(0, STUDIO_CHAPTERS);
  const took = isObj(raw.took) ? Object.entries(raw.took).filter((e): e is [string, string] => typeof e[1] === "string") : [];
  return { id: raw.id, marks: marks.map(({ ms, id }) => ({ ms, id })), took: Object.fromEntries(took.slice(0, 500)) };
}

/** 外面來的字：只當純文字，一行，不超過自己的上限。 */
const plain = (v: unknown, max: number): string => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ").trim().slice(0, max).trim() : "");

export interface Brought {
  /** 新的集數；沒有要換是 null。 */
  episodeNo: string | null;
  /** 章節編號 → 新名字。 */
  titles: Record<string, string>;
  took: Record<string, string>;
}

/**
 * 工作台回的改動裡，哪幾個要換。`now` 是剪輯台現在會送出去的值。
 * 剪輯台的值還是當初送的那個（was）才換；兩邊都改過留剪輯台的；換過一次的不再換。沒有要換的回 null。
 */
export function pickBack(raw: unknown, ref: StudioRef, now: { episodeNo: string; titles: ReadonlyMap<string, string> }): Brought | null {
  if (!isObj(raw)) return null;
  const out: Brought = { episodeNo: null, titles: {}, took: {} };
  const wants = (key: string, have: string, x: Record<string, unknown>, max: number): string | null => {
    const [was, next] = [plain(x.was, max), plain(x.now, max)];
    if (!next || next === have || have !== was || ref.took[key] === next) return null;
    out.took[key] = next;
    return next;
  };
  if (isObj(raw.episode_no)) out.episodeNo = wants(EPISODE, plain(now.episodeNo, META_MAX), raw.episode_no, META_MAX);
  for (const c of Array.isArray(raw.chapters) ? raw.chapters.slice(0, STUDIO_CHAPTERS) : []) {
    if (!isObj(c)) continue;
    for (const m of ref.marks) {
      const have = m.ms === c.ms ? now.titles.get(m.id) : undefined;
      const next = have === undefined ? null : wants(keyOf(m.id), plain(have, CHAPTER_TITLE_MAX), c, CHAPTER_TITLE_MAX);
      if (next) {
        out.titles[m.id] = next;
        break;
      }
    }
  }
  return Object.keys(out.took).length ? out : null;
}
