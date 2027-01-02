// 最後更新：2027-01-02 14:20（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：新檔：兩個音檔是不是同一首（換過檔名、重新存過也認得）
import type { LocalAnalysis } from "./peaks";

const STEP_MS = 20;
/** 重新存成 MP3 前面會多一點點空白：前後錯開這麼多格以內都試。 */
const SHIFT = 10;
/** 大小聲的起伏要這麼像才算同一首。不同的歌大約 0.3～0.8。 */
const ALIKE = 0.95;
/** 長度差這麼多就不用比了。 */
export const LENGTH_MS = 1000;

/** 每 20 毫秒多大聲。 */
function envelope(a: LocalAnalysis): number[] {
  const per = Math.max(1, Math.round((STEP_MS / 1000) * a.pps));
  return Array.from({ length: Math.floor(a.nBuckets / per) }, (_, i) => {
    let sum = 0;
    for (let k = i * per; k < (i + 1) * per; k++) sum += a.rmsU8[k];
    return sum / per;
  });
}

function alike(x: readonly number[], y: readonly number[], by: number): number {
  const [from, to] = [Math.max(0, by), Math.min(x.length, y.length + by)];
  const n = to - from;
  if (n < 50) return 0;
  let [mx, my] = [0, 0];
  for (let i = from; i < to; i++) {
    mx += x[i] / n;
    my += y[i - by] / n;
  }
  let [xy, xx, yy] = [0, 0, 0];
  for (let i = from; i < to; i++) {
    const [p, q] = [x[i] - mx, y[i - by] - my];
    xy += p * q;
    xx += p * p;
    yy += q * q;
  }
  return xx && yy ? xy / Math.sqrt(xx * yy) : 0;
}

/** 比聲音本身，不看檔名；整首調大聲、調小聲也還是同一首。 */
export function sameSong(a: LocalAnalysis, b: LocalAnalysis): boolean {
  if (Math.abs(a.durationMs - b.durationMs) > LENGTH_MS) return false;
  const [x, y] = [envelope(a), envelope(b)];
  for (let by = -SHIFT; by <= SHIFT; by++) if (alike(x, y, by) >= ALIKE) return true;
  return false;
}
