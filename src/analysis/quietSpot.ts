// 最後更新：2027-01-02 14:11（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：新檔：兩個字中間最安靜的地方，搬到句子中間時從那裡切
import { quietLine } from "./pauses";
import { nearestZeroCrossMs, rmsU8ToDb, type LocalAnalysis } from "./peaks";

/** 安靜這麼久才算字跟字之間；再短的是同一個字裡面的氣口。 */
const MIN_MS = 15;
/** 離字縫每遠 100 ms，就當成大聲這麼多 dB：差不多安靜的選近的。 */
const FAR_DB = 6;

/**
 * 前一個字和後一個字中間要從哪裡切（來源毫秒）。
 *
 * 逐字稿的時間常常差一點點，照著切會吃掉半個音，所以在兩個字的中間點之間找：有安靜的地方就選離字縫最近的那一處，
 * 一路都在講話就選最小聲的那一點。不會超過字的中間點 —— 字算前面還是後面，看的是它的中間。
 * 沒有波形（還沒分析完）就照逐字稿的時間。
 */
export function quietSpot(a: LocalAnalysis | undefined, l: { startMs: number; endMs: number }, r: { startMs: number; endMs: number }): number {
  const [from, to] = [(l.startMs + l.endMs) / 2, (r.startMs + r.endMs) / 2];
  const want = Math.min(Math.max((l.endMs + r.startMs) / 2, from), to);
  if (!a) return want;
  const ms = 1000 / a.pps;
  const [lo, hi] = [Math.ceil(from / ms) + 1, Math.min(a.nBuckets, Math.floor(to / ms) - 1)];
  if (hi <= lo) return want;
  const line = quietLine(a);
  const db = (i: number) => rmsU8ToDb(a.rmsU8[i]);
  let [best, far] = [-1, Infinity];
  for (let i = lo; i < hi; i++) {
    if (db(i) >= line) continue;
    const s = i;
    while (i < hi && db(i) < line) i++;
    const [x, y] = [s * ms, i * ms];
    if (y - x < MIN_MS) continue;
    // 離兩邊的聲音都留一點，字尾的氣音才不會被切掉
    const room = Math.min(60, (y - x) / 2);
    const at = Math.min(Math.max(want, x + room), y - room);
    if (Math.abs(at - want) < far) [best, far] = [at, Math.abs(at - want)];
  }
  if (best < 0) {
    let low = Infinity;
    for (let i = lo; i < hi; i++) {
      const at = (i + 0.5) * ms;
      const loud = (db(Math.max(lo, i - 1)) + db(i) + db(Math.min(hi - 1, i + 1))) / 3 + (Math.abs(at - want) / 100) * FAR_DB;
      if (loud < low) [best, low] = [at, loud];
    }
  }
  return nearestZeroCrossMs(a, best, 5, line);
}
