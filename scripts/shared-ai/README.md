<!--
最後更新：2027-01-02 21:20（台北時間）
誰幫忙的：Claude Code（Claude Opus 5.6）
修改摘要：封面也部署了；從這裡直接部署會把封面關掉，寫清楚
-->

# 共用 Gemini 的轉送口

夥伴沒有自己的 AI 訂閱時，用專案負責人的 Gemini 付費 API。金鑰只放在轉送口，不在剪輯台、安裝包、repo 或夥伴的電腦裡。

**2027-01-02 已部署文字和封面。** 封面的通道編號不在 `wrangler.jsonc` 裡，直接從這裡部署會把封面關掉，要先補上（見下面「部署」）。沒有設定網址時，剪輯台的選單不會出現這一項。

## 跑在哪裡、多少錢

Cloudflare Worker＋一個 SQLite Durable Object（記帳、擋試錯）。

- 免費方案就夠：每天 10 萬次請求；一次請求的 CPU 上限 10 毫秒，最長的逐字稿（405 KB）實測中位數不到 1 毫秒，等 Gemini 回答的時間不算。固定費用 0 元。
- 真的超過免費上限會直接失敗，不會自動收費。要升級才是每月 5 美元起。
- Gemini 照用量計費，每個月最多 `MONTH_TWD`（300 元），每人最多 `PERSON_TWD`（150 元），台北時間每月 1 日重算。匯率用 `USD_TWD` 固定換算。
- 只有 Gemini Helium（預設）和 Gemini Hydrogen，兩個同價。價目寫在 `relay.js` 的 `MODELS`，2027-01-02 查過。Google 改價要跟著改，不然帳會不準。
- Google 那邊也要設每月花費上限，當第二道保險。

## 怎麼保證不超過

先照最貴的情況扣，再送給 Gemini；回答完照實際用量退回。中途斷掉、讀不到用量就不退。帳本只有一份、一次處理一件，所以同時按也衝不過去。

## 封面（一鍵做好）

封面由專案負責人的主機做，這裡只驗權杖、管錢。沒設 `COVER`（通到主機的私有通道）和 `COVER_SECRET`，三條路都是 404，畫面也不會出現這個選項。

- 每張先扣 US$0.5，跟文字工作算同一份每月額度；做完照問 AI 實際花的退。主機沒收下就全退。
- 主機沒有 Gemini 金鑰。要問 AI 時打這裡的 `/cover/ai`，帶共享秘密和那張封面在帳本裡的編號，由這裡加金鑰、記花費；一張合計最多 US$0.5。圖要先縮到 400 KB 上下：免費方案一次只有 10 毫秒 CPU，700 KB 的請求本機量到中位 6 毫秒，1.9 MB 就要 17 毫秒，所以整個請求超過 1 MB 不收。
- 夥伴問到做完就馬上結。中途關掉沒再問的，開始後兩小時自動照實際花的結。
- 不佔「同時 2 件」；一小時、一天幾張由主機管。
- 只關封面：拿掉 `COVER` 或 `COVER_SECRET`。

## 檔案

| 檔案 | 做什麼 |
|---|---|
| `relay.js` | 檢查請求、重新組過再送給 Gemini |
| `ledger.js` | 帳本：額度、每分鐘次數、試錯上限、每一台的用量 |
| `worker.js` | Cloudflare 的入口 |
| `pass.mjs` | 把通行碼的雜湊檔轉成 `PASS` |
| `local.mjs` | 本機的假轉送口：規則是真的，Gemini 是假的 |
| `relay.test.ts` | 測試，跟著 `npx vitest run` 一起跑 |

本機試：`node scripts/shared-ai/local.mjs 5660 測試用`，再到剪輯台的資料夾放 `team/source.json`：`{"ai":"http://127.0.0.1:5660"}`（`http` 只有開發版收）。

## 部署（要負責人親口同意）

機密用 `npx wrangler secret put`，不要寫進任何檔案：

1. `GEMINI_API_KEY`：Google 的付費金鑰。
2. `PASS`：`node pass.mjs 雜湊檔.json | npx wrangler secret put PASS`。
3. `ADMIN`：管理用鑰匙的 SHA-256。不設就沒有管理的網址。
4. `npx wrangler deploy`，再把網址放進 GitHub Secret `AICUT_SHARED_AI`，發版時編進去。
5. 要有封面：設 `COVER_SECRET`（跟主機同一組），部署前在 `wrangler.jsonc` 補上 `vpc_services`（寫法在那個檔的開頭）。

2027-01-02 用真的 Gemini 核對過，兩個型號都一樣：`thinkingLevel`、`parametersJsonSchema`、`responseJsonSchema` 都收；叫過工具的那一輪，`thoughtSignature` 沒帶回去會被拒收；`maxOutputTokens` 把思考算在裡面；帳本跟每次回傳的用量對得上。Google 改版之後要再核對一次。

## 平常管理

- 看每一台用了多少：`curl -H "Authorization: Bearer 管理鑰匙" 網址/people`
- 停用一台：同一個網址 `POST {"id":3,"off":true}`；`false` 是恢復。
- 換通行碼：重設 `PASS`，所有人都要重新登入。
- 全部停掉：設 `OFF=1`，或刪掉 `GEMINI_API_KEY`。

轉送口不記錄問了什麼、答了什麼，只記時間、模型、用量和電腦名稱。
