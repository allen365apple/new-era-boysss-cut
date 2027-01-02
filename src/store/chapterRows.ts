// 最後更新：2027-01-02 17:03（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：字的位置同一份逐字稿只排一次
// 章節面板、AI 看到的章節清單共用。章節記的是錄音的位置；片段搬動之後同一章會散在好幾處，
// 所以這裡從成品的頭走到尾，一段一行，沒有哪一段時間是沒人管的。只算，不碰任何 store。
import { coverage, type CutRange } from "../analysis/cuts";
import { spanOf, type ShownPart } from "../analysis/outline";
import type { Transcript } from "../analysis/types";
import { outStart, type Derived } from "../tracks/derive";
import { namedParts, type NamedPart } from "../tracks/parts";
import { SLIVER_MS, type Section } from "../tracks/sections";

/** 剪掉九成以上就當作整段不要了（頭尾可能留了一點呼吸）。 */
export const GONE = 0.9;

export interface ChapterRow {
  /** 哪一章；另外取過名字的段落（開頭精華）沒有。 */
  part?: ShownPart;
  named?: NamedPart;
  /** 清單上的時間，一行接一行。整章剪掉的是 null。 */
  at: CutRange | null;
  /** 真正屬於它的內容從哪到哪（at 會把後面的空白、配樂也算進來）。 */
  own: CutRange | null;
  /** 這一處的內容有多長：中間插進來的配樂、空白不算。時間軸的章節名條寫的也是這個。 */
  heardMs: number;
  /** 排在哪裡：內容開始的地方，整章剪掉的是它原本的地方。 */
  sort: number;
  /** 這一章散在幾處、這是第幾處（從 1 算）。 */
  nth: number;
  of: number;
}

/** 每一章在錄音的哪裡：塗了顏色的照塗的，沒塗的從上一章結束接到下一章開始。 */
function sourceOf(parts: readonly ShownPart[], t: Transcript, srcMs: number): Map<ShownPart, CutRange> {
  const list = [...parts].sort((a, b) => a.from - b.from);
  const out = new Map<ShownPart, CutRange>();
  let end = 0;
  list.forEach((p, i) => {
    const next = list[i + 1];
    const r = p.section ?? { startMs: end, endMs: next ? (next.section?.startMs ?? spanOf(t, next.from, next.to).startMs) : Math.max(srcMs, end) };
    out.set(p, { startMs: r.startMs, endMs: r.endMs });
    end = r.endMs;
  });
  return out;
}

/** 一章散出去的一小段裡沒有字、又不到這麼久：只是停頓，不算另一段。 */
const HUSH_MS = 5000;

/** 塗了顏色、但裡面一句話都沒有的那幾段：清單上不列，時間算給隔壁。 */
const QUIET = "quiet";

/** 排好的 list 裡有沒有落在 [from, to) 的。 */
function anyIn(list: Float64Array, from: number, to: number): boolean {
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid] < from) lo = mid + 1;
    else hi = mid;
  }
  return lo < list.length && list[lo] < to;
}

/** 每個字的中間點，照時間排。逐字稿換一份就是另一個物件，同一份只排一次。 */
const middles = new WeakMap<Transcript["words"], Float64Array>();
function middlesOf(words: Transcript["words"]): Float64Array {
  let m = middles.get(words);
  if (!m) middles.set(words, (m = Float64Array.from(words, (w) => (w.startMs + w.endMs) / 2).sort()));
  return m;
}

export function chapterRows(parts: readonly ShownPart[], d: Derived, t: Transcript, sections: readonly Section[] = []): ChapterRow[] {
  const src = sourceOf(parts, t, d.srcMs);
  const quiet = parts.some((p) => p.section) ? sections.filter((s) => !parts.some((p) => p.section?.id === s.id)) : [];
  const spans: [ShownPart | typeof QUIET, CutRange][] = [...src, ...quiet.map((s): [typeof QUIET, CutRange] => [QUIET, s])];
  const dead = new Set(parts.filter((p) => coverage(d.cuts, spanOf(t, p.from, p.to), true) >= GONE));
  const names = namedParts(d.tl);
  type Piece = CutRange & { who: ShownPart | NamedPart | typeof QUIET | null; ms: number; said?: boolean };
  const raw: Piece[] = names.map((n) => ({ who: n, startMs: n.startMs, endMs: n.endMs, ms: n.endMs - n.startMs }));
  // 每一段都要問「這裡面有沒有人說話」。字有好幾萬個、段落有好幾百個，排好用二分找，不能每次從頭看
  const mids = middlesOf(t.words);
  let done = 0;
  for (const k of d.keeps) {
    if (k.outEndMs <= done || names.some((n) => n.ids.includes(k.clipId))) continue;
    const from = Math.max(done, k.outStartMs);
    const edges = spans.filter(([, r]) => r.startMs < k.srcEndMs && r.endMs > k.srcStartMs).sort((a, b) => a[1].startMs - b[1].startMs);
    let at = from;
    const add = (who: Piece["who"], to: number) => {
      const src = [at, to].map((ms) => k.srcStartMs + ms - k.outStartMs);
      if (to > at) raw.push({ who, startMs: at, endMs: to, ms: to - at, said: anyIn(mids, src[0], src[1]) });
      at = Math.max(at, to);
    };
    for (const [p, r] of edges) {
      add(null, k.outStartMs + r.startMs - k.srcStartMs);
      add(p, Math.min(k.outEndMs, k.outStartMs + r.endMs - k.srcStartMs));
    }
    add(null, k.outEndMs);
    done = Math.max(done, k.outEndMs);
  }
  raw.sort((a, b) => a.startMs - b.startMs);

  // 前後相連的同一章併起來；零碎的邊角、整章剪掉剩下的一點點，算給隔壁
  const total = new Map<Piece["who"], number>();
  for (const x of raw) total.set(x.who, Math.max(total.get(x.who) ?? 0, x.endMs - x.startMs));
  const runs: Piece[] = [];
  for (const x of raw) {
    const last = runs[runs.length - 1];
    if (last?.who === x.who) {
      last.endMs = Math.max(last.endMs, x.endMs);
      last.ms += x.ms;
      last.said ||= x.said;
    } else runs.push({ ...x });
  }
  const scrap = (x: Piece) => x.who === QUIET || dead.has(x.who as ShownPart) || (x.said === false && x.endMs - x.startMs < HUSH_MS) || (x.endMs - x.startMs < SLIVER_MS && (!x.who || total.get(x.who)! >= SLIVER_MS));
  const real: Piece[] = [];
  for (const x of runs.filter((r) => !scrap(r))) {
    const last = real[real.length - 1];
    if (last?.who === x.who) {
      last.endMs = x.endMs;
      last.ms += x.ms;
    } else real.push({ ...x });
  }

  const count = new Map<Piece["who"], number>();
  const rows = real.flatMap((x, i): ChapterRow[] => {
    if (!x.who || x.who === QUIET) return [];
    const nth = (count.get(x.who) ?? 0) + 1;
    count.set(x.who, nth);
    // 到下一段開始為止都算它的：中間的空白、插進來的補錄也有人管
    const at = { startMs: i ? x.startMs : 0, endMs: real[i + 1]?.startMs ?? d.outMs };
    return [{ ...("ids" in x.who ? { named: x.who } : { part: x.who }), at, own: { startMs: x.startMs, endMs: x.endMs }, heardMs: x.ms, sort: x.startMs, nth, of: 1 }];
  });
  for (const r of rows) r.of = count.get(r.part ?? r.named!) ?? 1;
  const lost = parts.filter((p) => !count.has(p)).map((p): ChapterRow => ({ part: p, at: null, own: null, heardMs: 0, sort: outStart(d, src.get(p)!), nth: 1, of: 1 }));
  // 剪掉的留在它原本的旁邊：同一個時間的話，錄音裡在前面的排前面
  return [...rows, ...lost].sort((a, b) => a.sort - b.sort || (a.part && b.part ? a.part.from - b.part.from : 0));
}
