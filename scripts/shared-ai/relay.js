// 最後更新：2027-01-02 17:14（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：共用的 Gemini 改成 Helium（預設）和 Hydrogen 兩個
//
// 「柏文的 Gemini 付費 API」的轉送口（Cloudflare Worker）。金鑰只在這裡；剪輯台拿通行碼換一張權杖，
// 之後只帶權杖。權杖只能在這裡用，換通行碼就全部失效。
//
//   GET  /login   算驗證值要用的鹽和次數
//   POST /login   驗證值 → 權杖
//   POST /logout  這張權杖不要了
//   GET  /status  這個月還剩多少
//   POST /chat    一次文字請求，逐字回
//   POST /cover、GET /cover?id=、GET /cover.png?id=  請主機做封面（沒接主機就沒有這三條）
//   POST /cover/ai  主機做封面時問 AI（只有主機有的秘密才進得來，只能算在一張還在做的封面上）
//   GET  /people  每一台這個月用了多少；POST 停用一台（只有管理的人）
//
// 通行碼不會送到這裡：剪輯台自己算 PBKDF2，只送結果；這裡存的是結果再雜湊一次的值，拿那個值登入不了。
// 通行碼很短，真正擋住亂猜的是 ledger.js 的試錯上限，擋住亂花的是每月上限。
//
// 不能當一般的 Gemini 用：模型、長度、工作種類都有固定範圍，送出去的內容是重新組的，
// 沒列到的欄位（上網搜尋、圖片、聲音、一次要好幾份）一律帶不出去。不記錄任何內容。
//
// 設定見 wrangler.jsonc。

import { nextMonth } from "./ledger.js";

/**
 * 專案負責人指定只給這兩個，第一個是預設。每 100 萬 token 的美元（2027-01-02 查官方價目）：輸入 1.5、輸出 7.5（含思考）、
 * 讀快取 0.075。2027-01-12 起，寫進快取的輸入要多收 25%，又不知道寫了多少，所以輸入一律用 1.5 × 1.25 算，帳只會多不會少。
 */
export const MODELS = {
  "gemini-helium": { name: "Gemini Helium", in: 1.875, cached: 0.075, out: 7.5 },
  "gemini-4-hydrogen": { name: "Gemini Hydrogen", in: 1.875, cached: 0.075, out: 7.5 },
};

/** 每種工作最多送多少（位元組）、最多回多少（token，含思考）、想多久、能不能用剪輯台的工具。 */
export const PURPOSES = {
  write: { bytes: 420_000, out: 32_768, think: "medium" },
  chat: { bytes: 420_000, out: 16_384, think: "low", tools: true },
  quick: { bytes: 60_000, out: 8_192, think: "low" },
};

/** Google 會自己加一點格式用的字。 */
const EXTRA_TOKENS = 2_000;
/** 最後一筆的用量在最後面，留這麼多就夠。 */
const TAIL = 64 * 1024;
const MAX_SCHEMA = 64 * 1024;
const MAX_TURNS = 200;
const MAX_PARTS = 64;
const MAX_TOOLS = 128;
const UPSTREAM_MS = 280_000;
/** 對方按了停止：最多再等這麼久，讀到實際用量才能把多扣的退回去。 */
const DRAIN_MS = 25_000;

/** 一張封面先扣這麼多（百萬分之一美元），做完照問 AI 實際花的退。 */
export const COVER_HOLD = 500_000;
/** 做封面問 AI：一段文字加最多兩張圖。圖的 token 跟檔案大小無關，用比實際高很多的數字算。 */
const COVER_AI = { bytes: 200_000, out: 16_384, think: "medium", images: 2 };
const IMAGE_TOKENS = 10_000;
/** 整個請求（含圖）最多多大。免費方案的 CPU 時間有限，圖要先縮小。 */
const COVER_AI_BYTES = 1_000_000;
const COVER_BYTES = 4096;
const COVER_MS = 30_000;
/** 主機的錯誤只認這些；其他的（包括我們跟主機之間的秘密不對）一律說暫停。 */
const COVER_SAYS = ["login", "off", "spent", "many", "busy", "bad", "text", "gone", "canva", "closed"];

const STATUS = { many: 429, text: 400, gone: 404, canva: 502, login: 401, wrong: 403, off: 403, locked: 423, spent: 402, mine: 402, short: 402, busy: 429, big: 413, bad: 400, closed: 503, failed: 502 };

const say = (body, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });
const no = (code, more = {}) => say({ error: { code, message: code, ...more } }, STATUS[code] ?? 502);

const bytesOf = (s) => new TextEncoder().encode(s);
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const sha = async (s) => hex(await crypto.subtle.digest("SHA-256", typeof s === "string" ? bytesOf(s) : s));
const b64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** 花多少，單位是百萬分之一美元，無條件進位。 */
export const costOf = (model, tin, tout, cached = 0) => Math.ceil((tin - cached) * MODELS[model].in + cached * MODELS[model].cached + tout * MODELS[model].out);

const num = (v, none) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : none);
function settings(env) {
  const rate = num(env.USD_TWD, 33);
  const micro = (twd) => Math.floor((twd / rate) * 1e6);
  return {
    rate,
    limits: {
      all: micro(num(env.MONTH_TWD, 300)),
      person: micro(num(env.PERSON_TWD, 150)),
      // 連最省的一件都做不了，才叫用完
      least: Math.min(...Object.keys(MODELS).map((m) => costOf(m, EXTRA_TOKENS + 1_000, PURPOSES.quick.out))),
      personMinute: num(env.PERSON_MINUTE, 20),
      allMinute: num(env.ALL_MINUTE, 40),
      personOpen: 2,
      allOpen: 6,
    },
  };
}

/** 通行碼的設定：「次數$鹽$雜湊」，用 pass.mjs 做。換一個，用舊的換到的權杖就全部不認。 */
async function passOf(env) {
  const [rounds, salt, want] = String(env.PASS ?? "").split("$");
  if (!/^\d{5,7}$/.test(rounds) || !salt || !/^[0-9a-f]{64}$/.test(want ?? "")) return null;
  return { rounds: Number(rounds), salt, want, version: (await sha(env.PASS)).slice(0, 16) };
}

async function login(req, env, book, pass, now) {
  const v = await read(req, 2_000);
  const proof = typeof v?.proof === "string" && /^[A-Za-z0-9+/]{43}=$/.test(v.proof) ? b64(v.proof) : null;
  if (!proof) return no("bad");
  // 位址只存雜湊，用來算錯了幾次
  const device = typeof v.device === "string" && /^[0-9a-f]{32}$/.test(v.device) ? await sha(v.device) : null;
  if (!device) return no("bad");
  const from = await sha(`${pass.salt} ${req.headers.get("cf-connecting-ip") ?? ""}`);
  const token = `sg_${hex(crypto.getRandomValues(new Uint8Array(32)))}`;
  // eslint-disable-next-line no-control-regex
  const name = [...String(typeof v.name === "string" ? v.name : "").replace(/[\u0000-\u001f\u007f]/g, " ").trim()].slice(0, 60).join("") || "不明";
  const r = await book.login({ good: (await sha(proof)) === pass.want, pass: pass.version, from, token: await sha(token), device, name }, now);
  return r.ok ? say({ token }) : no(r.code, r.until ? { minutes: Math.ceil((r.until - now) / 60_000) } : {});
}

async function read(req, most) {
  if (Number(req.headers.get("content-length") ?? 0) > most) return undefined;
  const buf = await req.arrayBuffer();
  if (buf.byteLength > most) return undefined;
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(buf));
  } catch {
    return null;
  }
}

const text = (v) => typeof v === "string";
const short = (v, n) => text(v) && v.length > 0 && v.length <= n;
const object = (v) => !!v && typeof v === "object" && !Array.isArray(v);

/** 一段內容只留認得的：文字、叫工具、工具的結果，做封面才有圖。其他（聲音、檔案網址）回 null，就是不收。 */
function part(p, { tools, images }) {
  if (!object(p)) return null;
  const pic = p.inlineData;
  if (images && ["image/png", "image/jpeg"].includes(pic?.mimeType) && text(pic.data) && /^[A-Za-z0-9+/]+={0,2}$/.test(pic.data)) return { inlineData: { mimeType: pic.mimeType, data: pic.data } };
  // 模型自己帶的記號：下一輪不還給它，它會拒收
  const sign = text(p.thoughtSignature) ? { thoughtSignature: p.thoughtSignature } : {};
  if (text(p.text)) return { text: p.text, ...sign };
  const [call, back] = [p.functionCall, p.functionResponse];
  const id = (x) => (short(x.id, 200) ? { id: x.id } : {});
  if (tools && short(call?.name, 100) && object(call.args)) return { functionCall: { name: call.name, args: call.args, ...id(call) }, ...sign };
  if (tools && short(back?.name, 100) && text(back.response?.result)) return { functionResponse: { name: back.name, response: { result: back.response.result }, ...id(back) } };
  return null;
}

/** 收到的 → 要送給 Google 的。不是照抄，是挑認得的重新組一份。回 null 就是不收。 */
export function rebuild(v, rule = object(v) && Object.hasOwn(PURPOSES, v.purpose) ? PURPOSES[v.purpose] : null) {
  if (!rule || !object(v) || !Object.hasOwn(MODELS, v.model)) return null;
  if (!Array.isArray(v.contents) || !v.contents.length || v.contents.length > MAX_TURNS) return null;
  const contents = v.contents.map((c) => {
    if (!["user", "model"].includes(c?.role) || !Array.isArray(c.parts) || !c.parts.length || c.parts.length > MAX_PARTS) return null;
    const parts = c.parts.map((p) => part(p, rule));
    return parts.includes(null) ? null : { role: c.role, parts };
  });
  if (contents.includes(null)) return null;
  const body = { contents, generationConfig: { maxOutputTokens: rule.out, candidateCount: 1, thinkingConfig: { thinkingLevel: rule.think } } };
  if (v.system !== undefined) {
    if (!text(v.system)) return null;
    if (v.system) body.systemInstruction = { parts: [{ text: v.system }] };
  }
  if (v.tools !== undefined) {
    if (!rule.tools || !Array.isArray(v.tools) || v.tools.length > MAX_TOOLS) return null;
    if (!v.tools.every((t) => short(t?.name, 100) && object(t.parameters))) return null;
    if (v.tools.length) body.tools = [{ functionDeclarations: v.tools.map((t) => ({ name: t.name, description: text(t.description) ? t.description : "", parametersJsonSchema: t.parameters })) }];
  }
  if (v.schema !== undefined) {
    if (!object(v.schema) || JSON.stringify(v.schema).length > MAX_SCHEMA) return null;
    Object.assign(body.generationConfig, { responseMimeType: "application/json", responseJsonSchema: v.schema });
  }
  return body;
}

/** Google 說的用量。思考不一定另外列，所以拿總數減輸入，哪個多用哪個。 */
function tally(u) {
  const n = (k) => Math.max(0, Number(u?.[k]) || 0);
  const tin = n("promptTokenCount") + n("toolUsePromptTokenCount");
  if (!tin) return null;
  return { tin, tout: Math.max(n("candidatesTokenCount") + n("thoughtsTokenCount"), n("totalTokenCount") - tin), cached: Math.min(tin, n("cachedContentTokenCount")) };
}

/** 從最後那一小段找用量。 */
export function used(tail) {
  for (const line of tail.split("\n").reverse()) {
    if (!line.startsWith("data:") || !line.includes('"usageMetadata"')) continue;
    try {
      return tally(JSON.parse(line.slice(5)).usageMetadata);
    } catch {
      return null;
    }
  }
  return null;
}

const google = (env, model, way, body, signal) =>
  fetch(`${env.GEMINI_BASE || "https://generativelanguage.googleapis.com"}/v1beta/models/${model}:${way}`, {
    method: "POST",
    redirect: "manual",
    signal,
    headers: { "content-type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
    body,
  });
/** 被拒絕或對方出錯（402 是 Google 那邊預付的錢用完）。原文可能有金鑰的片段，不往外傳。 */
const denied = (status) => no([401, 402, 403, 404].includes(status) ? "closed" : status === 429 ? "busy" : "failed");

async function chat(req, env, ctx, book, token, pass, now) {
  const v = await read(req, 480_000);
  if (v === undefined) return no("big");
  const body = rebuild(v);
  if (!body) return no("bad");
  const sent = JSON.stringify(body);
  const size = bytesOf(sent).byteLength;
  if (size > PURPOSES[v.purpose].bytes) return no("big");

  // 一個 token 至少是一個位元組，所以位元組數就是輸入 token 的上限，不用猜
  const hold = costOf(v.model, size + EXTRA_TOKENS, body.generationConfig.maxOutputTokens);
  const job = await book.begin({ token, pass: pass.version, purpose: v.purpose, model: v.model, hold, limits: settings(env).limits }, now);
  if (!job.ok) return no(job.code, job.code === "spent" || job.code === "mine" ? { resets_at: nextMonth(now) / 1000 } : {});

  const end = (state, u) => book.settle({ id: job.id, state, cost: u === 0 ? 0 : u ? costOf(v.model, u.tin, u.tout, u.cached) : null, tin: u?.tin, tout: u?.tout }, Date.now());
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), UPSTREAM_MS);
  let r;
  try {
    r = await google(env, v.model, "streamGenerateContent?alt=sse", sent, stop.signal);
  } catch {
    // 送出去了沒有、做了沒有都不知道：扣的不退
    clearTimeout(timer);
    await end("lost");
    return no("failed");
  }
  if (!r.ok) {
    clearTimeout(timer);
    // Google 不收錢
    await end(`http ${r.status}`, 0);
    await r.body?.cancel().catch(() => {});
    return denied(r.status);
  }

  // 一邊轉給對方、一邊留著最後一小段，結束後從裡面找用量。對方中途走掉也繼續讀完，才知道實際用了多少
  const { readable, writable } = new TransformStream();
  const pump = async () => {
    const reader = r.body.getReader();
    const writer = writable.getWriter();
    let [tail, here, done] = [new Uint8Array(), true, false];
    writer.closed.catch(() => {
      here = false;
      setTimeout(() => stop.abort(), DRAIN_MS);
    });
    try {
      for (;;) {
        const x = await reader.read();
        if (x.done) break;
        const both = new Uint8Array(tail.length + x.value.length);
        both.set(tail);
        both.set(x.value, tail.length);
        tail = both.slice(-TAIL);
        if (here) await writer.write(x.value).catch(() => (here = false));
      }
      done = true;
    } catch {
      // 斷在中間
    }
    clearTimeout(timer);
    // 斷在中間時，目前為止的用量不是最後的帳，扣的不退
    await end(done ? "ok" : "lost", done ? used(new TextDecoder().decode(tail)) : null);
    await (done ? writer.close() : writer.abort()).catch(() => {});
  };
  ctx.waitUntil(pump());
  return new Response(readable, { headers: { "content-type": "text/event-stream", "cache-control": "no-store" } });
}

/** 主機說不行：只帶代碼和要等幾分鐘，原文不往外傳。 */
async function refused(r) {
  const e = (await r.json().catch(() => null))?.error;
  const code = COVER_SAYS.includes(e?.code) ? e.code : r.status >= 500 ? "failed" : "closed";
  return no(code, Number.isInteger(e?.minutes) && e.minutes > 0 ? { minutes: e.minutes } : {});
}

/** 主機做封面時問一次 AI。金鑰在這裡加；每問一次都先照最貴的記在那張封面上，超過那張的上限就不送。 */
async function coverAi(req, env, book, now) {
  if ((await sha(req.headers.get("x-cover-secret") ?? "")) !== (await sha(env.COVER_SECRET))) return new Response(null, { status: 404 });
  const id = req.headers.get("x-cover-job") ?? "";
  if (!/^\d{1,15}$/.test(id)) return no("gone");
  const v = await read(req, COVER_AI_BYTES);
  if (v === undefined) return no("big");
  const body = rebuild(v, COVER_AI);
  if (!body) return no("bad");
  const pics = body.contents.flatMap((c) => c.parts).filter((p) => p.inlineData);
  if (pics.length > COVER_AI.images) return no("bad");
  const sent = JSON.stringify(body);
  const size = bytesOf(sent).byteLength - pics.reduce((n, p) => n + p.inlineData.data.length, 0);
  if (size > COVER_AI.bytes) return no("big");

  const worst = costOf(v.model, size + EXTRA_TOKENS + pics.length * IMAGE_TOKENS, COVER_AI.out);
  const ok = await book.coverAsk({ id: Number(id), worst }, now);
  if (!ok.ok) return no(ok.code);
  const paid = (cost) => book.coverPaid({ id: Number(id), back: worst - cost });
  // 連不上、斷在中間、沒說用量：花了多少不知道，照最貴的算
  const r = await google(env, v.model, "generateContent", sent, AbortSignal.timeout(UPSTREAM_MS));
  if (!r.ok) {
    await paid(0);
    await r.body?.cancel().catch(() => {});
    return denied(r.status);
  }
  const said = await r.json();
  const u = tally(said.usageMetadata);
  if (u) await paid(costOf(v.model, u.tin, u.tout, u.cached));
  return say({ candidates: said.candidates, promptFeedback: said.promptFeedback, usageMetadata: said.usageMetadata });
}

/**
 * 封面：主機做，這裡只管權杖和錢。主機還會拿同一張權杖自己來問一次 /status。
 * 帳的編號（job）是主機跟這裡之間的事，不給對方看。
 */
async function cover(req, url, env, ctx, book, raw, token, pass, now) {
  const ask = (path, more = {}) =>
    env.COVER.fetch(`http://127.0.0.1:8766${path}`, { ...more, redirect: "manual", headers: { ...more.headers, authorization: `Bearer ${raw}`, "x-cover-secret": env.COVER_SECRET } });

  if (req.method === "POST") {
    if (Number(req.headers.get("content-length") ?? 0) > COVER_BYTES) return no("big");
    const body = await req.arrayBuffer();
    if (body.byteLength > COVER_BYTES) return no("big");
    const job = await book.begin({ token, pass: pass.version, purpose: "cover", model: "cover", hold: COVER_HOLD, limits: settings(env).limits }, now);
    if (!job.ok) return no(job.code, job.code === "spent" || job.code === "mine" ? { resets_at: nextMonth(now) / 1000 } : {});
    // 連不上、逾時、回的東西看不懂：主機收下了沒有不知道，帳先留著，之後照它真的花的結
    const r = await ask("/cover", { method: "POST", body, headers: { "content-type": "application/json", "x-cover-job": String(job.id) }, signal: AbortSignal.timeout(COVER_MS) });
    if (r.status !== 200) {
      await book.settle({ id: job.id, state: `http ${r.status}`, cost: 0 }, Date.now());
      return refused(r);
    }
    const { id } = await r.json();
    return /^[0-9a-f]{32}$/.test(id) ? say({ id }) : no("failed");
  }

  const me = await book.status({ token, pass: pass.version }, now);
  if (!me.ok) return no(me.code);
  const id = url.searchParams.get("id") ?? "";
  if (!/^[0-9a-f]{32}$/.test(id)) return no("gone");
  const picture = url.pathname === "/cover.png";
  const r = await ask(`${url.pathname}?id=${id}`, { signal: picture ? req.signal : AbortSignal.timeout(COVER_MS) });
  if (r.status !== 200) return refused(r);
  // 圖直接流過去，不放進記憶體
  if (picture) return new Response(r.body, { headers: { "content-type": "image/png", "cache-control": "no-store", "x-content-type-options": "nosniff" } });
  const v = await r.json();
  if (/^\d{1,15}$/.test(v.job) && ["done", "failed"].includes(v.state)) await book.coverDone({ id: Number(v.job), who: me.who, state: v.state === "done" ? "ok" : "failed" }, now);
  return say({ state: v.state, url: v.url ?? null, why: v.why ?? null });
}

/** 管理的人：看每一台用了多少、停用一台。鑰匙不對就當沒有這個網址。 */
async function manage(req, env, book, now) {
  const key = /^Bearer (.{32,200})$/.exec(req.headers.get("authorization") ?? "")?.[1];
  if (!key || (await sha(key)) !== env.ADMIN) return new Response(null, { status: 404 });
  if (req.method === "POST") {
    const v = await read(req, 2_000);
    return Number.isInteger(v?.id) && typeof v.off === "boolean" ? say(await book.turn({ id: v.id, off: v.off })) : no("bad");
  }
  const { rate } = settings(env);
  const day = (t) => new Date(t + 8 * 3600e3).toISOString().slice(0, 16).replace("T", " ");
  return say({ people: (await book.people(now)).map((p) => ({ id: p.id, name: p.name, twd: Math.round((p.cost / 1e6) * rate * 10) / 10, jobs: p.jobs, seen: day(p.seen), off: !!p.off })) });
}

export async function handle(req, env, ctx, now = Date.now()) {
  const url = new URL(req.url);
  const job = `${req.method} ${url.pathname}`;
  const covers = !!env.COVER && !!env.COVER_SECRET;
  const making = covers && ["POST /cover", "GET /cover", "GET /cover.png", "POST /cover/ai"].includes(job);
  if (!making && !["GET /login", "POST /login", "POST /logout", "GET /status", "POST /chat", "GET /people", "POST /people"].includes(job)) return new Response(null, { status: 404 });
  if (url.protocol !== "https:" && env.LOCAL !== "1") return new Response(null, { status: 404 });
  const pass = await passOf(env);
  // 全部人同一本帳
  const book = env.LEDGER.get(env.LEDGER.idFromName("all"));
  if (url.pathname === "/people") return env.ADMIN ? manage(req, env, book, now) : new Response(null, { status: 404 });
  if (!pass || !env.GEMINI_API_KEY || env.OFF === "1") return no("closed");
  if (env.LIMIT && !(await env.LIMIT.limit({ key: req.headers.get("cf-connecting-ip") ?? "" })).success) return no("busy");
  try {
    if (job === "GET /login") return say({ salt: pass.salt, rounds: pass.rounds, ...(covers ? { cover: true } : {}) });
    if (job === "POST /login") return await login(req, env, book, pass, now);
    if (making && job === "POST /cover/ai") return await coverAi(req, env, book, now);
    const raw = /^Bearer (sg_[0-9a-f]{64})$/.exec(req.headers.get("authorization") ?? "")?.[1];
    if (!raw) return no("login");
    const token = await sha(raw);
    if (job === "POST /logout") return say(await book.logout(token));
    if (job === "POST /chat") return await chat(req, env, ctx, book, token, pass, now);
    if (making) return await cover(req, url, env, ctx, book, raw, token, pass, now);
    const s = await book.status({ token, pass: pass.version }, now);
    if (!s.ok) return no(s.code);
    const { rate, limits } = settings(env);
    // 換算的零頭補回來再捨去，不然一毛都沒用也會少 1 元
    const twd = (micro) => Math.max(0, Math.floor((micro / 1e6) * rate + 0.005));
    const left = Math.min(limits.all - s.spent, limits.person - s.mine);
    return say({
      limit_twd: Math.round((limits.all / 1e6) * rate),
      person_twd: Math.round((limits.person / 1e6) * rate),
      left_twd: twd(left),
      near: left < limits.all * 0.2,
      spent: left < limits.least,
      resets_at: nextMonth(now) / 1000,
      models: Object.entries(MODELS).map(([id, m]) => ({ id, name: m.name })),
      ...(covers ? { cover: true } : {}),
    });
  } catch {
    return no("failed");
  }
}
