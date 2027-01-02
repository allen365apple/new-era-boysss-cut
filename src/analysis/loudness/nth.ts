// 最後更新：2027-01-02 17:43（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：新增：只要一兩個數時不整個排序
/**
 * 從小排到大會落在 p（0..1）那個位置的數。只要一兩個數，不用幾千、十幾萬個全部排好。
 * x 的順序會被打亂，不可以是空的。
 */
export function nth(x: Float64Array, p: number): number {
  const k = Math.round((x.length - 1) * p);
  let lo = 0;
  let hi = x.length - 1;
  while (lo < hi) {
    const mid = x[(lo + hi) >> 1];
    let i = lo;
    let j = hi;
    while (i <= j) {
      while (x[i] < mid) i++;
      while (x[j] > mid) j--;
      if (i <= j) {
        const t = x[i];
        x[i++] = x[j];
        x[j--] = t;
      }
    }
    if (k <= j) hi = j;
    else if (k >= i) lo = i;
    else break;
  }
  return x[k];
}
