// 最後更新：2027-01-02 17:14（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：共用的 Gemini 改成 Helium（預設）和 Hydrogen 兩個
import { pbkdf2Sync } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// @ts-expect-error 純 JS 的 Worker
import { Ledger } from "./ledger.js";
// @ts-expect-error 純 JS
import { passOf } from "./pass.mjs";
// @ts-expect-error 純 JS 的 Worker
import { costOf, handle, rebuild, used } from "./relay.js";

const KEY = "made-up-google-key";
const SALT = "00112233445566778899aabbccddeeff";
const ROUNDS = 1000 * 100;
const NOW = Date.parse("2026-06-15T04:00:00Z");
const MIN = 60_000;

const derive = (word: string) => pbkdf2Sync(word, Buffer.from(SALT, "hex"), ROUNDS, 32, "sha256");
const proofs = new Map<string, Buffer>();
const proof = (word: string) => proofs.get(word) ?? (proofs.set(word, derive(word)), proofs.get(word)!);
const stored = (word: string) => passOf({ iterations: ROUNDS, salt_hex: SALT, hash_hex: proof(word).toString("hex") });

/** 一本真的 SQLite 帳。跟正式的一樣一次只做一件，但每次來回都隔一下，讓請求真的交錯。 */
function world(more: Record<string, unknown> = {}) {
  const db = new DatabaseSync(":memory:");
  const book = new Ledger((sql: string, ...args: never[]) => db.prepare(sql).all(...args));
  const stub = new Proxy({}, { get: (_, k: string) => async (...a: unknown[]) => (await new Promise((r) => setTimeout(r, Math.random() * 3)), structuredClone(book[k](...a))) });
  const env = { GEMINI_API_KEY: KEY, PASS: stored("假的通行碼"), MONTH_TWD: "300", PERSON_TWD: "150", USD_TWD: "33", LEDGER: { idFromName: (n: string) => n, get: () => stub }, ...more };
  const waits: Promise<unknown>[] = [];
  const ctx = { waitUntil: (p: Promise<unknown>) => waits.push(p) };
  const call = (job: string, body?: unknown, o: { token?: string; ip?: string; now?: number } = {}) => {
    const [method, path] = job.split(" ");
    const headers: Record<string, string> = { "cf-connecting-ip": o.ip ?? "1.1.1.1", ...(o.token ? { authorization: `Bearer ${o.token}` } : {}) };
    return handle(new Request(`https://ai.test${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), env, ctx, o.now ?? NOW) as Promise<Response>;
  };
  const login = async (word = "假的通行碼", o: { device?: number; ip?: string; now?: number; name?: string } = {}) => {
    const r = await call("POST /login", { proof: proof(word).toString("base64"), device: String(o.device ?? 1).padStart(32, "0"), name: o.name ?? "測試電腦" }, o);
    return { status: r.status, ...((await r.json()) as { token: string; error?: { code: string; minutes?: number } }) };
  };
  const settled = async () => {
    while (waits.length) await waits.shift();
  };
  const spent = () => Number(db.prepare("SELECT COALESCE(SUM(cost), 0) AS n FROM jobs").get()!.n);
  return { db, env, call, login, settled, spent };
}
const code = async (r: Response) => ((await r.json()) as { error: { code: string } }).error.code;

const sse = (...v: unknown[]) => v.map((x) => `data: ${JSON.stringify(x)}\r\n\r\n`).join("");
const reply = (u: unknown, words = "好的") => sse({ candidates: [{ content: { role: "model", parts: [{ text: words }] } }] }, { candidates: [{ finishReason: "STOP" }], usageMetadata: u });
const USE = { promptTokenCount: 1000, candidatesTokenCount: 200, thoughtsTokenCount: 300, totalTokenCount: 1500 };

/** 假的 Gemini，記下收到什麼。 */
function gemini(say: (n: number) => Response | Promise<Response> = () => new Response(reply(USE))) {
  const seen: { url: string; headers: Record<string, string>; body: Record<string, never> }[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    seen.push({ url, headers: init.headers as never, body: JSON.parse(init.body as string) });
    return say(seen.length);
  });
  return seen;
}
const ask = (more: Record<string, unknown> = {}) => ({ purpose: "quick", model: "gemini-helium", contents: [{ role: "user", parts: [{ text: "你好" }] }], ...more });

beforeEach(() => void gemini());
afterEach(() => vi.unstubAllGlobals());

describe("通行碼", () => {
  it("對了換一張權杖；存的是雜湊，拿存的值登入不了", async () => {
    const w = world();
    expect(await (await w.call("GET /login")).json()).toEqual({ salt: SALT, rounds: ROUNDS });
    const { token } = await w.login();
    expect(token).toMatch(/^sg_[0-9a-f]{64}$/);
    const all = JSON.stringify([w.db.prepare("SELECT * FROM people").all(), w.env.PASS]);
    for (const leak of [token, token.slice(3), "假的通行碼", proof("假的通行碼").toString("hex"), proof("假的通行碼").toString("base64")]) expect(all).not.toContain(leak);
    const hash = Buffer.from(w.env.PASS.split("$")[2], "hex").toString("base64");
    expect(await code(await w.call("POST /login", { proof: hash, device: "0".repeat(32) }))).toBe("wrong");
  });

  it("同一個地方錯 5 次就鎖；鎖著的時候猜對也不說；越錯鎖越久", async () => {
    const w = world();
    for (let i = 0; i < 4; i++) expect((await w.login("猜的")).error?.code).toBe("wrong");
    expect((await w.login("猜的")).error).toMatchObject({ code: "locked", minutes: 15 });
    expect((await w.login()).error?.code).toBe("locked");
    expect((await w.login("猜的", { now: NOW + 16 * MIN })).error).toMatchObject({ code: "locked", minutes: 30 });
    expect((await w.login("假的通行碼", { ip: "2.2.2.2" })).token).toBeTruthy();
    expect((await w.login("假的通行碼", { now: NOW + 50 * MIN })).token).toBeTruthy();
  });

  it("換 IP、換電腦一直猜也沒用：加起來錯 30 次就停掉新登入，登入過的照用", async () => {
    const w = world();
    const { token } = await w.login();
    const codes = [];
    for (let i = 0; i < 200; i++) codes.push((await w.login("猜的", { ip: `10.0.0.${i}`, device: 100 + i })).error?.code);
    expect(codes.filter((c) => c === "wrong")).toHaveLength(29);
    expect((await w.login("假的通行碼", { ip: "9.9.9.9", device: 7 })).error?.code).toBe("locked");
    expect((await w.call("GET /status", undefined, { token })).status).toBe(200);
    // 一毛都沒用：整數要對得起來，不能因為換算的零頭少 1 元
    const fresh = await (await w.call("GET /status", undefined, { token })).json();
    // 第一個是預設；名稱照 Google 官方寫的
    expect(fresh.models).toEqual([{ id: "gemini-helium", name: "Gemini Helium" }, { id: "gemini-4-hydrogen", name: "Gemini Hydrogen" }]);
    expect(fresh.left_twd).toBe(Math.min(fresh.limit_twd, fresh.person_twd));
    expect((await w.call("POST /chat", ask(), { token })).status).toBe(200);
  });

  it("換通行碼，舊的權杖馬上失效", async () => {
    const w = world();
    const { token } = await w.login();
    w.env.PASS = stored("換過的假通行碼");
    expect(await code(await w.call("GET /status", undefined, { token }))).toBe("login");
    expect(await code(await w.call("POST /chat", ask(), { token }))).toBe("login");
    expect((await w.login()).error?.code).toBe("wrong");
    expect((await w.login("換過的假通行碼")).token).toBeTruthy();
  });

  it("登出馬上失效；權杖 90 天後要再輸入一次", async () => {
    const w = world();
    const { token } = await w.login();
    expect(await code(await w.call("GET /status", undefined, { token, now: NOW + 90 * 24 * 60 * MIN }))).toBe("login");
    expect((await w.call("GET /status", undefined, { token, now: NOW + 89 * 24 * 60 * MIN })).status).toBe(200);
    await w.call("POST /logout", {}, { token });
    expect(await code(await w.call("POST /chat", ask(), { token }))).toBe("login");
  });

  it("可以單獨停用一台：權杖失效，再輸入也登不進去；別台不受影響", async () => {
    const admin = "a".repeat(40);
    const w = world({ ADMIN: Buffer.from(await crypto.subtle.digest("SHA-256", Buffer.from(admin))).toString("hex") });
    const [a, b] = [await w.login(undefined, { name: "甲" }), await w.login(undefined, { device: 2, name: "乙" })];
    await (await w.call("POST /chat", ask(), { token: a.token })).text();
    await w.settled();
    const list = (await (await w.call("GET /people", undefined, { token: admin })).json()) as { people: { id: number; name: string; twd: number; jobs: number }[] };
    expect(list.people.map((p) => [p.name, p.jobs])).toEqual([["甲", 1], ["乙", 0]]);
    await w.call("POST /people", { id: list.people[0].id, off: true }, { token: admin });
    expect(await code(await w.call("POST /chat", ask(), { token: a.token }))).toBe("off");
    expect((await w.login(undefined, { name: "甲" })).error?.code).toBe("off");
    expect((await w.call("GET /status", undefined, { token: b.token })).status).toBe(200);
    for (const token of [b.token, "b".repeat(40), undefined]) expect((await w.call("GET /people", undefined, { token })).status).toBe(404);
  });
});

describe("錢", () => {
  it("一百件同時來也衝不過每月上限；每一件都用到最貴", async () => {
    // 每一件都真的用滿：輸入 = 送出去的位元組數，輸出 = 上限
    const seen = gemini(async () => {
      await new Promise((r) => setTimeout(r, Math.random() * 5));
      const sent = Buffer.byteLength(JSON.stringify(seen.at(-1)!.body));
      return new Response(reply({ promptTokenCount: sent, candidatesTokenCount: 8192, totalTokenCount: sent + 8192 }));
    });
    const w = world({ MONTH_TWD: "30", PERSON_TWD: "30", PERSON_MINUTE: "1000", ALL_MINUTE: "1000" });
    const tokens = [];
    for (let i = 1; i <= 10; i++) tokens.push((await w.login(undefined, { device: i, ip: `10.0.0.${i}` })).token);
    const cap = Math.floor((30 / 33) * 1e6);
    const got: number[] = [];
    for (let round = 0; round < 10; round++) {
      const rs = await Promise.all(tokens.map((token) => w.call("POST /chat", ask(), { token })));
      expect(w.spent()).toBeLessThanOrEqual(cap);
      for (const r of rs) got.push(r.status), await r.text();
      await w.settled();
      expect(w.spent()).toBeLessThanOrEqual(cap);
    }
    expect(got.filter((s) => s === 200).length).toBeGreaterThan(5);
    expect(seen).toHaveLength(got.filter((s) => s === 200).length);
    expect(await code(await w.call("POST /chat", ask(), { token: tokens[0] }))).toBe("spent");
    const s = await (await w.call("GET /status", undefined, { token: tokens[0] })).json();
    expect(s).toMatchObject({ limit_twd: 30, spent: true, near: true, resets_at: Date.parse("2026-06-30T16:00:00Z") / 1000 });
  });

  it("先照最貴的扣，做完照實際的退；拿不到用量就不退", async () => {
    const w = world();
    const { token } = await w.login();
    await (await w.call("POST /chat", ask(), { token })).text();
    await w.settled();
    expect(w.spent()).toBe(costOf("gemini-helium", 1000, 500));
    gemini(() => new Response(sse({ candidates: [{ content: { parts: [{ text: "一半" }] } }] })));
    await (await w.call("POST /chat", ask(), { token })).text();
    await w.settled();
    expect(w.spent()).toBeGreaterThan(costOf("gemini-helium", 1000, 500) + 8192 * 7.5);
  });

  it("Google 拒絕的不算錢，原因不把原文帶出來；連不上、斷在中間算最貴的", async () => {
    const w = world();
    const { token } = await w.login();
    for (const [status, want] of [[402, "closed"], [403, "closed"], [429, "busy"], [500, "failed"]] as const) {
      gemini(() => new Response(`${KEY} 的原文`, { status }));
      const r = await w.call("POST /chat", ask(), { token, now: NOW + status * 1000 });
      const said = await r.text();
      expect(said).not.toContain(KEY);
      expect(JSON.parse(said).error.code).toBe(want);
    }
    expect(w.spent()).toBe(0);
    gemini(() => Promise.reject(new Error("down")));
    expect(await code(await w.call("POST /chat", ask(), { token }))).toBe("failed");
    const one = w.spent();
    expect(one).toBeGreaterThan(8192 * 7.5);
    gemini(() => new Response(new ReadableStream({ start: (c) => (c.enqueue(new TextEncoder().encode(reply(USE))), c.error(new Error("斷"))) })));
    await (await w.call("POST /chat", ask(), { token })).text().catch(() => {});
    await w.settled();
    expect(w.spent()).toBe(one * 2);
  });

  it("對方按了停止：繼續讀完，照實際用量算", async () => {
    gemini(() => new Response(new ReadableStream({
      async start(c) {
        for (let i = 0; i < 5; i++) {
          c.enqueue(new TextEncoder().encode(sse({ candidates: [{ content: { parts: [{ text: "字" }] } }] })));
          await new Promise((r) => setTimeout(r, 5));
        }
        c.enqueue(new TextEncoder().encode(reply(USE)));
        c.close();
      },
    })));
    const w = world();
    const { token } = await w.login();
    const r = await w.call("POST /chat", ask(), { token });
    const reader = r.body!.getReader();
    await reader.read();
    await reader.cancel();
    await w.settled();
    expect(w.spent()).toBe(costOf("gemini-helium", 1000, 500));
  });

  it("一個人用到個人上限，別人還能用；同一台重新登入不會重算", async () => {
    const w = world({ PERSON_TWD: "5", PERSON_MINUTE: "1000" });
    const [a, b] = [await w.login(), await w.login(undefined, { device: 2 })];
    w.db.prepare("INSERT INTO jobs (month, who, name, purpose, model, at, ended, cost, state) VALUES ('2026-06', 1, '', 'quick', 'm', ?, 1, 140000, 'ok')").run(NOW - 10 * MIN);
    expect(await code(await w.call("POST /chat", ask(), { token: a.token }))).toBe("mine");
    expect(await code(await w.call("POST /chat", ask(), { token: (await w.login()).token }))).toBe("mine");
    expect((await w.call("POST /chat", ask(), { token: b.token })).status).toBe(200);
    expect((await w.call("POST /chat", ask(), { token: (await w.login()).token, now: Date.parse("2026-06-30T16:00:01Z") })).status).toBe(200);
  });

  it("剩的不夠做這一件，跟用完是兩回事", async () => {
    const w = world({ MONTH_TWD: "5" });
    const { token } = await w.login();
    expect(await code(await w.call("POST /chat", ask({ purpose: "write" }), { token }))).toBe("short");
    expect((await w.call("POST /chat", ask(), { token })).status).toBe(200);
  });

  it("每分鐘、同時幾件都有上限", async () => {
    const hang: (() => void)[] = [];
    gemini(() => new Response(new ReadableStream({ start: (c) => void hang.push(() => (c.enqueue(new TextEncoder().encode(reply(USE))), c.close())) })));
    const w = world({ PERSON_MINUTE: "4" });
    const { token } = await w.login();
    const open = [await w.call("POST /chat", ask(), { token }), await w.call("POST /chat", ask(), { token })];
    expect(await code(await w.call("POST /chat", ask(), { token }))).toBe("busy");
    hang.forEach((f) => f());
    await Promise.all(open.map((r) => r.text()));
    await w.settled();
    gemini();
    for (let i = 0; i < 2; i++) await (await w.call("POST /chat", ask(), { token })).text();
    await w.settled();
    expect(await code(await w.call("POST /chat", ask(), { token }))).toBe("busy");
    expect((await w.call("POST /chat", ask(), { token, now: NOW + 2 * MIN })).status).toBe(200);
  });
});

describe("只收剪輯台的文字工作", () => {
  it("送出去的是重新組的：沒列到的欄位帶不出去，長度和想多久由這裡定", async () => {
    const seen = gemini();
    const w = world();
    const { token } = await w.login();
    await (await w.call("POST /chat", ask({
      system: "規則",
      schema: { type: "object" },
      generationConfig: { maxOutputTokens: 999999, candidateCount: 8 },
      cachedContent: "x",
      safetySettings: [],
      contents: [{ role: "user", parts: [{ text: "你好", videoMetadata: {} }], extra: 1 }],
    }), { token })).text();
    expect(seen[0].url).toBe("https://generativelanguage.googleapis.com/v1beta/models/gemini-helium:streamGenerateContent?alt=sse");
    expect(seen[0].headers).toEqual({ "content-type": "application/json", "x-goog-api-key": KEY });
    expect(seen[0].body).toEqual({
      contents: [{ role: "user", parts: [{ text: "你好" }] }],
      systemInstruction: { parts: [{ text: "規則" }] },
      generationConfig: { maxOutputTokens: 8192, candidateCount: 1, thinkingConfig: { thinkingLevel: "low" }, responseMimeType: "application/json", responseJsonSchema: { type: "object" } },
    });
  });

  it("工具只有對話能用，模型自己帶的記號會還給它", () => {
    const talk = ask({
      purpose: "chat",
      tools: [{ name: "blade_at", description: "切", parameters: { type: "object" }, googleSearch: {} }],
      contents: [
        { role: "user", parts: [{ text: "切" }] },
        { role: "model", parts: [{ functionCall: { name: "blade_at", args: { ms: 1 }, id: "c1" }, thoughtSignature: "記號" }] },
        { role: "user", parts: [{ functionResponse: { name: "blade_at", response: { result: "好了" }, id: "c1" } }] },
      ],
    });
    const b = rebuild(talk);
    expect(b.contents).toEqual(talk.contents);
    expect(b.tools).toEqual([{ functionDeclarations: [{ name: "blade_at", description: "切", parametersJsonSchema: { type: "object" } }] }]);
    expect(rebuild({ ...talk, purpose: "write" })).toBeNull();
  });

  it.each([
    ["別的模型", { model: "gemini-4-carbon" }],
    ["以前的模型", { model: "gemini-3.8-flash" }],
    ["別的用途", { purpose: "anything" }],
    ["原型鏈上的名字", { purpose: "constructor", model: "toString" }],
    ["圖片", { contents: [{ role: "user", parts: [{ inlineData: { mimeType: "image/png", data: "" } }] }] }],
    ["檔案網址", { contents: [{ role: "user", parts: [{ fileData: { fileUri: "https://x" } }] }] }],
    ["上網搜尋", { purpose: "chat", tools: [{ googleSearch: {} }] }],
    ["沒有內容", { contents: [] }],
  ])("不收%s", async (_, more) => {
    const seen = gemini();
    const w = world();
    const { token } = await w.login();
    expect(await code(await w.call("POST /chat", ask(more), { token }))).toBe("bad");
    expect(seen).toHaveLength(0);
    expect(w.spent()).toBe(0);
  });

  it("太長不收；沒有權杖、別的網址、http 都進不來；關掉就是關掉", async () => {
    const seen = gemini();
    const w = world();
    const { token } = await w.login();
    expect(await code(await w.call("POST /chat", ask({ system: "字".repeat(21_000) }), { token }))).toBe("big");
    expect(await code(await w.call("POST /chat", ask()))).toBe("login");
    expect(await code(await w.call("POST /chat", ask(), { token: `sg_${"0".repeat(64)}` }))).toBe("login");
    for (const job of ["GET /", "GET /chat", "POST /v1beta/models/gemini-helium:generateContent", "GET /people"]) expect((await w.call(job, job.startsWith("POST") ? {} : undefined, { token })).status).toBe(404);
    expect((await handle(new Request("http://ai.test/login"), w.env, {})).status).toBe(404);
    Object.assign(w.env, { OFF: "1" });
    expect(await code(await w.call("POST /chat", ask(), { token }))).toBe("closed");
    expect(seen).toHaveLength(0);
  });

  it("帳上只有數字，沒有內容", async () => {
    gemini(() => new Response(reply(USE, "回答裡的秘密")));
    const w = world();
    const { token } = await w.login();
    await (await w.call("POST /chat", ask({ system: "規則裡的秘密", contents: [{ role: "user", parts: [{ text: "逐字稿裡的秘密" }] }] }), { token })).text();
    await w.settled();
    const jobs = w.db.prepare("SELECT * FROM jobs").all();
    expect(JSON.stringify([jobs, w.db.prepare("SELECT * FROM people").all(), w.db.prepare("SELECT * FROM tries").all()])).not.toContain("秘密");
    expect(jobs).toMatchObject([{ month: "2026-06", name: "測試電腦", purpose: "quick", tin: 1000, tout: 500, state: "ok" }]);
  });
});

describe("封面", () => {
  const ID = "a".repeat(32);
  const SECRET = "made-up-shared-secret".padEnd(40, "x");
  /** 假的主機，記下收到什麼。 */
  function host(say: (url: URL, init: RequestInit) => Response | Promise<Response>) {
    const seen: { url: string; headers: Record<string, string>; body: string }[] = [];
    const COVER = {
      fetch: async (url: string, init: RequestInit) => {
        seen.push({ url, headers: init.headers as never, body: init.body ? Buffer.from(init.body as ArrayBuffer).toString() : "" });
        return say(new URL(url), init);
      },
    };
    return { seen, env: { COVER, COVER_SECRET: SECRET } };
  }
  const words = { ref: "b".repeat(32), no: "64", episode: "第六十四話", main: "主標", sub: "副標" };

  it("沒接主機：每一條都是 404，也不說有封面", async () => {
    for (const more of [{}, { COVER: { fetch: () => expect.fail("不該送出去") } }, { COVER_SECRET: SECRET }]) {
      const w = world(more);
      const { token } = await w.login();
      for (const job of ["POST /cover", "POST /cover/ai", `GET /cover?id=${ID}`, `GET /cover.png?id=${ID}`]) expect((await w.call(job, job.startsWith("POST") ? words : undefined, { token })).status).toBe(404);
      expect(await (await w.call("GET /login")).json()).not.toHaveProperty("cover");
      expect(await (await w.call("GET /status", undefined, { token })).json()).not.toHaveProperty("cover");
    }
  });

  const jobs = (w: ReturnType<typeof world>) => w.db.prepare("SELECT id, cost, used, state FROM jobs ORDER BY id").all();
  const ai = (w: ReturnType<typeof world>, body: unknown, o: { job?: string; secret?: string; now?: number } = {}) =>
    handle(new Request("https://ai.test/cover/ai", { method: "POST", headers: { "x-cover-secret": o.secret ?? SECRET, "x-cover-job": o.job ?? "1" }, body: JSON.stringify(body) }), w.env, {}, o.now ?? NOW) as Promise<Response>;
  const look = (more: Record<string, unknown> = {}) => ({ model: "gemini-helium", system: "規則", schema: { type: "object" }, contents: [{ role: "user", parts: [{ inlineData: { mimeType: "image/jpeg", data: "/9j/4AAQ" } }, { text: "看圖" }] }], ...more });
  const answer = (u: unknown = USE) => () => Response.json({ candidates: [{ content: { parts: [{ text: "{}" }] } }], usageMetadata: u, modelVersion: "x" });

  it("先扣 US$0.5 再轉給主機，做完照問 AI 花的退；帳的編號不給對方看", async () => {
    let state = "working";
    const h = host((_, init) => Response.json(init.method === "POST" ? { id: ID } : { state, url: null, why: null, job: "1" }));
    const w = world(h.env);
    const { token } = await w.login();
    expect(await (await w.call("GET /login")).json()).toMatchObject({ cover: true });
    expect(await (await w.call("GET /status", undefined, { token })).json()).toMatchObject({ cover: true });
    expect(await (await w.call("POST /cover", words, { token })).json()).toEqual({ id: ID });
    expect(w.spent()).toBe(500_000);
    expect(h.seen[0]).toMatchObject({ url: "http://127.0.0.1:8766/cover", body: JSON.stringify(words), headers: { authorization: `Bearer ${token}`, "x-cover-secret": SECRET, "x-cover-job": "1" } });
    gemini(answer());
    for (let i = 0; i < 2; i++) expect((await ai(w, look())).status).toBe(200);
    expect(await (await w.call(`GET /cover?id=${ID}`, undefined, { token })).json()).toEqual({ state: "working", url: null, why: null });
    expect(w.spent()).toBe(500_000);
    state = "done";
    for (let i = 0; i < 2; i++) expect(await (await w.call(`GET /cover?id=${ID}`, undefined, { token })).json()).toEqual({ state: "done", url: null, why: null });
    expect(w.spent()).toBe(costOf("gemini-helium", 1000, 500) * 2);
    // 結過帳就不能再問
    expect(await code(await ai(w, look()))).toBe("gone");
    expect(jobs(w)).toMatchObject([{ state: "ok" }]);
  });

  it("對方中途關掉、沒來問結果：兩小時後自動照實際花的結", async () => {
    const h = host(() => Response.json({ id: ID }));
    const w = world(h.env);
    const { token } = await w.login();
    await w.call("POST /cover", words, { token });
    gemini(answer());
    await ai(w, look());
    await w.call("GET /status", undefined, { token, now: NOW + 119 * MIN });
    expect(w.spent()).toBe(500_000);
    await w.call("GET /status", undefined, { token, now: NOW + 121 * MIN });
    expect(w.spent()).toBe(costOf("gemini-helium", 1000, 500));
    expect(jobs(w)).toMatchObject([{ state: "late" }]);
  });

  it("主機問 AI：金鑰在這裡加，只送認得的，只回答案和用量", async () => {
    const seen = gemini(answer());
    const w = world(host(() => Response.json({ id: ID })).env);
    await w.call("POST /cover", words, { token: (await w.login()).token });
    const r = await ai(w, look({ tools: undefined, generationConfig: { maxOutputTokens: 9e9 }, cachedContent: "x" }));
    expect(await r.json()).toEqual({ candidates: [{ content: { parts: [{ text: "{}" }] } }], usageMetadata: USE });
    expect(seen[0].url).toBe("https://generativelanguage.googleapis.com/v1beta/models/gemini-helium:generateContent");
    expect(seen[0].headers["x-goog-api-key"]).toBe(KEY);
    expect(seen[0].body).toEqual({
      contents: look().contents,
      systemInstruction: { parts: [{ text: "規則" }] },
      generationConfig: { maxOutputTokens: 16384, candidateCount: 1, thinkingConfig: { thinkingLevel: "medium" }, responseMimeType: "application/json", responseJsonSchema: { type: "object" } },
    });
  });

  it("秘密不對就當沒有這個網址；不是還在做的封面、別種內容、太大都不送", async () => {
    const seen = gemini(answer());
    const w = world(host(() => Response.json({ id: ID })).env);
    const { token } = await w.login();
    await w.call("POST /cover", words, { token });
    w.db.prepare("INSERT INTO jobs (month, who, name, purpose, model, at, cost, state) VALUES ('2026-06', 1, '', 'chat', 'm', ?, 400000, 'open')").run(NOW);
    for (const secret of ["", "x".repeat(40), token]) expect((await ai(w, look(), { secret })).status).toBe(404);
    for (const job of ["2", "9", "", "1 OR 1=1"]) expect(await code(await ai(w, look(), { job }))).toBe("gone");
    const pic = look().contents[0].parts[0];
    for (const parts of [[pic, pic, pic], [{ inlineData: { mimeType: "audio/mp3", data: "AAAA" } }], [{ inlineData: { mimeType: "image/png", data: "不是" } }], [{ fileData: { fileUri: "https://x" } }]]) expect(await code(await ai(w, look({ contents: [{ role: "user", parts }] })))).toBe("bad");
    expect(await code(await ai(w, look({ model: "gemini-4-carbon" })))).toBe("bad");
    expect(await code(await ai(w, look({ tools: [{ name: "a", parameters: {} }] })))).toBe("bad");
    expect(await code(await ai(w, look({ system: "字".repeat(70_000) })))).toBe("big");
    expect(await code(await ai(w, look({ system: "a".repeat(1_000_000) })))).toBe("big");
    expect(seen).toHaveLength(0);
    Object.assign(w.env, { OFF: "1" });
    expect(await code(await ai(w, look()))).toBe("closed");
  });

  it("一張封面一直問、同時問，都衝不過 US$0.5", async () => {
    gemini(answer({ promptTokenCount: 12_000, candidatesTokenCount: 16_384, totalTokenCount: 28_384 }));
    const w = world(host(() => Response.json({ id: ID })).env);
    await w.call("POST /cover", words, { token: (await w.login()).token });
    const got: number[] = [];
    for (let i = 0; i < 3; i++) got.push(...(await Promise.all(Array.from({ length: 5 }, () => ai(w, look())))).map((r) => r.status));
    expect(got.filter((x) => x === 200).length).toBeGreaterThan(1);
    expect(got).toContain(402);
    expect(Number(jobs(w)[0].used)).toBeLessThanOrEqual(500_000);
  });

  it("Google 拒絕的不算，原文不外傳；斷線、沒說用量就照最貴的記", async () => {
    const w = world(host(() => Response.json({ id: ID })).env);
    await w.call("POST /cover", words, { token: (await w.login()).token });
    for (const [status, want] of [[402, "closed"], [403, "closed"], [429, "busy"], [500, "failed"]] as const) {
      gemini(() => new Response(`${KEY} 的原文`, { status }));
      const said = await (await ai(w, look())).text();
      expect(said).not.toContain(KEY);
      expect(JSON.parse(said).error.code).toBe(want);
    }
    expect(jobs(w)).toMatchObject([{ used: 0 }]);
    gemini(() => Promise.reject(new Error("斷")));
    expect(await code(await ai(w, look()))).toBe("failed");
    const one = Number(jobs(w)[0].used);
    expect(one).toBeGreaterThan(16_384 * 7.5);
    gemini(() => Response.json({ candidates: [] }));
    await ai(w, look());
    expect(jobs(w)).toMatchObject([{ used: one * 2 }]);
  });

  it("主機說的編號也只能結自己的封面：別人的、文字工作的都動不到", async () => {
    let job = "1";
    const h = host((_, init) => Response.json(init.method === "POST" ? { id: ID } : { state: "done", url: null, why: null, job }));
    const w = world(h.env);
    const [a, b] = [await w.login(), await w.login(undefined, { device: 2 })];
    await w.call("POST /cover", words, { token: a.token });
    w.db.prepare("INSERT INTO jobs (month, who, name, purpose, model, at, cost, state) VALUES ('2026-06', 2, '', 'chat', 'm', ?, 70000, 'open')").run(NOW);
    for (job of ["1", "2", "1 OR 1=1", ""]) await w.call(`GET /cover?id=${ID}`, undefined, { token: b.token });
    expect(w.spent()).toBe(570_000);
  });

  it("主機不收就全退，原文不外傳；不確定收了沒有就先留著，兩小時後結", async () => {
    let say = () => Promise.resolve(new Response());
    const h = host(() => say());
    const w = world(h.env);
    const { token } = await w.login();
    for (const [status, error, want] of [[429, { code: "many", minutes: 12, message: SECRET }, { code: "many", minutes: 12 }], [400, { code: "text" }, { code: "text" }], [403, { code: "no" }, { code: "closed" }], [500, SECRET, { code: "failed" }]] as const) {
      say = async () => Response.json({ error }, { status });
      const said = await (await w.call("POST /cover", words, { token })).text();
      expect(said).not.toContain(SECRET);
      expect(JSON.parse(said).error).toEqual({ message: want.code, ...want });
      expect(w.spent()).toBe(0);
    }
    say = () => Promise.reject(new Error("斷"));
    expect(await code(await w.call("POST /cover", words, { token }))).toBe("failed");
    say = async () => new Response("看不懂");
    expect(await code(await w.call("POST /cover", words, { token }))).toBe("failed");
    expect(w.spent()).toBe(1_000_000);
    await w.call("GET /status", undefined, { token, now: NOW + 121 * MIN });
    expect(w.spent()).toBe(0);
  });

  it("權杖不對、太長、編號不像編號，都不會打到主機；額度不夠也不送", async () => {
    const h = host(() => Response.json({ id: ID }));
    const w = world({ ...h.env, PERSON_TWD: "20" });
    const { token } = await w.login();
    for (const job of ["POST /cover", `GET /cover?id=${ID}`, `GET /cover.png?id=${ID}`]) expect(await code(await w.call(job, job.startsWith("POST") ? words : undefined, { token: `sg_${"0".repeat(64)}` }))).toBe("login");
    expect(await code(await w.call("POST /cover", { ...words, main: "字".repeat(1400) }, { token }))).toBe("big");
    for (const id of ["", "../people", `${ID}&x=1`.replace("&", "%26")]) expect(await code(await w.call(`GET /cover?id=${id}`, undefined, { token }))).toBe("gone");
    expect(h.seen).toHaveLength(0);
    expect((await w.call("POST /cover", words, { token })).status).toBe(200);
    expect(await code(await w.call("POST /cover", words, { token }))).toBe("short");
    expect(h.seen).toHaveLength(1);
  });

  it("封面不佔同時 2 件的位子，文字工作照樣能做", async () => {
    const h = host(() => Response.json({ id: ID }));
    const w = world(h.env);
    const { token } = await w.login();
    for (let i = 0; i < 3; i++) expect((await w.call("POST /cover", words, { token })).status).toBe(200);
    expect((await w.call("POST /chat", ask(), { token })).status).toBe(200);
  });

  it("圖直接流過去，不等它整張到", async () => {
    let more!: ReadableStreamDefaultController;
    const h = host(() => new Response(new ReadableStream({ start: (c) => void (more = c, c.enqueue(new Uint8Array([1, 2]))) }), { headers: { "x-cover-secret": SECRET } }));
    const w = world(h.env);
    const { token } = await w.login();
    const r = await w.call(`GET /cover.png?id=${ID}`, undefined, { token });
    expect(Object.fromEntries(r.headers)).toEqual({ "content-type": "image/png", "cache-control": "no-store", "x-content-type-options": "nosniff" });
    const reader = r.body!.getReader();
    expect([...(await reader.read()).value!]).toEqual([1, 2]);
    more.close();
    expect((await reader.read()).done).toBe(true);
  });
});

it("用量看最後一筆；思考沒列出來也算得到；快取的便宜算", () => {
  expect(used(sse({ usageMetadata: { promptTokenCount: 1, totalTokenCount: 1 } }) + sse({ usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 40, cachedContentTokenCount: 4 } }))).toEqual({ tin: 10, tout: 30, cached: 4 });
  expect(used(sse({ candidates: [] }))).toBeNull();
  for (const m of ["gemini-helium", "gemini-4-hydrogen"]) expect([costOf(m, 1_000_000, 0), costOf(m, 1_000_000, 0, 1_000_000), costOf(m, 0, 1_000_000)]).toEqual([1_875_000, 75_000, 7_500_000]);
});
