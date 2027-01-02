// 最後更新：2027-01-02 20:20（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：新視窗：匯入別的軟體的剪接
import { create } from "zustand";
import type { CutRange } from "../analysis/cuts";
import type { CaptionFormat } from "../analysis/captions";
import type { ConvertOptions } from "../analysis/convertPlan";
import type { ExportDraft } from "../analysis/exportPresets";
import type { MergeChannelChoice, MergeJoin } from "../analysis/mergePlan";

/**
 * 對話框開合狀態。不持久化、不進 undo、不進專案檔 —— 關掉 App 就沒了。
 *
 * 以前是 App.tsx 裡 22 個 useState boolean 加上 Toolbar 的 41 個 props：
 * 每個對話框都要在三個地方登記（state、開啟 callback、JSX）。
 * 這裡改成「id + props 的堆疊」，開對話框的人（指令、按鈕、別的對話框）只要 `open("render")`，
 * 掛載交給 DialogHost。
 */

/** 開設定時要把焦點 / 高亮放在哪一段。`"key"` 在 v0.110 拿掉金鑰之後就沒有對應的欄位了。 */
export type SettingsFocus = "ffmpeg" | null;

export type DialogId =
  | "settings"
  | "about"
  | "shortcuts"
  | "palette"
  | "render"
  | "captions"
  | "effect"
  | "introOutro"
  | "convert"
  | "merge"
  | "versions"
  | "report"
  | "fixBug"
  | "importTimeline"
  | "aiPick"
  | "glossary"
  | "glossaryCheck"
  | "speechModels";

// 先設好的選項（AI 助手幫忙設的）：每一樣都還可以改，最後一下還是人按。沒給的照視窗自己的預設。
export type ConvertDraft = Partial<ConvertOptions>;
export interface MergeDraft {
  /** 媒體清單裡的哪幾個，照先後。 */
  media?: string[];
  join?: MergeJoin;
  joinMs?: number;
  level?: boolean;
  channels?: MergeChannelChoice;
}
export interface MusicDraft {
  /** 用媒體清單裡的哪一個。 */
  media?: string;
  where?: "intro" | "outro";
  gainDb?: number;
  duck?: boolean;
}

/** 有參數的對話框；沒列在這裡的就是沒有參數。 */
export interface DialogPropMap {
  settings: { focus?: SettingsFocus };
  convert: { paths?: string[]; draft?: ConvertDraft };
  merge: { draft?: MergeDraft };
  introOutro: { draft?: MusicDraft };
  captions: { format?: CaptionFormat };
  /** range：只輸出剪完之後的這一段。draft：打開時先設好的選項。 */
  render: { range?: CutRange | null; draft?: ExportDraft };
  /** ranges：做在主要錄音的哪幾段。 */
  effect: { specId: string; initial?: Record<string, number | string | boolean>; ranges?: CutRange[] };
  palette: { query?: string };
  report: Record<string, never>;
  /** 匯入別的軟體的剪接。file：已經選好的時間軸檔；files：跟它一起拖進來的錄音。 */
  importTimeline: { file?: string; files?: string[] };
  /** 分析章節之前確認 AI。free：不看顏色，AI 自己從頭分。task = "proof"：改成確認用哪個 AI 校對逐字稿；"shownotes"：寫上架文案。 */
  aiPick: { free?: boolean; task?: "proof" | "shownotes" };
}

export type DialogProps<K extends DialogId> = K extends keyof DialogPropMap ? DialogPropMap[K] : Record<string, never>;

export interface DialogEntry {
  id: DialogId;
  props: Record<string, unknown>;
  /** 每次 open 都遞增：重開 = 重新掛載（狀態歸零），和以前 `{open && <X/>}` 的行為一樣。 */
  key: number;
}

interface DialogsStore {
  stack: DialogEntry[];
  open: <K extends DialogId>(id: K, props?: DialogProps<K>) => void;
  close: (id: DialogId) => void;
  closeTop: () => void;
  closeAll: () => void;
  isOpen: (id: DialogId) => boolean;
}

let seq = 1;

export const useDialogs = create<DialogsStore>((set, get) => ({
  stack: [],
  open: (id, props) => {
    set((s) => {
      const rest = s.stack.filter((e) => e.id !== id);
      const prev = s.stack.find((e) => e.id === id);
      // 已經開著：同樣的 props → 移到最上層、保留 key（不重掛，使用者填一半的東西不會消失）；
      // props 不同（另一段選取、另一句要重錄）→ 換 key 重掛，不然對話框抱著開啟當下定下來的舊範圍
      const nextProps = (props ?? {}) as Record<string, unknown>;
      const same = prev != null && JSON.stringify(prev.props) === JSON.stringify(nextProps);
      const entry: DialogEntry = { id, props: nextProps, key: prev && same ? prev.key : seq++ };
      return { stack: [...rest, entry] };
    });
  },
  close: (id) => set((s) => (s.stack.some((e) => e.id === id) ? { stack: s.stack.filter((e) => e.id !== id) } : s)),
  closeTop: () => set((s) => ({ stack: s.stack.slice(0, -1) })),
  closeAll: () => set({ stack: [] }),
  isOpen: (id) => get().stack.some((e) => e.id === id),
}));

/** 給指令 / 非 React 程式碼用的捷徑。 */
export function openDialog<K extends DialogId>(id: K, props?: DialogProps<K>): void {
  useDialogs.getState().open(id, props);
}

export function closeDialog(id: DialogId): void {
  useDialogs.getState().close(id);
}
