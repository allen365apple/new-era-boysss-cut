// 最後更新：2027-01-02 15:01（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：接錄音從頭到尾都說在接錄音，算波形寫在小字
// 做法：主要錄音的代號不變，只把底下的檔案換成接好的那一份。逐字稿、剪輯、章節、復原紀錄、對話都認代號，
// 所以都留著；復原就是把檔案換回原本那一份。接好的檔放在錄音旁邊，原本的檔都不動。
import { undoToast } from "../commands/undoToast";
import { listen } from "@tauri-apps/api/event";
import { api, errMessage, type MediaProbe, type MediaProgress, type StemPick, type StemsProgress } from "../api";
import { parseAnalysis, type LocalAnalysis } from "../analysis/peaks";
import type { NoisePrint } from "../analysis/levels";
import { transcriptKey, type Outline } from "../analysis/outline";
import { normalizeTranscript, type ServerTranscript } from "../analysis/normalize";
import type { Transcript } from "../analysis/types";
import type { CutRange } from "../analysis/cuts";
import { heardMs, seek } from "../engine/player";
import { t } from "../i18n";
import { useJournal } from "../journal/store";
import { fixPart } from "../pipeline/glossary";
import type { StoredAnalysis } from "../pipeline/persist";
import { cancelLocalAnalysis } from "../pipeline/waveform";
import { emptyReport, sanitizeEffects, sanitizeMarkers, sanitizeSections, sanitizeTimeline } from "../project/sanitize";
import { micsOf, MULTI, openMulti } from "../stems/import";
import { writePatch, type Patch, type Stem, type Stems } from "../stems/model";
import { keepable, useEdits, type Side as Extra } from "../store/edits";
import { sayFailed } from "../store/intake";
import { newJobId, useJobs } from "../store/jobs";
import { useNoisePrint } from "../store/noisePrint";
import { useOutline } from "../store/outline";
import { useProject, type MediaItem } from "../store/project";
import { usePublish } from "../store/shownotes";
import { useTranscript } from "../store/transcript";
import { trackEnd, type Timeline } from "../tracks/model";
import { toast } from "../ui";
import type { Side } from "./clues";
import { allMulti, cutPath, pieceOf, pieceOfMany, stemsOf, type Piece } from "./look";
import { cutOutline, joinEdits, joinOutlines, joinTranscripts, moveJournal, movePrint, moveTitles, partOf, sentencesIn, type Half } from "./shift";

const LABEL = "接上錄音";

// ---- 要寫出哪幾個檔 ----

interface Lane {
  /** null = 混音（主要錄音自己）。 */
  stem: Stem | null;
  first: string | null;
  second: string | null;
  /** 那一段沒有這支麥克風，是拿別的聲音墊的：要靜音。 */
  hush: ("first" | "second")[];
  channel?: number;
  /** 接上的那一份的哪一支（主要錄音沒有這一支的時候）。 */
  from?: string;
  /** 前一段已經拆好的那一份：接著它寫。 */
  base?: string;
  out: string;
}
interface Plan {
  lanes: Lane[];
  /** 從錄音機的原始檔直接拆：跟一次加進來一模一樣。 */
  raws: string[] | null;
  /** 後一段從哪裡開始。 */
  at: number;
}

const itemOf = (id: string | null | undefined): MediaItem | undefined => useProject.getState().media.find((m) => m.id === id);
const newStem = (x: Partial<Stem>, n: number): Stem => ({ id: `ch${x.channel ?? "x"}-${Date.now().toString(36)}${n}`, mediaId: null, ...x });

/** 兩邊的麥克風配對：有聲道編號的照編號，沒有的照順序。 */
function pairUp(a: readonly Stem[], b: readonly Stem[]): { mine: Stem | null; other: Stem | null }[] {
  const left = b.filter((x) => x.mediaId);
  const take = (f: (x: Stem) => boolean) => {
    const i = left.findIndex(f);
    return i < 0 ? null : left.splice(i, 1)[0];
  };
  const list = a.map((mine) => ({ mine, other: mine.channel ? take((x) => x.channel === mine.channel) : null }));
  for (const x of list) if (!x.other && !x.mine.channel && x.mine.mediaId) x.other = take((y) => !y.channel);
  return [...list, ...left.map((other) => ({ mine: null, other }))];
}

/** 檔名：跟一次加進來的一樣，頭尾兩個名字。已經有同名的就加編號，不蓋掉別人的檔。 */
async function outsOf(dir: string, base: string, lanes: readonly Pick<Lane, "stem" | "channel">[], same: ((outs: string[]) => Promise<boolean>) | null): Promise<string[]> {
  const sep = dir.includes("\\") && !dir.includes("/") ? "\\" : "/";
  for (let n = 1; ; n++) {
    const b = n > 1 ? `${base} (${n})` : base;
    const at = `${dir}${b} ${t("分軌")}${sep}${b}`;
    const outs = lanes.length === 1 ? [`${dir}${b}.wav`] : lanes.map((l, i) => (l.stem ? `${at} ${l.channel ? `${t("聲道")} ${l.channel}` : `${t("麥克風")} ${i}`}.wav` : `${at} ${t("混音")}.wav`));
    const there = await api.pathsExist(outs);
    if (!there.some(Boolean) || (same && (await same(outs.filter((_, i) => there[i]))))) return outs;
  }
}

/** 兩邊都找得到原始檔、格式一樣：可以從原始檔直接拆。 */
const fromRaws = (a: Piece, b: Piece): boolean => allMulti(a) && allMulti(b) && a.raws[0].audio!.channels === b.raws[0].audio!.channels && a.raws[0].audio!.sample_rate === b.raws[0].audio!.sample_rate && a.raws[0].audio!.codec === b.raws[0].audio!.codec;

async function planOf(a: Piece, b: Piece, side: Side, job: string): Promise<Plan | null> {
  const [first, second] = side === "after" ? [a, b] : [b, a];
  const base = `${first.names[0]}-${second.names[second.names.length - 1]}`;
  const live = (x: Piece) => x.stems.filter((s) => s.mediaId);
  // 都找得到原始檔，而且每一條都是從它拆出來的
  if (fromRaws(a, b) && live(a).length && [...a.stems, ...b.stems].every((s) => s.channel)) {
    let heard = live(b).map((s) => s.channel!);
    if (!heard.length) {
      const scan = await api.stemsScan(job, b.raws.map((x) => x.path));
      if (!scan) return null;
      heard = micsOf(scan.peak_db).filter((m) => !m.empty).map((m) => m.channel);
    }
    const mics = a.stems.map((stem) => ({ stem, channel: stem.channel!, on: !!stem.mediaId || heard.includes(stem.channel!) }));
    const more = heard.filter((c) => !a.stems.some((s) => s.channel === c)).map((channel, i) => ({ stem: newStem({ channel }, i), channel, on: true }));
    const lanes = [{ stem: null }, ...[...mics, ...more].filter((x) => x.on)];
    const raws = [...first.raws, ...second.raws];
    // 接在後面：前面那段已經拆好了，接著寫就好（在 Mac 上前面那段不會再占一次空間）
    const baseOf = (stem: Stem | null) => {
      const base = stem ? itemOf(stem.mediaId)?.path : a.path;
      return side === "after" && base ? { base } : {};
    };
    const total = first.ms + second.ms;
    // 之前一次加過同一批檔：拆出來的就是這些，直接用，不用再占一份空間
    const same = async (outs: string[]) => (await Promise.all(outs.map((p) => api.mediaProbe(p)))).every((p) => Math.abs(p.duration_ms - total) <= 3 * raws.length);
    const outs = await outsOf(a.dir, base, lanes, same);
    return { raws: raws.map((x) => x.path), at: first.ms, lanes: lanes.map((l, i) => ({ ...l, ...baseOf(l.stem), first: null, second: null, hush: [], out: outs[i] })) };
  }
  const pairs = pairUp(a.stems, b.stems).filter((x) => x.mine?.mediaId || x.other);
  const src = (s: Stem | null) => itemOf(s?.mediaId)?.path ?? null;
  const rows: Omit<Lane, "out">[] = pairs.map(({ mine, other }, i) => {
    const [x, y] = [src(mine), src(other)];
    const stem = mine ?? newStem({ ...(other?.channel ? { channel: other.channel } : {}), ...(other?.name ? { name: other.name } : {}) }, i);
    const hush: Lane["hush"] = [];
    // 整段都沒有分軌的那一份：聲音接在第一支麥克風後面，聽「各支麥克風」的時候才不會整段沒聲音
    const fill = (own: string | null, p: Piece, where: "first" | "second") => {
      if (own) return own;
      if (live(p).length || i > 0) hush.push(where);
      return p.path;
    };
    const [l, r] = side === "after" ? [fill(x, a, "first"), fill(y, b, "second")] : [fill(y, b, "first"), fill(x, a, "second")];
    return { stem, first: l, second: r, hush, ...(stem.channel ? { channel: stem.channel } : {}), ...(!mine && other ? { from: other.id } : {}) };
  });
  const lanes = [{ stem: null, first: first.path, second: second.path, hush: [] }, ...rows];
  const outs = await outsOf(a.dir, base, lanes, null);
  return { raws: null, at: first.ms, lanes: lanes.map((l, i) => ({ ...l, out: outs[i] })) };
}

const plainWav = (p: MediaProbe) => !!p.audio && p.audio.codec.startsWith("pcm_") && p.container === "wav" && p.audio.channels <= 2;
const alike = (a: MediaProbe, b: MediaProbe) => plainWav(a) && plainWav(b) && a.audio!.codec === b.audio!.codec && a.audio!.channels === b.audio!.channels && a.audio!.sample_rate === b.audio!.sample_rate;

/** 換成整件事的前一半（後一半再加 50）。 */
const halfOf = (pct: number) => Math.round(pct / 2);

/** 寫檔。回後一段實際從哪裡開始；取消回 null。 */
async function write(plan: Plan, job: string, stopped: () => boolean): Promise<number | null> {
  const pct = (v: number) => useJobs.getState().upsert({ id: job, pct: halfOf(v) });
  if (plan.raws) {
    const there = await api.pathsExist(plan.lanes.map((l) => l.out));
    const picks: StemPick[] = plan.lanes.filter((_, i) => !there[i]).map((l) => ({ channels: l.stem ? [l.channel! - 1] : [0, 1], out: l.out, ...(l.base ? { base: l.base } : {}) }));
    if (picks.length && !(await api.stemsExtract(job, plan.raws, picks))) return null;
    return plan.at;
  }
  const probes = new Map<string, MediaProbe>();
  for (const p of new Set(plan.lanes.flatMap((l) => [l.first!, l.second!]))) probes.set(p, await api.mediaProbe(p));
  // 各支麥克風跟混音可能差個幾十毫秒：短的補到一樣長，後一段才會全部對齊
  const at = Math.max(...plan.lanes.map((l) => probes.get(l.first!)!.duration_ms));
  for (const [i, l] of plan.lanes.entries()) {
    if (stopped()) return null;
    pct((i / plan.lanes.length) * 100);
    const [a, b] = [probes.get(l.first!)!, probes.get(l.second!)!];
    const gap = at - a.duration_ms;
    const ch = l.stem && l.hush.length ? 1 : Math.min(2, Math.max(a.audio?.channels ?? 1, b.audio?.channels ?? 1));
    if (gap <= 2 && alike(a, b)) {
      if (!(await api.stemsExtract(job, [l.first!, l.second!], [{ channels: Array.from({ length: a.audio!.channels }, (_, k) => k), out: l.out, base: l.first! }]))) return null;
    } else {
      await api.mergeFiles({ inputs: [{ path: l.first!, gain_db: 0 }, { path: l.second!, gain_db: 0 }], join: "gap", join_ms: gap > 2 ? gap : 0, channels: ch, out_path: l.out }, job);
    }
  }
  return stopped() ? null : at;
}

// ---- 換上去、換回來 ----

/** 還沒有逐字稿的一段（接上的那一段沒辨識過）。 */
export type Pending = CutRange;
interface Words {
  t: Transcript | null;
  main: Outline["parts"] | null;
  free: Outline["parts"] | null;
  /** 時間從這一段的開頭算。 */
  pending: Pending[];
}

/** 存得起來的：重新整理之後一樣退得回去、再接得回來。 */
interface Joined {
  side: Side;
  /** 主要錄音那一段、接上的那一段各在哪裡。 */
  mine: CutRange;
  other: CutRange;
  total: number;
  /** 接上的那一段叫什麼。 */
  title: string;
  before: MediaItem[];
  after: MediaItem[];
  /** 接上的那一段自己的逐字稿和章節。 */
  words: Words;
  /** 主要錄音原本有沒有逐字稿、章節。 */
  had: { t: boolean; main: boolean; free: boolean };
}

export const pendingOf = (mediaId: string): Pending[] => (useProject.getState().analysis[mediaId]?.pending as Pending[] | undefined) ?? [];

const move = (r: CutRange, by: number): CutRange => ({ startMs: r.startMs + by, endMs: r.endMs + by });

/** 換媒體清單裡的那幾個：代號一樣的換檔案，多的拿掉、少的放回來。別的地方還在用的留著。 */
function swapMedia(from: readonly MediaItem[], to: readonly MediaItem[], locals: ReadonlyMap<string, LocalAnalysis>): void {
  const next = new Map(to.map((m) => [m.id, m]));
  const used = new Set(Object.entries(useEdits.getState().timelines).flatMap(([id, tl]) => (from.some((m) => m.id === id) && !next.has(id) ? [] : tl.tracks.flatMap((x) => x.clips.map((c) => c.mediaId)))));
  const { media } = useProject.getState();
  const drop = new Set(from.filter((m) => !next.has(m.id) && !used.has(m.id)).map((m) => m.id));
  const list = media.filter((m) => !drop.has(m.id)).map((m) => {
    const x = next.get(m.id);
    return x ? { ...m, path: x.path, name: x.name, fingerprint: x.fingerprint, probe: x.probe } : m;
  });
  for (const m of to) {
    if (!media.some((x) => x.id === m.id)) list.push(m);
  }
  for (const m of [...from, ...to]) cancelLocalAnalysis(m.id);
  useProject.setState({ media: list, dirty: true });
  const s = useTranscript.getState();
  for (const m of [...from, ...to]) s.setLocal(m.id, locals.get(next.get(m.id)?.fingerprint ?? "") ?? null);
}

/** 換掉逐字稿、章節，連同專案裡的那一份紀錄。 */
function putWords(id: string, tr: Transcript | null, pending: Pending[], main: Outline | null, free: Outline | null): void {
  useTranscript.getState().setTranscript(id, tr);
  const o = useOutline.getState();
  o.set(id, main);
  o.setFree(id, free);
  const { pending: _was, ...rec } = (useProject.getState().analysis[id] ?? {}) as StoredAnalysis;
  useProject.getState().setAnalysis(id, tr ? { ...rec, transcript: tr, transcribedAt: rec.transcribedAt ?? new Date().toISOString(), ...(pending.length ? { pending } : {}) } : null);
  useProject.getState().updateMedia(id, { analysis: tr ? "ready" : "none", error: undefined });
}

export const validOutline = (o: Outline | undefined, tr: Transcript | null | undefined): Outline | null => (o && tr && o.transcript === transcriptKey(tr) ? o : null);

/** 一筆接檔的換上、換回。locals：這次開著的時候算好的波形，換回去不用再等。 */
function joined(id: string, j: Joined, locals: Map<string, LocalAnalysis>): Extra & { on: () => void } {
  const ahead = j.side === "before";
  // 沒有人改過的話，換回去就是原本那一份，不用重算
  let was: { t: Transcript | null; main: Outline | null; free: Outline | null; now: [Transcript | undefined, Outline | undefined, Outline | undefined] } | null = null;
  let print: NoisePrint | null = null;
  const now = () => [useTranscript.getState().byMedia[id], useOutline.getState().byMedia[id], useOutline.getState().free[id]] as [Transcript | undefined, Outline | undefined, Outline | undefined];

  const on = () => {
    const name = cutPath(itemOf(id)?.name ?? "").stem;
    swapMedia(j.before, j.after, locals);
    const [tr, o, f] = now();
    const [main, free] = [validOutline(o, tr), validOutline(f, tr)];
    j.had = { t: !!tr, main: !!main, free: !!free };
    const pend = pendingOf(id).map((r) => move(r, j.mine.startMs));
    const two = [
      { t: tr ?? null, at: j.mine.startMs, title: name, main: main?.parts ?? null, free: free?.parts ?? null },
      { t: j.words.t, at: j.other.startMs, title: j.title, main: j.words.main, free: j.words.free },
    ];
    if (ahead) two.reverse();
    const both = joinTranscripts(two.flatMap((x) => (x.t ? [{ t: x.t, at: x.at }] : [])), j.total);
    const holes = both ? [...(tr ? pend : [j.mine]), ...(j.words.t ? j.words.pending.map((r) => move(r, j.other.startMs)) : [j.other])].sort((a, b) => a.startMs - b.startMs) : [];
    const sections = useEdits.getState().sections[id] ?? [];
    const weave = (k: "main" | "free", mine: Outline | null) =>
      both && joinOutlines(two.map((x) => ({ parts: x[k], n: x.t?.sentences.length ?? 0, title: x.title })), both, sections, { madeAt: mine?.madeAt ?? new Date().toISOString(), ...(mine?.basis ? { basis: mine.basis } : {}) }, k === "main");
    putWords(id, both, holes, weave("main", main) || null, weave("free", free) || null);
    was = { t: tr ?? null, main, free, now: now() };
    if (!ahead) return;
    shiftNotes(j.mine.startMs, j.words.t?.sentences.length ?? 0);
  };
  /** 剪輯紀錄、噪音樣本、上架台改過的章節名字。 */
  const shiftNotes = (by: number, lines: number) => {
    const journal = useJournal.getState().byMedia[id];
    if (journal) useJournal.getState().load(id, moveJournal(journal, by));
    const p = useNoisePrint.getState().byMedia[id] ?? null;
    if (by > 0) print = p;
    const back = p && movePrint(p, by);
    // 樣本是接上之後才在前面那一段選的：換回去就用原本那個
    useNoisePrint.getState().load(id, back && back.startMs >= 0 ? back : print);
    const desk = usePublish.getState().byMedia[id];
    if (desk && Object.keys(desk.chapterTitles).length) usePublish.setState((s) => ({ byMedia: { ...s.byMedia, [id]: { ...desk, chapterTitles: moveTitles(desk.chapterTitles, lines) } } }));
  };
  const off = () => {
    const [tr, o, f] = now();
    const same = was && was.now[0] === tr && was.now[1] === o && was.now[2] === f;
    const pend = pendingOf(id);
    const inside = (r: CutRange) => pend.filter((p) => p.startMs >= r.startMs && p.endMs <= r.endMs).map((p) => move(p, -r.startMs));
    const lines = tr ? sentencesIn(tr, j.other)[1] - sentencesIn(tr, j.other)[0] : 0;
    const take = (r: CutRange, x: Outline | undefined, has: boolean) => {
      const good = has ? validOutline(x, tr) : null;
      return good ? cutOutline(good.parts, ...sentencesIn(tr!, r)) : null;
    };
    // 接上之後才改的錯字、才辨識好的那一段，再接一次還在
    if (!same && tr) j.words = { t: partOf(tr, j.other), main: take(j.other, o, true), free: take(j.other, f, true), pending: inside(j.other) };
    const mine = same ? was!.t : tr && j.had.t ? partOf(tr, j.mine) : null;
    const back = (x: Outline | undefined, has: boolean, first: Outline | null | undefined): Outline | null => {
      if (same) return first ?? null;
      if (!mine) return null;
      const parts = take(j.mine, x, has);
      return parts?.length ? joinOutlines([{ parts, n: mine.sentences.length, title: "" }], mine, useEdits.getState().sections[id] ?? [], { madeAt: x!.madeAt, ...(x!.basis ? { basis: x!.basis } : {}) }, true) : null;
    };
    swapMedia(j.after, j.before, locals);
    putWords(id, mine, mine ? inside(j.mine) : [], back(o, j.had.main, was?.main), back(f, j.had.free, was?.free));
    if (ahead) shiftNotes(-j.mine.startMs, -lines);
  };
  return { on, rebased: true, undo: off, redo: on, keep: () => ({ kind: "take", data: { ...j } }) };
}
keepable<Joined>("take", (id, j) => joined(id, { ...j }, new Map()));

// ---- 接上的那一份原本有什麼 ----

const validTranscript = (x: unknown): Transcript | null => (x && typeof x === "object" && Array.isArray((x as Transcript).words) && Array.isArray((x as Transcript).sentences) ? (x as Transcript) : null);

/** 接上的那一份自己剪過、有逐字稿的話一起帶過來。沒當過主要錄音的，剪輯還在專案檔的紀錄裡，沒有讀進來。 */
async function ownWork(b: Piece): Promise<{ half: Pick<Half, "timeline" | "effects" | "markers" | "sections">; words: Words; stems: Stems | null }> {
  const e = useEdits.getState();
  const rec = (b.id ? useProject.getState().analysis[b.id] : undefined) as StoredAnalysis | undefined;
  const r = emptyReport();
  const loaded = !!b.id && b.id in e.effects;
  const half = loaded
    ? { timeline: e.timelines[b.id!] ?? null, effects: e.effects[b.id!] ?? [], markers: e.markers[b.id!] ?? [], sections: e.sections[b.id!] ?? [] }
    : { timeline: sanitizeTimeline(rec?.timeline, r) ?? null, effects: sanitizeEffects(rec?.effects, r), markers: sanitizeMarkers(rec?.markers, r), sections: sanitizeSections(rec?.sections, r) };
  // 整段剪光了才拿來接：要的是那段錄音，不是一片空的
  if (half.timeline?.tracks.every((x) => !x.clips.length)) half.timeline = null;
  let tr = (b.id && useTranscript.getState().byMedia[b.id]) || validTranscript(rec?.transcript);
  const o = useOutline.getState();
  const [main, free] = [validOutline((b.id && o.byMedia[b.id]) || rec?.outline, tr), validOutline((b.id && o.free[b.id]) || rec?.outlineFree, tr)];
  // 這個檔在這台電腦上辨識過：直接拿來用
  if (!tr) {
    const old = (await api.mediaCacheReadTranscript(b.probe.fingerprint).catch(() => null)) as ServerTranscript | null;
    if (old && Array.isArray(old.segments) && b.raws.length < 2) tr = fixPart(normalizeTranscript(old));
  }
  return { half, words: { t: tr, main: main?.parts ?? null, free: free?.parts ?? null, pending: (rec?.pending as Pending[] | undefined) ?? [] }, stems: b.id ? stemsOf(b.id) : null };
}

// ---- 接起來 ----

const moved = (list: readonly Patch[] | undefined, by: number): Patch[] => (list ?? []).map((p) => ({ ...p, startMs: p.startMs + by, endMs: p.endMs + by }));

function joinStems(a: Stems | null, b: Stems | null, plan: Plan, media: readonly (string | null)[], mine: CutRange, other: CutRange, side: Side): Stems | null {
  if (plan.lanes.length === 1) return a;
  const mics = new Map((b?.list ?? []).map((x) => [x.id, x]));
  const pairs = new Map(pairUp(a?.list ?? [], b?.list ?? []).flatMap((p) => (p.mine && p.other ? [[p.mine.id, p.other]] : [])));
  // 現在聽的是各支麥克風（混音關著）的話，新多出來的也要聽得到
  const quiet = !a?.mix?.muted;
  const list = plan.lanes.flatMap((l, i): Stem[] => {
    if (!l.stem) return [];
    const had = a?.list.some((x) => x.id === l.stem!.id);
    const from = had ? pairs.get(l.stem.id) : ((l.from && mics.get(l.from)) || [...mics.values()].find((x) => x.channel && x.channel === l.channel));
    let patches = [...moved(had ? l.stem.patches : undefined, mine.startMs), ...moved(from?.patches, other.startMs)].sort((x, y) => x.startMs - y.startMs);
    for (const h of l.hush) patches = writePatch(patches, (h === "first") === (side === "after") ? mine : other, null);
    const { patches: _was, ...rest } = l.stem;
    return [{ ...rest, mediaId: media[i], ...(had || !quiet ? {} : { muted: true }), ...(patches.length ? { patches } : {}) }];
  });
  // 空的聲道沒有檔案，原樣留著
  const empty = (a?.list ?? []).filter((x) => !list.some((y) => y.id === x.id));
  const mix = [...moved(a?.mix?.patches, mine.startMs), ...moved(b?.mix?.patches, other.startMs)].sort((x, y) => x.startMs - y.startMs);
  const { patches: _old, ...keep } = a?.mix ?? {};
  const top = { ...keep, ...(mix.length ? { patches: mix } : {}) };
  return { ...(Object.keys(top).length ? { mix: top } : {}), list: [...list, ...empty] };
}

/** 接上的那一份之前放在錄音區的片段：內容已經在主要錄音裡了，再留著就會聽到兩次。 */
const without = (tl: Timeline | null, id: string | null): Timeline | null =>
  tl && id && tl.tracks.some((x) => x.kind === "voice" && x.clips.some((c) => c.mediaId === id)) ? { ...tl, tracks: tl.tracks.map((x) => (x.kind === "voice" ? { ...x, clips: x.clips.filter((c) => c.mediaId !== id) } : x)) } : tl;

class Gone extends Error {}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function run(mainId: string, source: Source, side: Side, say: (n: number) => string): Promise<boolean> {
  const jobs = useJobs.getState();
  const job = newJobId();
  let stop = false;
  let done = false;
  /** 開始寫檔了。之前在聽哪幾個聲道有聲音，那個進度不算，不然數字會走到一半又退回來。 */
  let writing = false;
  const canceled = () => stop;
  const title = side === "after" ? t("正在接上下一段錄音") : t("正在接上前一段錄音");
  jobs.upsert({ id: job, kind: "merge", mediaId: mainId, step: title, pct: null, status: "running", cancel: () => ((stop = true), void api.mediaCancel(job).catch(() => {})) });
  const unlisten = await listen<StemsProgress>("stems-progress", (ev) => {
    if (ev.payload.job_id === job && writing) useJobs.getState().upsert({ id: job, pct: halfOf(ev.payload.pct) });
  });
  // 長的錄音算波形跟寫檔差不多久：寫檔是前一半，波形是後一半，數字一路走到底
  const unlistenWave = await listen<MediaProgress>("media-progress", (ev) => {
    if (ev.payload.job_id === job) useJobs.getState().upsert({ id: job, pct: 50 + halfOf(ev.payload.pct) });
  });
  try {
    // 辨識到一半的先等它：辨識完的逐字稿是照原本那個檔的時間
    const main = async (): Promise<MediaItem> => {
      for (;;) {
        const m = itemOf(mainId);
        if (!m) throw new Gone();
        if (m.analysis !== "analyzing" || stop) return m;
        useJobs.getState().upsert({ id: job, step: t("等聽寫完就接上") });
        await wait(300);
      }
    };
    const was = await main();
    const a = await pieceOf(was.path, mainId);
    let b = "id" in source ? await pieceOf(itemOf(source.id)?.path ?? "", source.id) : await pieceOfMany(source.paths);
    // 還沒拆的多聲道檔，又不能跟主要錄音一起從原始檔拆：先把整批拆成一份混音和各支麥克風，不然只接得到第一個檔
    if ("paths" in source && !stop && (b.probe.audio?.channels ?? 0) >= MULTI && !(fromRaws(a, b) && a.stems.some((s) => s.mediaId) && a.stems.every((s) => s.channel))) {
      const id = await openMulti(source.paths, false);
      if (!id) return false;
      b = await pieceOf(itemOf(id)?.path ?? "", id);
    }
    const plan = stop ? null : await planOf(a, b, side, job);
    writing = true;
    useJobs.getState().upsert({ id: job, step: title });
    const at = plan && !stop ? await write(plan, job, canceled) : null;
    if (!plan || at === null || stop) return false;
    const probes = await Promise.all(plan.lanes.map((l) => api.mediaProbe(l.out)));
    const mix = probes[0];
    const total = mix.duration_ms;
    // 算波形是接錄音的後半段：標題不換，不然看起來像沒在接
    useJobs.getState().upsert({ id: job, detail: t("正在畫出聲音的波形"), pct: 50 });
    // 波形先算好再換上，時間軸才不會先空一陣子
    const local = parseAnalysis(await api.mediaAnalyzeLocal(job, mix.path, mix.fingerprint, total));
    const own = await ownWork(b);
    const item = await main();
    if (stop) return false;
    // 等的時候又換了一份（接了別的、復原了）：這一份接的是舊的，不能用
    const e = useEdits.getState();
    if (item.path !== was.path || plan.lanes.some((l) => l.stem?.mediaId && !e.stems[mainId]?.list.some((x) => x.id === l.stem!.id))) throw new Gone();

    const mine: CutRange = side === "after" ? { startMs: 0, endMs: a.ms } : { startMs: at, endMs: total };
    const other: CutRange = side === "after" ? { startMs: at, endMs: total } : { startMs: 0, endMs: b.ms };
    const { media } = useProject.getState();
    const nameOf = (p: string) => p.split(/[\\/]/).pop() ?? p;
    const ids = new Set(media.map((m) => m.id));
    const after = plan.lanes.map((l, i): MediaItem => {
      const [probe, had] = [probes[i], l.stem ? itemOf(l.stem.mediaId) : item];
      const file = { path: probe.path, name: nameOf(probe.path), fingerprint: probe.fingerprint, probe };
      if (had) return { ...had, ...file };
      let id = probe.fingerprint.slice(0, 16);
      while (ids.has(id)) id += "x";
      ids.add(id);
      return { id, ...file, analysis: "none" };
    });
    const taken = new Set([mainId, ...a.stems.map((s) => s.mediaId), ...(b.id ? [b.id, ...b.stems.map((s) => s.mediaId)] : [])]);
    const keep = new Set(after.map((m) => m.id));
    const stemsNow = e.stems[mainId] ?? null;
    const half = { timeline: without(e.timelines[mainId] ?? null, b.id), effects: e.effects[mainId] ?? [], markers: e.markers[mainId] ?? [], sections: e.sections[mainId] ?? [], id: mainId, at: mine.startMs, endMs: mine.endMs };
    const added: Half = { ...own.half, id: b.id ?? "", at: other.startMs, endMs: other.endMs };
    const next = { ...joinEdits(mainId, side === "after" ? half : added, side === "after" ? added : half, half), stems: joinStems(stemsNow, own.stems, plan, after.map((m) => m.id), mine, other, side) };

    const locals = new Map<string, LocalAnalysis>([[mix.fingerprint, local]]);
    for (const m of media) {
      const x = useTranscript.getState().local[m.id];
      if (x) locals.set(m.fingerprint, x);
    }
    const sideOf = joined(mainId, { side, mine, other, total, title: b.names.length > 1 ? `${b.names[0]}-${b.names[b.names.length - 1]}` : b.names[0], before: media.filter((m) => taken.has(m.id) || keep.has(m.id)), after, words: own.words, had: { t: false, main: false, free: false } }, locals);
    const heard = heardMs();
    const shift = side === "before" ? trackEnd({ clips: next.timeline?.tracks[0].clips ?? [] }) - (half.timeline ? trackEnd(half.timeline.tracks[0]) : a.ms) : 0;
    // 先換剪輯再換檔案，跟復原、重做走的順序一樣：章節要照平移好的顏色去對
    if (!useEdits.getState().commit(mainId, LABEL, next, false, undefined, sideOf)) useEdits.getState().note(mainId, LABEL, sideOf);
    sideOf.on();
    done = true;
    if (useProject.getState().activeMediaId === mainId) seek(side === "before" ? heard + (next.timeline ? shift : at) : heard);
    sayJoined(say(a.names.length + b.names.length));
    return true;
  } catch (err) {
    if (err instanceof Gone) toast.info(t("主要錄音換過了，這次先不接"));
    else if (!stop) sayFailed(t("沒接成：{why}", { why: errMessage(err) }));
    return false;
  } finally {
    unlisten();
    unlistenWave();
    // 沒接上：這次新寫的檔沒有人用，不要留在錄音旁邊占空間
    await api.jobSettle(job, done).catch(() => {});
    useJobs.getState().remove(job);
  }
}

/** 說一聲接好了，按一下就退回去。之後又做了別的事，那顆就不能亂退。 */
function sayJoined(text: string): void {
  const { past } = useEdits.getState();
  const mine = past[past.length - 1];
  if (mine) undoToast(text, mine);
}

/** 已經在專案裡的，或還沒加進來的檔（好幾個要是同一台錄音機的多聲道檔，照順序）。 */
export type Source = { id: string } | { paths: readonly string[] };

let queue: Promise<unknown> = Promise.resolve();
/** 把一份錄音接在主要錄音的後面或前面。一次接一份，後來的排隊。 */
export function join(mainId: string, source: Source, side: Side, say: (n: number) => string = () => t("已經接起來")): Promise<boolean> {
  const mine = queue.then(() => run(mainId, source, side, say));
  queue = mine.catch(() => {});
  return mine;
}
/** 前面排著的都接完了。之後再猜，才是跟接好的那一份比。 */
export const settled = (): Promise<unknown> => queue;
