// 最後更新：2027-01-02 14:26（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：新檔：把收好的通行碼雜湊檔轉成轉送口要的 PASS
//
//   node pass.mjs 雜湊檔.json | npx wrangler secret put PASS
//
// 雜湊檔是 PBKDF2-HMAC-SHA256 的結果（iterations、salt_hex、hash_hex）。這裡再雜湊一次才交出去，
// 轉送口上存的值就不能直接拿來登入。

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

export function passOf({ iterations, salt_hex, hash_hex }) {
  if (!Number.isInteger(iterations) || !/^[0-9a-f]{32}$/.test(salt_hex) || !/^[0-9a-f]{64}$/.test(hash_hex)) throw new Error("雜湊檔的格式不對");
  return `${iterations}$${salt_hex}$${createHash("sha256").update(Buffer.from(hash_hex, "hex")).digest("hex")}`;
}

if (process.argv[1] === import.meta.filename) process.stdout.write(passOf(JSON.parse(readFileSync(process.argv[2], "utf8"))));
