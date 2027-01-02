// 最後更新：2027-01-02 17:03（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：問很多個片段時，說話區間只併一次
// 有人說話時把配樂壓低：由說話的區間算出音量曲線。
export interface GainPoint {
  /** 離片段開頭幾毫秒。 */
  ms: number;
  db: number;
}

export interface Region {
  startMs: number;
  endMs: number;
}

/** 壓多少、開口前多久開始壓、講完多久回來；兩句話隔不到 merge 就不放開，音樂才不會一直起伏。 */
export const DUCK = { depthDb: -9, attackMs: 250, releaseMs: 700, mergeGapMs: 1500 };

/** 合併靠太近的區間。 */
export function mergeRegions(rs: readonly Region[], gapMs: number): Region[] {
  const out: Region[] = [];
  for (const r of rs.filter((x) => x.endMs > x.startMs).sort((a, b) => a.startMs - b.startMs)) {
    const last = out[out.length - 1];
    if (last && r.startMs - last.endMs <= gapMs) last.endMs = Math.max(last.endMs, r.endMs);
    else out.push({ ...r });
  }
  return out;
}

/** 來源時間的說話區間 → 成品時間。剪掉的部分自然不見。 */
export function voiceOut(regions: readonly Region[], keeps: readonly { srcStartMs: number; srcEndMs: number; outStartMs: number }[]): Region[] {
  const sorted = regions.slice().sort((a, b) => a.startMs - b.startMs);
  const out: Region[] = [];
  for (const k of keeps) {
    let lo = 0;
    let hi = sorted.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (sorted[mid].endMs <= k.srcStartMs) lo = mid + 1;
      else hi = mid;
    }
    for (let i = lo; i < sorted.length && sorted[i].startMs < k.srcEndMs; i++) {
      const s = Math.max(sorted[i].startMs, k.srcStartMs);
      const e = Math.min(sorted[i].endMs, k.srcEndMs);
      if (e > s) out.push({ startMs: k.outStartMs + s - k.srcStartMs, endMs: k.outStartMs + e - k.srcStartMs });
    }
  }
  return mergeRegions(out, 0);
}

/** 放在 startMs、長 lenMs 的片段，音量要怎麼走。底下沒有人說話就是空的。voice 依時間排。 */
export const planDuck = (voice: readonly Region[], startMs: number, lenMs: number, o = DUCK): GainPoint[] => ducker(voice, o)(startMs, lenMs);

/** 同一份說話區間要問很多個片段時用這個：區間只併一次。 */
export function ducker(voice: readonly Region[], o = DUCK): (startMs: number, lenMs: number) => GainPoint[] {
  const merged = mergeRegions(voice, o.mergeGapMs);
  return (startMs, lenMs) => duckAt(merged, startMs, lenMs, o);
}

function duckAt(merged: readonly Region[], startMs: number, lenMs: number, o: typeof DUCK): GainPoint[] {
  const under = merged.filter((r) => r.endMs + o.releaseMs > startMs && r.startMs - o.attackMs < startMs + lenMs);
  if (!under.length || lenMs <= 0) return [];
  // 先在整條時間軸上排好，再切出片段這一段：片段從說話中間開始時，一開頭就是壓低的
  const line: GainPoint[] = under.flatMap((r) => [
    { ms: r.startMs - o.attackMs, db: 0 },
    { ms: r.startMs, db: o.depthDb },
    { ms: r.endMs, db: o.depthDb },
    { ms: r.endMs + o.releaseMs, db: 0 },
  ]);
  const at = (ms: number) => {
    const i = line.findIndex((p) => p.ms > ms);
    if (i <= 0) return i === 0 ? line[0].db : line[line.length - 1].db;
    const [a, b] = [line[i - 1], line[i]];
    return a.db + ((b.db - a.db) * (ms - a.ms)) / (b.ms - a.ms);
  };
  const end = startMs + lenMs;
  const inside = line.filter((p) => p.ms > startMs && p.ms < end);
  return [{ ms: startMs, db: at(startMs) }, ...inside, { ms: end, db: at(end) }].map((p) => ({ ms: Math.round(p.ms - startMs), db: Math.round(p.db * 100) / 100 }));
}
