// 最後更新：2027-01-02 15:21（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：可以接本機的封面主機一起測，主機問 AI 也回假的
//
// 測試用：在自己電腦上開一個轉送口。規則、上限、錯誤都是真的那一份（relay.js、ledger.js），
// 只有 Gemini 是假的，不上網、不花錢、不用金鑰。帳記在記憶體裡，關掉就沒了。
//
//   node scripts/shared-ai/local.mjs [埠=5660] [通行碼=測試用]
//
// 環境變數：MONTH_TWD、PERSON_TWD（額度小一點就看得到用完）、OFF=1（停用）、
// FAKE=slow（慢慢寫）｜cut（寫到一半斷掉）｜429｜403｜500（Google 拒絕）、ANSWER=檔案（照檔案內容回答）。
//
// 封面：COVER_PORT=8766 COVER_SECRET=至少32個字，就把 /cover 轉給自己電腦上那個埠的主機程式；不設就沒有封面。
//
// 問話裡寫「用工具 名稱 {"參數":1}」，假的 Gemini 就會叫那支工具，收到結果後再回答。

import { pbkdf2Sync, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { Readable } from "node:stream";
import { DatabaseSync } from "node:sqlite";
import { Ledger } from "./ledger.js";
import { passOf } from "./pass.mjs";
import { handle } from "./relay.js";

const [port = "5660", word = "測試用"] = process.argv.slice(2);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- 假的 Gemini ----

/** 照 JSON Schema 填一份最小的。 */
function fill(s, key = "") {
  if (s.enum) return s.enum[0];
  if (s.anyOf) return fill(s.anyOf[0], key);
  const type = Array.isArray(s.type) ? s.type[0] : s.type;
  if (type === "object") return Object.fromEntries(Object.entries(s.properties ?? {}).map(([k, v]) => [k, fill(v, k)]));
  if (type === "array") return Array.from({ length: s.minItems ?? 1 }, () => fill(s.items ?? { type: "string" }, key));
  if (type === "integer" || type === "number") return s.minimum ?? 1;
  return type === "boolean" ? false : type === "null" ? null : `假的${key}`;
}

function answer(body) {
  const last = body.contents.at(-1).parts;
  const back = last.find((p) => p.functionResponse);
  if (back) return [{ text: `工具說：${back.functionResponse.response.result.slice(0, 80)}` }];
  const said = last.map((p) => p.text ?? "").join("");
  const use = body.tools && /用工具 (\w+) (\{.*?\})/.exec(said);
  if (use) return [{ functionCall: { name: use[1], args: JSON.parse(use[2]), id: "fake-1" }, thoughtSignature: "假的記號" }];
  if (process.env.ANSWER) return [{ text: readFileSync(process.env.ANSWER, "utf8") }];
  const schema = body.generationConfig.responseJsonSchema;
  return [{ text: schema ? JSON.stringify(fill(schema)) : "這是假的 Gemini 回答，用來確認畫面接得起來。" }];
}

async function* speak(body, mode) {
  const parts = answer(body);
  const sent = JSON.stringify(body).length;
  const chunks = parts.flatMap((p) => (p.text ? p.text.match(/[\s\S]{1,12}/g).map((text) => ({ text })) : [p]));
  for (const [i, p] of chunks.entries()) {
    if (mode === "slow") await wait(400);
    if (mode === "cut" && i * 2 >= chunks.length) throw new Error("斷線");
    yield `data: ${JSON.stringify({ candidates: [{ content: { role: "model", parts: [p] } }] })}\r\n\r\n`;
  }
  yield `data: ${JSON.stringify({ candidates: [{ finishReason: "STOP" }], usageMetadata: use(sent) })}\r\n\r\n`;
}
const use = (bytes) => ({ promptTokenCount: Math.ceil(bytes / 3), candidatesTokenCount: 300, thoughtsTokenCount: 900, totalTokenCount: Math.ceil(bytes / 3) + 1200 });
/** 做封面那條不是逐字回。圖在假的用量裡算 1,100 個 token。 */
const whole = (body) => Response.json({ candidates: [{ content: { role: "model", parts: answer(body) }, finishReason: "STOP" }], usageMetadata: use(JSON.stringify(body, (k, v) => (k === "data" ? "x".repeat(3300) : v)).length) });

const real = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  const mode = process.env.FAKE ?? "";
  if (/^\d+$/.test(mode)) return new Response("{}", { status: Number(mode) });
  if (url.endsWith(":generateContent")) return whole(JSON.parse(init.body));
  return new Response(Readable.toWeb(Readable.from(speak(JSON.parse(init.body), mode)).map((s) => new TextEncoder().encode(s))));
};

// ---- 轉送口 ----

const db = new DatabaseSync(":memory:");
const book = new Ledger((sql, ...args) => db.prepare(sql).all(...args));
const salt = randomBytes(16);
const plain = (v) => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
const env = {
  ...process.env,
  LOCAL: "1",
  COVER: process.env.COVER_PORT && { fetch: (url, init) => real(url.replace(":8766", `:${Number(process.env.COVER_PORT)}`), init) },
  GEMINI_API_KEY: "not-a-key",
  PASS: passOf({ iterations: 100_000, salt_hex: salt.toString("hex"), hash_hex: pbkdf2Sync(word.normalize("NFC").replace(/\s+/gu, ""), salt, 100_000, 32, "sha256").toString("hex") }),
  LEDGER: { idFromName: (n) => n, get: () => new Proxy({}, { get: (_, k) => async (...a) => plain(book[k](...a)) }) },
};

createServer(async (req, res) => {
  const body = ["GET", "HEAD"].includes(req.method) ? undefined : Readable.toWeb(req);
  const r = await handle(new Request(`http://127.0.0.1:${port}${req.url}`, { method: req.method, headers: req.headers, body, duplex: "half" }), env, { waitUntil: (p) => void p.catch(() => {}) });
  console.log(req.method, req.url, r.status);
  res.writeHead(r.status, Object.fromEntries(r.headers));
  if (!r.body) return res.end();
  const out = Readable.fromWeb(r.body);
  out.on("error", () => res.destroy());
  res.on("close", () => out.destroy());
  out.pipe(res);
}).listen(Number(port), "127.0.0.1", () => console.log(`假的轉送口：http://127.0.0.1:${port}（通行碼：${word}）`));
