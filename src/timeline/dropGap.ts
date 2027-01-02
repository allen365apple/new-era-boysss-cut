// 最後更新：2027-01-02 14:11（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：新檔：拖到兩個字中間，換成要搬到成品的哪裡
// 逐字稿上的字縫 → moveTo.ts 的 Spot。只管「放在這裡是哪裡」，真正搬動一律交給 moveTo.ts。
import type { CutRange } from "../analysis/cuts";
import { quietSpot } from "../analysis/quietSpot";
import type { Sentence, Word } from "../analysis/types";
import { useTranscript } from "../store/transcript";
import { COPY_AT, originOf, shownOf } from "../transcript/copies";
import { heardAt, orderOf } from "../transcript/order";
import { derivedOf } from "../tracks/current";
import { hitOf, toOut, type Keep } from "../tracks/derive";
import type { Spot } from "./moveTo";

/** 聽得到的一個字：在成品的哪裡、從錄音的哪一段來的。 */
interface Heard {
  id: number;
  mid: number;
  k: Keep | null;
  /** 它在錄音裡是哪個字。 */
  src: Word;
}

const midOf = (w: { startMs: number; endMs: number }) => (w.startMs + w.endMs) / 2;
/** 這一段的錄音時間加多少是成品時間。 */
const shift = (k: Keep) => k.outStartMs - k.srcStartMs;

/**
 * 要搬成品的這幾塊，先把每個字在哪裡排好；拖的時候每動一下只要查。
 * 給字縫（n＝第 n 個字的前面，n+0.5＝後面），回放在那裡是哪裡；放了等於沒動的回 null。
 * 要切在哪一毫秒得看波形，放開才算。
 */
export function dropGaps(mediaId: string, runs: readonly CutRange[]): (gap: number) => (() => Spot) | null {
  const tr = useTranscript.getState().byMedia[mediaId];
  if (!tr || !runs.length) return () => null;
  const d = derivedOf(mediaId);
  const shown = shownOf(tr, d);
  const order = orderOf(shown.body, d);
  const copies = d.keeps.filter((k) => d.copies.has(k.clipId));
  const list = shown.words.flatMap((w): Heard[] => {
    if (w.id < shown.base) return heardAt(d, w) ? [{ id: w.id, mid: midOf(w) + shift(hitOf(d, midOf(w))!), k: hitOf(d, midOf(w)), src: w }] : [];
    const src = tr.words[originOf(shown, w.id)];
    if (!src) return []; // 隔開每一份用的空字
    const mid = midOf(w) - COPY_AT;
    return [{ id: w.id, mid, k: copies.find((k) => mid >= k.outStartMs && mid < k.outEndMs) ?? null, src }];
  });
  list.sort((a, b) => a.mid - b.mid || a.id - b.id);
  const nth = new Map(list.map((x, i) => [x.id, i]));
  const first = new Map<number, Sentence>(tr.sentences.map((s) => [s.wordIds[0], s]));
  const runOf = (x: Heard | undefined) => (x ? runs.findIndex((r) => x.mid >= r.startMs && x.mid < r.endMs) : -1);

  return (gap) => {
    const id = Math.floor(gap);
    let i = nth.get(id);
    if (i !== undefined) i += gap > id ? 1 : 0;
    else {
      // 剪掉的字（點開來看的）：就是接起來的那一點
      const w = shown.words[id];
      if (!w || id >= shown.base) return null;
      const at = order ? order.from[order.pos[id]] : toOut(d, w.startMs);
      i = list.findIndex((x) => x.mid >= at);
      if (i < 0) i = list.length;
    }
    const [l, r] = [list[i - 1], list[i]] as [Heard | undefined, Heard | undefined];
    const [a, b] = [runOf(l), runOf(r)];
    if (a >= 0 || b >= 0) {
      // 只有一塊：放在自己裡面、緊貼著自己都等於沒動。分成好幾塊的放在其中一塊旁邊，別塊會過來接上
      if (runs.length === 1 || a === b) return null;
      return a >= 0 ? () => runs[a].endMs : () => runs[b].startMs;
    }
    if (!l) return r ? () => "start" : null;
    if (!r) return () => "end";
    // 一句話的開頭：跟「點那一句」一模一樣，停頓和章節分界才會照同一套切
    const s = r.id < shown.base ? first.get(r.id) : undefined;
    if (s) return () => s;
    return () => {
      // 前後兩個字本來就是剪接起來的：放在接點上，不用再切一刀
      if (!l.k || !r.k || shift(l.k) !== shift(r.k)) return r.k?.outStartMs ?? Math.round((l.mid + r.mid) / 2);
      return Math.round(quietSpot(useTranscript.getState().local[mediaId], l.src, r.src) + shift(r.k));
    };
  };
}
