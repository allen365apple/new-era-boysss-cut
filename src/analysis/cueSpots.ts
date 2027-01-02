// 最後更新：2027-01-02 14:19（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：加「離播放線最近的停頓」
// 純函式，不碰 store。「放」本身在 tracks/cues.ts。
import { cueOf, cutAt, placeMusic, type CueMusic, type CueRoom } from "../tracks/cues";
import type { Derived } from "../tracks/derive";
import { endOf, mainOf, type CueKind, type Timeline } from "../tracks/model";
import { namedParts } from "../tracks/parts";
import type { CutRange } from "./cuts";
import { teaserAtStart } from "./shownotes";
import type { Transcript } from "./types";

export interface CueSpot {
  /** 下一段第一個字在成品的哪裡。 */
  atMs: number;
  /** 前一個字講到哪裡。 */
  endMs: number;
  /** 下一段叫什麼；不是章節的就是那句話開頭的字，空的是最前面。 */
  title: string;
  /** 在精華後面、節目最前面，或照播放線的位置：畫面上用自己的話講。 */
  at?: "start" | "teaser" | "playhead" | "here";
  /** 多適合，越大越好。只在同一次裡面比。 */
  score: number;
}

/** 一章（或另外取名的一段）在成品的哪裡，照先後排。 */
export interface CuePart extends CutRange {
  title: string;
}

const TEASER = /精華|預告|前情|片頭|teaser|highlight|preview|ハイライト|予告/i;
/** 還沒剪掉的試音：不是精華，配樂放在它後面，之後剪掉試音，配樂就在最前面。 */
const SETUP = /試音|试音|測試|测试|收音|sound ?check|mic ?(?:check|test)|マイクテスト/i;
export const isSetup = (title: string): boolean => SETUP.test(title);
const BREAK = /大哉問|大哉问|中場|中场|休息一下|break/i;
const SPONSOR = /工商|業配|业配|贊助|赞助|廣告|广告|sponsor|スポンサー/i;
/** 主持人常常換了話題才講出來是什麼：交界後面這麼久以內講到的也算。 */
const SOON_MS = 12_000;
/** 章節沒分出來、但講到這些的那一句也列進去。 */
const SAY_BREAK = /大哉問|大哉问|中場休息|中场休息|休息一下/;
/** 正片的第一句通常這樣開始。 */
const HELLO = /歡迎(?:收聽|收看|來到|回到)|欢迎(?:收听|收看|来到|回到)|大家好.{0,12}(?:這裡是|这里是|我是)|各位聽眾|各位听众|welcome (?:back )?to/i;
const HELLO_WITHIN_MS = 5 * 60_000;
/** 招呼前面至少要有這麼久的內容，才算有精華。 */
const TEASER_MIN_MS = 5000;
/** 頭尾這麼多不放中場。 */
const EDGE = 0.08;
const NEAR_MS = 10_000;
const APART_MS = 60_000;

interface Said extends CutRange {
  text: string;
  /** 這句話的第一個字。 */
  first: boolean;
  line: number;
}

/** 成品裡聽得到的每一個字，照先後；複製過的每一份都算。 */
function saidIn(d: Derived, t: Transcript | undefined): Said[] {
  if (!t) return [];
  const line = new Map<number, { i: number; first: boolean }>();
  t.sentences.forEach((s, i) => s.wordIds.forEach((id, k) => line.set(id, { i, first: !k })));
  const words = [...t.words].sort((a, b) => a.startMs - b.startMs);
  const out: Said[] = [];
  for (const k of d.keeps) {
    let [lo, hi] = [0, words.length];
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (words[mid].endMs <= k.srcStartMs) lo = mid + 1;
      else hi = mid;
    }
    for (let i = lo; i < words.length && words[i].startMs < k.srcEndMs; i++) {
      const w = words[i];
      const mid = (w.startMs + w.endMs) / 2;
      if (mid < k.srcStartMs || mid >= k.srcEndMs) continue;
      const by = k.outStartMs - k.srcStartMs;
      const at = line.get(w.id);
      out.push({ startMs: Math.max(w.startMs, k.srcStartMs) + by, endMs: Math.min(w.endMs, k.srcEndMs) + by, text: w.text, first: !!at?.first, line: at?.i ?? -1 });
    }
  }
  return out.sort((a, b) => a.startMs - b.startMs);
}

/** 第一個「中間點在 ms 之後」的字。 */
function wordAfter(said: readonly Said[], ms: number): number {
  let [lo, hi] = [0, said.length];
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((said[mid].startMs + said[mid].endMs) / 2 < ms) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function spotAt(said: readonly Said[], ms: number, more: Omit<CueSpot, "atMs" | "endMs">): CueSpot {
  const i = wordAfter(said, ms);
  const endMs = said[i - 1]?.endMs ?? 0;
  // 後面沒有字了（只剩配樂、空白）就是那個位置本身
  return { ...more, atMs: Math.max(endMs, said[i]?.startMs ?? ms), endMs: Math.min(endMs, said[i]?.startMs ?? ms) };
}

const headOf = (said: readonly Said[], i: number): string => {
  let s = "";
  for (let k = i; k < said.length && s.length < 14 && said[k].line === said[i].line; k++) s += said[k].text;
  return s.trim().replace(/[，。、！？,.!?]+$/, "").slice(0, 14);
};

const dedupe = (list: CueSpot[], apart: number): CueSpot[] => {
  const out: CueSpot[] = [];
  for (const s of [...list].sort((a, b) => b.score - a.score)) if (out.every((x) => Math.abs(x.atMs - s.atMs) >= apart)) out.push(s);
  return out.sort((a, b) => a.atMs - b.atMs);
};

/** 最適合的那一個。 */
export const bestSpot = (list: readonly CueSpot[]): number => list.reduce((best, s, i) => (s.score > list[best].score ? i : best), 0);

/** 開頭配樂：精華跟正片的交界；看不出精華就放最前面。d 裡不能已經有開頭配樂。 */
export function openingSpots(d: Derived, t: Transcript | undefined, parts: readonly CuePart[], headMs: number): CueSpot[] {
  const said = saidIn(d, t);
  const list: CueSpot[] = [{ atMs: said[0]?.startMs ?? 0, endMs: 0, title: "", at: "start", score: 1 }];
  const after = (ms: number, score: number) => ms > 0 && ms < d.outMs - 1000 && list.push(spotAt(said, ms, { title: "", at: "teaser", score }));
  const named = namedParts(d.tl)[0];
  if (named && named.startMs < 2000 && TEASER.test(named.name)) after(named.endMs, 5);
  const copied = teaserAtStart(d.keeps);
  if (copied) after(copied.endMs, 4);
  const setup = parts[0] && parts[0].startMs < 2000 && isSetup(parts[0].title) ? parts[0] : undefined;
  const first = parts[setup ? 1 : 0];
  if (first && (setup || first.startMs < 2000) && TEASER.test(first.title)) after(first.endMs, 3.5);
  if (setup && parts[1]) list.push(spotAt(said, setup.endMs, { title: parts[1].title, score: 2.5 }));
  if (t) {
    for (let i = 0; i < said.length && said[i].startMs < HELLO_WITHIN_MS; i++) {
      if (!said[i].first || !HELLO.test(t.sentences[said[i].line].wordIds.map((id) => t.words.find((w) => w.id === id)?.text ?? "").join(""))) continue;
      // 從試音後面算起夠久才是精華；試音一完就打招呼的，上面已經列了
      if (said[i].startMs - Math.max(said[0].startMs, setup?.endMs ?? 0) >= TEASER_MIN_MS) after(said[i].startMs - 1, 3);
      break;
    }
  }
  for (const p of parts.slice(1, 4)) if (p.startMs < HELLO_WITHIN_MS) list.push(spotAt(said, p.startMs, { title: p.title, score: 0.5 }));
  if (headMs > 1000 && headMs < d.outMs - 1000) list.push(spotAt(said, sentenceNear(said, headMs), { title: "", at: "playhead", score: 0.2 }));
  return dedupe(list, 1500);
}

/** 指定的時間：挪到最近的停頓，不會切在字中間。 */
export const spotHere = (d: Derived, t: Transcript | undefined, ms: number): CueSpot => spotAt(saidIn(d, t), ms, { title: "", score: 0, ...(ms < 1 ? { at: "start" as const } : {}) });

/** 一句話講到一半停這麼久才算停頓，再短的只是換氣。 */
const PAUSE_MS = 400;
/** 停頓離播放線再遠就不算「這裡」了。 */
const REACH_MS = 10_000;
const farFrom = (r: CutRange, ms: number): number => Math.max(0, r.startMs - ms, ms - r.endMs);

/**
 * 播放線這裡：挪到最近的停頓（一句話的開頭，或講到一半停得夠久的地方），不把一句話切成兩半。
 * quiet：還沒有逐字稿的時候，波形上安靜的地方。附近都沒有停頓，就放在兩個字中間。
 */
export function pauseSpot(d: Derived, t: Transcript | undefined, ms: number, quiet: readonly CutRange[] = []): CueSpot {
  const said = saidIn(d, t);
  const gaps = said.length ? said.flatMap((w, i): CutRange[] => (!i || w.first || w.startMs - said[i - 1].endMs >= PAUSE_MS ? [{ startMs: said[i - 1]?.endMs ?? 0, endMs: w.startMs }] : [])) : quiet;
  const best = gaps.reduce<CutRange | null>((a, b) => (!a || farFrom(b, ms) < farFrom(a, ms) ? b : a), null);
  const last = said[said.length - 1];
  // 最後一個字之後：後面沒有講話了，就是播放線那裡
  if (!best || farFrom(best, ms) > REACH_MS || (last && ms > last.endMs)) return { ...spotAt(said, ms, { title: "", score: 0 }), at: "playhead" };
  return { atMs: Math.max(best.startMs, best.endMs), endMs: Math.min(best.startMs, best.endMs), title: "", at: best === gaps[0] && best.startMs <= 0 ? "start" : "playhead", score: 0 };
}

/** 離播放線最近的一句話開頭；沒有逐字稿就是播放線。 */
function sentenceNear(said: readonly Said[], ms: number): number {
  let best = Infinity;
  for (const w of said) if (w.first && Math.abs(w.startMs - ms) < Math.abs(best - ms)) best = w.startMs;
  return Number.isFinite(best) ? best : ms;
}

/**
 * 中場配樂：章節交界，越靠近中間越好，「大哉問」「中場」「工商」優先，播放線在旁邊的最優先。
 * 沒有章節就找中段停得比較久的句子。
 */
export function breakSpots(d: Derived, t: Transcript | undefined, parts: readonly CuePart[], headMs: number): CueSpot[] {
  const said = saidIn(d, t);
  // 才剛放完開頭配樂又來一首太密
  const intro = cueOf(d.tl, "opening")?.clip;
  const from = Math.max(d.outMs * EDGE, teaserAtStart(d.keeps)?.endMs ?? 0, intro ? endOf(intro) + Math.min(APART_MS, d.outMs * EDGE) : 0);
  const inside = (ms: number) => ms > from && ms < d.outMs * (1 - EDGE);
  const soon = (ms: number) => {
    let line = "";
    for (let i = wordAfter(said, ms - 1); i < said.length && said[i].startMs < ms + SOON_MS; i++) line += said[i].text;
    return line;
  };
  const topic = (text: string) => (BREAK.test(text) ? 2 : SPONSOR.test(text) ? 1.5 : 0);
  const place = (ms: number) => 2 * (1 - Math.abs(ms / d.outMs - 0.5) * 2) + (headMs > 1000 && Math.abs(ms - headMs) < NEAR_MS ? 3 : 0);
  const quiet = (s: CueSpot) => Math.min(2000, s.atMs - s.endMs) / 2000;
  const add = (ms: number, title: string): CueSpot => {
    const s = spotAt(said, ms, { title, score: 0 });
    return { ...s, score: place(s.atMs) + Math.max(topic(title), topic(soon(s.atMs))) + quiet(s) * 0.3 };
  };
  let list = parts.slice(1).filter((p) => inside(p.startMs)).map((p) => add(p.startMs, p.title));
  const lines = said.flatMap((w, i) => (i && w.first && inside(w.startMs) ? [i] : []));
  if (!list.length) {
    // 每一句都去翻後面的字太慢：先照停頓和位置挑出前面幾十個再看內容
    const rough = lines.map((i) => spotAt(said, said[i].startMs, { title: headOf(said, i), score: 0 })).map((s) => ({ ...s, score: place(s.atMs) + quiet(s) * 2 }));
    list = dedupe(rough.sort((a, b) => b.score - a.score).slice(0, 60).map((s) => ({ ...s, score: s.score + topic(soon(s.atMs)) })), 20_000)
      .sort((a, b) => b.score - a.score)
      .slice(0, 7);
  }
  for (const i of lines) {
    let text = "";
    for (let k = i; k < said.length && said[k].line === said[i].line; k++) text += said[k].text;
    if (!SAY_BREAK.test(text) || list.some((s) => Math.abs(s.atMs - said[i].startMs) < SOON_MS)) continue;
    const s = spotAt(said, said[i].startMs, { title: headOf(said, i), score: 0 });
    list.push({ ...s, score: place(s.atMs) + 1 });
  }
  // 播放線停在別的地方也可以直接放那裡，但不搶第一個
  if (headMs > from && headMs < d.outMs - 1000 && list.every((s) => Math.abs(s.atMs - headMs) >= NEAR_MS)) {
    const low = Math.min(0, ...list.map((s) => s.score)) - 1;
    list.push(spotAt(said, sentenceNear(said, headMs), { title: "", at: "playhead", score: low }));
  }
  if (!list.length) list.push(spotAt(said, d.outMs / 2, { title: "", score: 0 }));
  return dedupe(list, 3000);
}

const OUT_MS = 160;
const IN_MS = 120;
const BREAK_IN_MS = 500;
/** 字的時間不是剛剛好，離字至少留這麼多。 */
const SAFE_MS = 30;

/** 接點左右兩段可以補多長的淡化：只用沒有字的那一小段。沒有接點就不補。 */
function roomAt(tl: Timeline, ms: number, spot: CueSpot, kind: CueKind): CueRoom {
  const list = mainOf(tl).clips;
  const k = list.findIndex((c) => Math.abs(c.startMs - ms) < 2);
  const [left, right] = [k > 0 ? list[k - 1] : undefined, k >= 0 ? list[k] : undefined];
  const fade = (id: string | undefined, max: number, free: number) => (id && Math.min(max, free - SAFE_MS) >= 20 ? { id, ms: Math.round(Math.min(max, free - SAFE_MS)) } : null);
  const quiet = spot.atMs - ms;
  // 中場的新話題是在音樂裡慢慢進來：字前面留 0.1 秒就淡入半秒，留得更少就淡短一點，第一個字才聽得清楚
  const into = kind === "break" ? fade(right?.id, BREAK_IN_MS, quiet * 5 + SAFE_MS) : fade(right?.id, IN_MS, quiet);
  return { out: fade(left?.id, OUT_MS, left ? endOf(left) - spot.endMs : 0), in: into };
}

/** 兩段講話中間的接點：本來就剪過的用原來的，沒有就切在下一句前面一點點。 */
function seamIn(tl: Timeline, spot: CueSpot): number | null {
  const list = mainOf(tl).clips;
  const hit = list.filter((c, i) => i > 0 && c.startMs >= spot.endMs - SAFE_MS && c.startMs <= spot.atMs + SAFE_MS);
  return hit.length ? hit[hit.length - 1].startMs : null;
}

/** 把配樂放到那個位置。一樣的時間軸進去、一樣的結果出來，預覽和真的放下去用同一份。 */
export function placeCue(tl: Timeline, kind: CueKind, spot: CueSpot, music: CueMusic, trackName: string): Timeline {
  if (spot.at === "start") return placeMusic(tl, kind, 0, music, { out: null, in: null }, trackName, { in: 0, out: spot.atMs });
  const seam = seamIn(tl, spot);
  const cut = seam === null ? cutAt(tl, Math.max((spot.endMs + spot.atMs) / 2, spot.atMs - 250)) : { tl, ms: seam };
  // 那裡本來就有自己留的空白：安靜只算到前一段結束，空白本身不算，不然音樂會提早蓋到前一句
  const left = mainOf(cut.tl).clips.filter((c) => c.startMs < cut.ms - 1).pop();
  const end = Math.min(cut.ms, left ? endOf(left) : 0);
  return placeMusic(cut.tl, kind, cut.ms, music, { ...roomAt(cut.tl, cut.ms, spot, kind), cut: cut.tl !== tl }, trackName, { in: end - spot.endMs, out: spot.atMs - cut.ms });
}
