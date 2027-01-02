// 最後更新：2027-01-02 21:26（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：Windows 的上架台說明為什麼跟 Mac 不一樣
import { api, type StudioLink } from "../api";

let linked = false;
/** 按「上架」是不是去工作台。按下去的當下就要知道（瀏覽器只准在那一刻開新分頁），所以先記著。 */
export const isLinked = (): boolean => linked;
export const noteLink = (s: StudioLink): void => void (linked = (!!s.host && s.phase !== "revoked") || s.here === "auto");
/** 這台電腦自己的工作台不用念出埠號。回 null 就照原樣顯示網址。 */
export const onThisMac = (host: string | null): boolean => /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host ?? "");
/** 上架工作台的安裝程式只有 Mac 版，Windows 一律用剪輯台內建的上架台。 */
export const onWindows = (): boolean => /Windows/.test(navigator.userAgent);
/** 打開剪輯台、切回這一頁時問一次。舊的主程式沒有這個功能，就當沒連接。 */
export const lookAtLink = (): Promise<void> => api.studioLinkStatus().then(noteLink, () => {});

/** 連接碼會連到哪個網站；不是連接碼回 null。真正的檢查在主程式（studio_link.rs）。 */
export function linkHost(code: string): string | null {
  let u: URL;
  try {
    u = new URL(code.trim());
  } catch {
    return null;
  }
  const own = u.protocol === "http:" && (u.hostname === "127.0.0.1" || u.hostname === "localhost");
  if (!(u.protocol === "https:" || own) || u.username || u.password) return null;
  return /^#[\w-]{8,40}$/.test(u.hash) ? u.host : null;
}

const PROBLEM: Record<NonNullable<StudioLink["problem"]>, string> = {
  login: "上面選的 AI 還沒登入，登入後會自動開始",
  engine: "這裡只能用 Claude 或 ChatGPT 的訂閱，請在上面換一個",
  busy: "剪輯台正在忙，忙完再接工作",
  cap: "今天接的工作到上限了，明天繼續",
  old: "Claude Code 太舊，更新後會自動開始",
};

const WORKING: Record<string, string> = {
  generate: "正在寫文案",
  regenerate: "正在重寫文案",
  cover_plan: "正在排封面",
  cover_check: "正在檢查封面",
  mention_links: "正在找連結",
  split_title: "正在切標題",
  keywords: "正在想關鍵字",
  chat: "正在回覆網頁上的對話",
};

/** 狀態底下那一行（繁中原文，顯示時再翻）。沒事就不顯示。 */
export function linkNote(s: StudioLink): string | null {
  if (s.phase === "off" || s.phase === "revoked") return null;
  const now = s.working.map((w) => WORKING[w]).find(Boolean);
  return now ?? (s.problem ? PROBLEM[s.problem] : null);
}
