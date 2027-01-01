// 最後更新：2027-01-02 07:00（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：記得這一集上次帶去上架工作台的編號
import { create } from "zustand";
import { CHAPTER_TITLE_MAX, EMPTY_META, GENERIC_PACK, parsePack, sanitizeChapterTitles, sanitizeMeta, sanitizeOutput, sanitizeShownotes, type Meta, type Output, type Pack, type Shownotes } from "../analysis/shownotes";
import { sanitizeStudio, type StudioRef } from "../analysis/studioBack";
import { useProject } from "./project";

export interface PublishState {
  meta: Meta;
  result: Shownotes | null;
  /** 挑了第幾個標題。 */
  picked: number;
  /** 最近一次輸出整集的成品檔（剪輯台輸出完記下來的）。 */
  output: Output | null;
  /** 在上架台改過的章節標題（章節編號 → 標題）。只改上架用的名字，不動剪輯台的章節。 */
  chapterTitles: Record<string, string>;
  /** 帶去過網頁版的上架工作台：那邊改的名字靠這個帶回來。 */
  studio?: StudioRef;
}

const NO_TITLES: Record<string, string> = {};
const EMPTY: PublishState = { meta: EMPTY_META, result: null, picked: 0, output: null, chapterTitles: NO_TITLES };

/** 規則包放在瀏覽器裡：它是這台電腦上這個人的設定，不跟著專案檔走，也不進設定檔（幾萬字，每存一次設定都要帶著）。 */
const PACK_KEY = "publish.pack";
/** 這份規則包怎麼來的：team = 共用的自動帶入；mine = 自己匯入的（不會被共用的蓋掉）。拿掉之後是空的，下次打開共用的會再帶回來。 */
const SRC_KEY = "publish.pack.src";

function source(): string {
  try {
    return globalThis.localStorage?.getItem(SRC_KEY) ?? "";
  } catch {
    return "";
  }
}

function keep(text: string | null, src: string): void {
  try {
    if (text == null) globalThis.localStorage?.removeItem(PACK_KEY);
    else globalThis.localStorage?.setItem(PACK_KEY, text);
    globalThis.localStorage?.setItem(SRC_KEY, src);
  } catch {
    // 存不進去（空間滿了、無痕視窗）：這次照用，重開再來一次
  }
}

function storedPack(): Pack | null {
  try {
    const text = globalThis.localStorage?.getItem(PACK_KEY);
    const r = text ? parsePack(text) : null;
    return r && "pack" in r ? r.pack : null;
  } catch {
    return null;
  }
}

interface PublishStore {
  byMedia: Record<string, PublishState>;
  running: Record<string, boolean>;
  pack: Pack | null;
  setMeta: (mediaId: string, patch: Partial<Meta>) => void;
  setResult: (mediaId: string, result: Shownotes | null) => void;
  /** 使用者直接改文案、換標題。 */
  edit: (mediaId: string, patch: Partial<Pick<Shownotes, "description" | "post">> & { picked?: number }) => void;
  setOutput: (mediaId: string, output: Output | null) => void;
  /** 空字串 = 改回剪輯台原本的名字。 */
  setChapterTitle: (mediaId: string, id: string, title: string) => void;
  setStudio: (mediaId: string, studio: StudioRef) => void;
  /** 載入專案用：不標記 dirty。 */
  load: (mediaId: string, raw: unknown) => void;
  /** 匯入規則包；不是規則包回給人看的原因。 */
  importPack: (text: string) => string | null;
  clearPack: () => void;
  /** 要不要自動帶入共用的規則包：手上那份是自己匯入的就不要。 */
  wantsTeamPack: () => boolean;
  /** 帶入共用的規則包（每次打開都換成檔案裡最新的那一份）。不是規則包就不動。 */
  adoptTeamPack: (text: string) => void;
}

export const usePublish = create<PublishStore>((set) => {
  const touch = (mediaId: string, f: (s: PublishState) => PublishState) => {
    set((s) => ({ byMedia: { ...s.byMedia, [mediaId]: f(s.byMedia[mediaId] ?? EMPTY) } }));
    useProject.getState().markDirty();
  };
  return {
    byMedia: {},
    running: {},
    pack: storedPack(),
    setMeta: (mediaId, patch) => touch(mediaId, (s) => ({ ...s, meta: { ...s.meta, ...patch } })),
    setResult: (mediaId, result) => touch(mediaId, (s) => ({ ...s, result, picked: 0 })),
    setOutput: (mediaId, output) => touch(mediaId, (s) => ({ ...s, output })),
    setChapterTitle: (mediaId, id, title) =>
      touch(mediaId, (s) => {
        const chapterTitles = { ...s.chapterTitles };
        if (title.trim()) chapterTitles[id] = title.slice(0, CHAPTER_TITLE_MAX);
        else delete chapterTitles[id];
        return { ...s, chapterTitles };
      }),
    setStudio: (mediaId, studio) => touch(mediaId, (s) => ({ ...s, studio })),
    edit: (mediaId, { picked, ...text }) => touch(mediaId, (s) => ({ ...s, picked: picked ?? s.picked, result: s.result ? { ...s.result, ...text } : s.result })),
    load: (mediaId, raw) =>
      set((s) => {
        const r = (raw && typeof raw === "object" ? raw : null) as Record<string, unknown> | null;
        const next = { ...s.byMedia };
        if (!r) delete next[mediaId];
        else {
          const result = sanitizeShownotes(r.result);
          const picked = typeof r.picked === "number" && result && r.picked >= 0 && r.picked < result.titles.length ? Math.trunc(r.picked) : 0;
          const studio = sanitizeStudio(r.studio);
          next[mediaId] = { meta: sanitizeMeta(r.meta), result, picked, output: sanitizeOutput(r.output), chapterTitles: sanitizeChapterTitles(r.chapterTitles), ...(studio ? { studio } : {}) };
        }
        return { byMedia: next };
      }),
    importPack: (text) => {
      const r = parsePack(text);
      if ("error" in r) return r.error;
      keep(text, "mine");
      set({ pack: r.pack });
      return null;
    },
    clearPack: () => {
      keep(null, "");
      set({ pack: null });
    },
    wantsTeamPack: () => {
      // 沒有記來源的是這個功能之前匯入的，也算自己的
      return source() === "team" || !storedPack();
    },
    adoptTeamPack: (text) => {
      const r = parsePack(text);
      if ("error" in r) return;
      keep(text, "team");
      set({ pack: r.pack });
    },
  };
});

/** 現在的規則包（原文和來源）；復原時放得回去。 */
export function packNow(): { text: string | null; src: string } {
  try {
    return { text: globalThis.localStorage?.getItem(PACK_KEY) ?? null, src: source() };
  } catch {
    return { text: null, src: "" };
  }
}
export function putPack(p: { text: string | null; src: string }): void {
  keep(p.text, p.src);
  usePublish.setState({ pack: storedPack() });
}

export const publishOf = (mediaId: string): PublishState => usePublish.getState().byMedia[mediaId] ?? EMPTY;
/** 存檔用：什麼都沒填、也沒寫過的不存。 */
export function storedPublish(mediaId: string): PublishState | null {
  const s = usePublish.getState().byMedia[mediaId];
  return s && (s.result || s.output || s.studio || Object.keys(s.chapterTitles).length || Object.values(s.meta).some((v) => v.trim())) ? s : null;
}
export const packOrGeneric = (): Pack => usePublish.getState().pack ?? GENERIC_PACK;
