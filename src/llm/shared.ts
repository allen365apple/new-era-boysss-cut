// 最後更新：2027-01-02 17:14（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：共用的 Gemini 改成 Helium（預設）和 Hydrogen 兩個
// 共用的 Gemini 付費 API。金鑰在轉送口，這裡和後端都沒有；後端那一半是 src-tauri/src/shared_ai.rs，
// 名稱和說明兩邊要一樣（Rust 的測試會核對）。

export const SHARED_ID = "shared-gemini";
export const SHARED_MODEL = "gemini-helium";
export const SHARED_NAME = "柏文的 Gemini 付費 API";
export const SHARED_HINT = "這是柏文自己的 Gemini 付費 API，每個月會有一定額度。能不用就不用，能用自己的訂閱就盡量用自己的訂閱。";
export const SHARED_PRIVACY = "逐字稿和你打的字會經過柏文的轉送口送到 Google。轉送口只記用量，不記內容。";
export const SHARED_ASK = "請輸入我們都認識的那個，說台灣是鬼島的馬來西亞人的名字";

/** 大家打的要一樣才對得起來：同一個字的不同寫法收成一種、去掉所有空白。 */
export const tidyWord = (s: string): string => s.normalize("NFC").replace(/\s+/gu, "");
