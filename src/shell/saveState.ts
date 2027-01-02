// 最後更新：2027-01-02 14:49（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：新檔：標題列的存檔狀態，真的寫完才是「已儲存」
// 標題列寫的存檔狀態。純函式。
import { isDraftPath } from "../web/session";

/** saving 正在存；unsaved 沒存到；draft 只在暫存檔；saved 真的寫進專案檔了。 */
export type SaveState = "saving" | "unsaved" | "draft" | "saved";

/** null = 不用寫：練習場不存檔，或還沒有存檔的地方也沒有東西要存。 */
export function saveState(s: { path: string | null; dirty: boolean; saveFailed: boolean; writing: boolean }, practice: boolean): SaveState | null {
  if (practice) return null;
  // 存失敗之後每兩秒會自己再試一次：成功之前都算沒存到，字才不會跳來跳去
  if (s.saveFailed) return "unsaved";
  // 改完 2 秒內會自己存（installAutosave），這時候不用提醒
  if (s.writing || (s.dirty && s.path)) return "saving";
  if (s.dirty) return "unsaved";
  if (!s.path) return null;
  return isDraftPath(s.path) ? "draft" : "saved";
}
