// 最後更新：2027-01-02 17:43（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：響度的區塊先整理好，不用每小段重算
// BS.1770 閘門積分響度：由 100 ms momentary 視窗（400 ms 積分）近似。絕對閘 −70 LUFS、相對閘 −10 LU。

export const ABS_GATE = -70;
export const REL_GATE_LU = 10;

function pow(lufs: number): number {
  return Math.pow(10, lufs / 10);
}

/** 一格一格的 momentary，連同換算好的能量：同一份要量很多段，能量只換算一次。 */
export interface Blocks {
  level: ArrayLike<number>;
  power: Float64Array;
}

export function blocksOf(level: ArrayLike<number>): Blocks {
  const power = new Float64Array(level.length);
  for (let i = 0; i < power.length; i++) power[i] = pow(level[i]);
  return { level, power };
}

/** 第 from 格到 to 格（不含）閘門後的積分響度；沒有超過絕對閘的回 null。 */
function gated({ level, power }: Blocks, from: number, to: number): number | null {
  const over = (gate: number) => {
    let [n, sum] = [0, 0];
    for (let i = from; i < to; i++)
      if (level[i] > gate && level[i] < Infinity) {
        n++;
        sum += power[i];
      }
    return n ? 10 * Math.log10(sum / n) : null;
  };
  const all = over(ABS_GATE);
  return all === null ? null : over(Math.max(ABS_GATE, all - REL_GATE_LU));
}

/** 由一組 momentary 值算閘門後的積分響度；沒有超過絕對閘的視窗回 null。 */
export const integratedFromBlocks = (blocks: ArrayLike<number>): number | null => gated(blocksOf(blocks), 0, blocks.length);

/** [fromMs,toMs] 的積分響度（LUFS）；每 hopMs 一格。資料不足回 null。 */
export function integratedLufs(blocks: Blocks, hopMs: number, fromMs: number, toMs: number): number | null {
  if (toMs <= fromMs) return null;
  return gated(blocks, Math.max(0, Math.floor(fromMs / hopMs)), Math.min(blocks.level.length, Math.floor((toMs - 1) / hopMs) + 1));
}
