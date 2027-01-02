// 最後更新：2027-01-02 14:20（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：開頭、中場配樂不再提醒會蓋過人聲：自己拖進來的也認得
// 輸出前的檢查：按下輸出之前就看得出來的事。只有整集是空的才擋，其他都是「可以先聽一下」，不處理也能輸出。
import type { CutRange } from "./cuts";
import type { QcFinding } from "./audioQc";
import type { Params } from "../i18n";
import { outRuns, toOut, type Derived } from "../tracks/derive";
import { endOf, type Clip } from "../tracks/model";
import { formatMs } from "../time";

/** 可以點去聽的一處。 */
export interface Spot {
  /** 剪完之後的第幾毫秒。 */
  ms: number;
  /** 有多明顯：先列大的。 */
  size: number;
  /** 滑過去的說明（翻譯用的原文加數字）。 */
  tip?: string;
  vars?: Params;
}

export interface PreflightFinding {
  id: "empty" | "muted" | "qc-clipping" | "qc-clip-left" | "qc-jump" | "qc-dead-air" | "duck" | "qc-dc" | "no-words";
  /** true = 不能輸出。 */
  blocker?: boolean;
  title: string;
  /** 標題裡的數字。 */
  vars?: Params;
  /** 為什麼會這樣、可以怎麼辦。 */
  detail: string;
  /** 全部的位置，依時間排。聽不出來的（直流偏移）是空的。 */
  spots: Spot[];
}

/** 沒展開時先列幾處。 */
export const FIRST_SPOTS = 5;

const NONE: ReadonlySet<string> = new Set();

/** 比這短的是音效，不用變小聲。 */
const MUSIC_MS = 10_000;

/** 頭尾疊到講話的那一段，離音樂的頭尾差這麼一點還算頭尾。 */
const EDGE_MS = 50;

/** 放的樣子就是開頭、中場：至少一半是自己播，只有頭尾疊到講話。墊在講話下面的不是。 */
function onItsOwn(c: Clip, said: readonly Clip[]): boolean {
  const [from, to] = [c.startMs, endOf(c)];
  let [talk, end, ok] = [0, -Infinity, true];
  let open = -Infinity;
  const close = () => {
    if (end <= open) return;
    talk += end - open;
    ok &&= open <= from + EDGE_MS || end >= to - EDGE_MS;
  };
  for (const m of [...said].sort((a, b) => a.startMs - b.startMs)) {
    const [a, b] = [Math.max(from, m.startMs), Math.min(to, endOf(m))];
    if (b <= a) continue;
    if (a > end + EDGE_MS) {
      close();
      open = a;
    }
    end = Math.max(end, b);
  }
  close();
  return ok && talk * 2 <= to - from;
}

/** 配樂跟人聲疊在一起、那一軌又沒開「有人說話時自動變小聲」：從開始疊到的地方聽。show：節目的開頭、中場是哪幾個音檔。 */
function loudMusic(d: Derived, show: ReadonlySet<string>): (Spot & { track: string })[] {
  // 不是音效配樂的軌都是錄音（可能不只一條）：錄音不用讓開，配樂疊到任何一條都算
  const said = d.tl.tracks.flatMap((x) => (x.kind === "audio" || x.muted ? [] : x.clips.filter((c) => !c.muted)));
  return d.tl.tracks.flatMap((x) =>
    x.kind !== "audio" || x.muted || x.duck
      ? []
      : x.clips.flatMap((c) => {
          // 節目的開頭、中場本來就是要跟講話接在一起的，一鍵放的、自己拖的都不提醒
          if (c.cue || show.has(c.mediaId) || onItsOwn(c, said) || c.mediaId === d.mediaId || c.muted || c.outMs - c.inMs < MUSIC_MS) return [];
          const over = said.filter((m) => m.startMs < endOf(c) && endOf(m) > c.startMs).map((m) => Math.max(c.startMs, m.startMs));
          return over.length ? [{ ms: Math.min(...over), size: c.outMs - c.inMs, track: x.id }] : [];
        }),
  );
}

/** 該打開「有人說話時自動變小聲」的那幾軌。 */
export const loudTracks = (d: Derived, show: ReadonlySet<string> = NONE): string[] => [...new Set(loudMusic(d, show).map((s) => s.track))];

/** 要先查是不是節目配樂的那幾個音檔。 */
export const maybeShow = (d: Derived): string[] => [...new Set(d.tl.tracks.flatMap((x) => (x.kind === "audio" ? x.clips.filter((c) => !c.cue && c.mediaId !== d.mediaId && c.outMs - c.inMs >= MUSIC_MS).map((c) => c.mediaId) : [])))].sort();

const TIP: Partial<Record<QcFinding["kind"], (v: number) => Pick<Spot, "tip" | "vars">>> = {
  clipping: (v) => ({ tip: "{n} 個波峰被切平", vars: { n: Math.round(v) } }),
  clip_left: (v) => ({ tip: "修過還有 {n} 個波峰是平的", vars: { n: Math.round(v) } }),
  level_jump: (v) => ({ tip: v > 0 ? "突然變大 {db} dB" : "突然變小 {db} dB", vars: { db: Math.round(Math.abs(v)) } }),
  dead_air: (v) => ({ tip: "空白 {s} 秒", vars: { s: (v / 1000).toFixed(1) } }),
};

/** 接上之後還沒辨識的那幾段在成品的哪裡。剪掉的、range 外面的不算。 */
function wordless(d: Derived, pending: readonly CutRange[], range: CutRange | null): CutRange[] {
  const [from, to] = range ? [range.startMs, range.endMs] : [0, d.outMs];
  return pending
    .flatMap((p) => outRuns(d, p))
    .map((r) => ({ startMs: Math.max(from, r.startMs), endMs: Math.min(to, r.endMs) }))
    .filter((r) => r.endMs - r.startMs >= 1000)
    .sort((a, b) => a.startMs - b.startMs);
}

/** 還沒有逐字稿的有多長、是不是就在最後。都有了是 null。字幕和上架的文案都是照逐字稿做的，會少掉這一段。 */
export function missingWords(d: Derived, pending: readonly CutRange[], range: CutRange | null = null): { title: string; vars: Params; runs: CutRange[] } | null {
  const runs = wordless(d, pending, range);
  if (!runs.length) return null;
  const len = formatMs(runs.reduce((n, r) => n + r.endMs - r.startMs, 0), { millis: false });
  // 後面可能還有收尾的配樂：看的是錄音的最後，不是成品的最後
  const end = Math.min(range?.endMs ?? Infinity, Math.max(...d.keeps.map((k) => k.outEndMs)));
  return { title: runs.length === 1 && runs[0].endMs >= end - 500 ? "最後 {len} 還沒有逐字稿" : "有 {len} 還沒有逐字稿", vars: { len }, runs };
}

/** 體檢的一筆在成品的哪裡。 */
export const spotMs = (d: Derived, f: QcFinding): number => (f.kind === "level_jump" ? f.startMs : toOut(d, f.startMs));

/**
 * 跑一遍檢查，回傳的順序就是畫面上的順序。
 * qc 是聲音體檢的全部結果；還沒分析完是 null（「沒檢查」不等於「沒問題」，所以什麼都不說）。
 * pending 是接上之後還沒辨識的那幾段（錄音上的時間）。
 * range 是只輸出的那一段（剪完之後的時間）：外面的事跟這次輸出無關，不列。
 * show 是節目的開頭、中場是哪幾個音檔；還沒查完是 null，配樂那一項先不說。
 */
export function preflight(d: Derived, qc: readonly QcFinding[] | null, range: CutRange | null = null, pending: readonly CutRange[] = [], show: ReadonlySet<string> | null = NONE): PreflightFinding[] {
  if (d.outMs <= 0) return [{ id: "empty", blocker: true, title: "整集都剪掉了，沒有東西可以輸出", detail: "先把要留的地方放回來。", spots: [] }];

  const inside = (list: Spot[]) => list.filter((s) => !range || (s.ms >= range.startMs && s.ms < range.endMs)).sort((a, b) => a.ms - b.ms);
  const of = (kind: QcFinding["kind"]) => inside((qc ?? []).filter((f) => f.kind === kind).map((f) => ({ ms: spotMs(d, f), size: Math.abs(f.value), ...TIP[kind]?.(f.value) })));

  const out: PreflightFinding[] = [
    { id: "qc-jump", title: "忽大忽小", detail: "調過之後，前後音量還是差很多的地方。點了聽到的就是輸出的聲音。覺得不平：聲音面板把「小聲拉大」往右拉，或切出那一段調音量。", spots: of("level_jump") },
    { id: "qc-clipping", title: "可能破音", detail: "錄音當下開太大聲，波形的頂端被切平了。聽得出來再修就好。", spots: of("clipping") },
    { id: "qc-clip-left", title: "修過還是有點破", detail: "錄音時就破了，只能減輕。聽起來很刺耳的話，剪掉那一句或重錄。", spots: of("clip_left") },
    { id: "qc-dead-air", title: "很長的空白", detail: "剪完之後還有 4 秒以上沒有聲音。刻意留的就不用管。", spots: of("dead_air") },
    { id: "duck", title: "說話時配樂沒變小聲", detail: "配樂會一直維持原本的大小。聽起來會蓋過說話的話，打開那一軌左邊的「有人說話時自動變小聲」。", spots: show ? inside(loudMusic(d, show).map(({ ms, size }) => ({ ms, size }))) : [] },
  ];
  const found = out.filter((f) => f.spots.length);
  const bare = missingWords(d, pending, range);
  if (bare) found.unshift({ id: "no-words", title: bare.title, vars: bare.vars, detail: "字幕不會有這段，上架的文案也不會寫到。", spots: bare.runs.map((r) => ({ ms: r.startMs, size: r.endMs - r.startMs })) });
  if (d.tl.tracks[0].muted) found.unshift({ id: "muted", title: "主要錄音現在是靜音的", detail: "輸出的聲音不會有人聲。不是故意的話，先按時間軸左邊的喇叭打開。", spots: [] });
  // 只有這一種聽不出來，所以沒有位置
  if (qc?.some((f) => f.kind === "dc_offset")) found.push({ id: "qc-dc", title: "剪接處可能有「啪」一聲", detail: "錄音設備造成的。平常說話聽不出來，剪過的地方比較容易有。按「一鍵修」就好，聲音不會變。", spots: [] });
  return found;
}

/** 檢查過、沒有問題的那幾項叫什麼。沒查成的不算。clipsOk：破音這一項真的查完了。 */
export function cleared(findings: readonly PreflightFinding[], clipsOk: boolean): string[] {
  const has = (id: PreflightFinding["id"]) => findings.some((f) => f.id === id);
  return [
    ...(clipsOk && !has("qc-clipping") && !has("qc-clip-left") ? ["破音"] : []),
    ...(has("qc-jump") ? [] : ["忽大忽小"]),
    ...(has("qc-dead-air") ? [] : ["很長的空白"]),
  ];
}

/** 沒展開時列的那幾處：最明顯的，依時間排。 */
export function firstSpots(spots: readonly Spot[], n = FIRST_SPOTS): Spot[] {
  if (spots.length <= n) return [...spots];
  return [...spots].sort((a, b) => b.size - a.size).slice(0, n).sort((a, b) => a.ms - b.ms);
}

/** 有沒有會擋住輸出的問題。 */
export const hasBlocker = (findings: readonly PreflightFinding[]): boolean => findings.some((f) => f.blocker);
