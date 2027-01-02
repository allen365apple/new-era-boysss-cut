// 最後更新：2027-01-02 18:41（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：壓縮器該多用力，條件沒變就不重找；寫明為什麼等手停才量響度
// 聲音設定 → 播放器與後端要的數字。設定變了就重量一次響度，總音量才會一直對著目標。
import { api, errMessage, type SoundFit, type SoundJob, type SoundPlan } from "../api";
import { levelCurve, levelPlan, type LevelPlan } from "../analysis/loudness/plan";
import { aimSqueeze, comfyRange, easeOff, flattestDb, spreadDb, squeezed, type Squeeze } from "../analysis/loudness/spread";
import { mixFor, sampleMain } from "../engine/input";
import type { LocalAnalysis } from "../analysis/peaks";
import { readClips } from "../pipeline/clips";
import { useEdits } from "../store/edits";
import { useProject } from "../store/project";
import { useSound } from "../store/sound";
import { useTranscript } from "../store/transcript";
import { derivedOf } from "../tracks/current";
import type { Derived } from "../tracks/derive";
import { coreReady, loadCore, type LevelPoint, type RackSettings } from "./rack";
import { foldOf, readSides } from "./sides";
import { LIMITS, outlook, packSound, START, type LiftBase, type SoundSpec } from "./spec";

const active = () => useProject.getState().activeMediaId;
/** 沒動過聲音的節目也照輸出的樣子播：逐段平衡、對準目標響度。 */
const specOf = (id: string): SoundSpec => useEdits.getState().sounds[id] ?? START;
/** 聽原音時不限幅。 */
const OPEN = 60;
export const defaultTarget = -16;
export const targetOf = () => useProject.getState().targetLufs || defaultTarget;

/** 成品幾聲道：跟著錄音。 */
export function channelsOf(mediaId: string): number {
  const ch = useProject.getState().media.find((m) => m.id === mediaId)?.probe?.audio?.channels ?? 1;
  return Math.max(1, Math.min(2, ch));
}

interface Leveled {
  d: Derived;
  local: LocalAnalysis;
  vad: unknown;
  range: number;
  ride: number;
  curve: LevelPoint[];
  plan: LevelPlan;
  /** 每一小段補的量。 */
  db: number[];
}

let last: Leveled | null = null;
/** 逐段音量：曲線（成品時間）和前後的大小聲差距。算過的留著，拖滑桿時不用重算。 */
function leveled(mediaId: string, range?: number, ride = 0): Leveled | null {
  if (range === undefined) ({ rangeDb: range, rideDb: ride } = specOf(mediaId));
  if (range <= 0) ride = 0;
  const { byMedia, local: all } = useTranscript.getState();
  const local = all[mediaId];
  if (!local) return null;
  const d = derivedOf(mediaId);
  const vad = byMedia[mediaId]?.vad;
  if (last?.d !== d || last.local !== local || last.vad !== vad || last.range !== range || last.ride !== ride) {
    const plan = levelPlan(d.keeps, vad ?? [], local, range, ride);
    last = { d, local, vad, range, ride, curve: levelCurve(plan, d.keeps), plan, db: plan.gains.map((g) => g.gainDb) };
  }
  return last;
}

/** 估壓縮器時，每一小段的音量要加多少：補的量，扣掉分析檔合成一軌多出來的。 */
const seenBy = (mediaId: string, db: readonly number[]): readonly number[] => {
  const fold = foldOf(mediaId);
  return fold ? db.map((v) => v - fold) : db;
};

/** 逐段音量的曲線（成品時間）。range 不給就用存著的設定。 */
export const levelOf = (mediaId: string, range?: number): LevelPoint[] => leveled(mediaId, range)?.curve ?? [];

export interface Spread {
  /** 說話最小聲和最大聲原本差多少（dB）。 */
  before: number;
  /** 逐段平衡加上壓縮器之後大概差多少。 */
  after: number;
}

/** 差這麼多以內，聽起來就是平穩的。 */
const EVEN_DB = 7;
export type Evened = "even" | "better" | "same" | "worse";
/** 調完有沒有變平均。差不到 1 dB 聽不出來，算沒變。 */
export const evened = ({ before, after }: Spread): Evened => (after <= EVEN_DB ? "even" : before - after >= 1 ? "better" : after - before >= 1 ? "worse" : "same");

let squeeze: { of: Leveled; key: string; after: number } | null = null;
/** 說話最小聲和最大聲原本差多少、調完大概差多少。還沒分析完、沒人說話回 null。 */
export function spreadOf(mediaId: string): Spread | null {
  const l = leveled(mediaId);
  if (!l || l.plan.points.length < 2) return null;
  const { before, after, units, points, ride } = l.plan;
  const c = specOf(mediaId).comp;
  const works = c.on && c.ratio > 1;
  if (!works && !ride) return { before, after };
  const key = `${works}|${c.threshold}|${c.ratio}|${c.attackMs}|${c.releaseMs}|${foldOf(mediaId)}`;
  if (squeeze?.of !== l || squeeze.key !== key) {
    const cut = squeezed(units, seenBy(mediaId, l.db), l.local, works ? c : null, points, ride);
    squeeze = { of: l, key, after: spreadDb(points.map((p, i) => p.lufs + l.db[p.unit] + cut[i])) };
  }
  return { before, after: squeeze.after };
}

let rest: { d: Derived; local: LocalAnalysis; vad: unknown; key: string; base: LiftBase } | null = null;
/**
 * 不指定差距時（只有逐段平衡，加上壓縮器原本的樣子）調完差多少、壓縮器轉到底最平能到多少：「小聲拉大」從這裡起算。
 * 還沒分析完、沒人說話回 null。自己留一份，不跟 leveled 搶位置：拖拉桿時兩邊輪流問，會每一格都重算。
 */
export function liftBase(mediaId: string, s: SoundSpec = specOf(mediaId)): LiftBase | null {
  const { byMedia, local: all } = useTranscript.getState();
  const local = all[mediaId];
  if (!local) return null;
  const d = derivedOf(mediaId);
  const vad = byMedia[mediaId]?.vad;
  const c = s.compWas ? { ...s.comp, ...s.compWas } : s.comp;
  const key = `${c.on}|${c.threshold}|${c.ratio}|${c.attackMs}|${c.releaseMs}|${foldOf(mediaId)}`;
  if (rest?.d !== d || rest.local !== local || rest.vad !== vad || rest.key !== key) {
    const { units, gains, points, after } = levelPlan(d.keeps, vad ?? [], local, 0);
    if (points.length < 2) return null;
    const db = gains.map((g) => g.gainDb);
    const seen = seenBy(mediaId, db);
    const cut = c.on && c.ratio > 1 ? squeezed(units, seen, local, c, points) : null;
    const base = { restDb: cut ? spreadDb(points.map((p, i) => p.lufs + db[p.unit] + cut[i])) : after, flatDb: flattestDb(units, seen, local, points, c, LIMITS) };
    rest = { d, local, vad, key, base };
  }
  return rest.base;
}

/** 上一次找到的用力程度：跟再往上補幾 dB 無關，拉桿拉到後半段時不用每停一次就重找。 */
let aimed: { gains: LevelPlan["gains"]; local: LocalAnalysis; key: string; hard: Pick<Squeeze, "threshold" | "ratio"> | null } | null = null;
/**
 * 照設定的大小聲差距，壓縮器該多用力。null = 逐段平衡自己就到了，不用壓縮器；
 * undefined = 沒有設差距、逐段平衡關著，或還沒分析完，壓縮器不要動。s 可以給還沒存進去的設定。
 */
export function aimFor(mediaId: string, s: SoundSpec = specOf(mediaId)): Pick<Squeeze, "threshold" | "ratio"> | null | undefined {
  const l = useProject.getState().leveling && s.rangeDb > 0 ? leveled(mediaId, s.rangeDb, s.rideDb) : null;
  if (!l) return undefined;
  const key = `${s.rangeDb}|${s.comp.attackMs}|${s.comp.releaseMs}|${foldOf(mediaId)}`;
  if (aimed?.gains !== l.plan.gains || aimed.local !== l.local || aimed.key !== key)
    aimed = { gains: l.plan.gains, local: l.local, key, hard: aimSqueeze(l.plan.units, seenBy(mediaId, l.db), l.local, s.rangeDb, s.comp, LIMITS) };
  const { hard } = aimed;
  return hard && s.rideDb > 0 ? easeOff(hard, s.rideDb, LIMITS) : hard;
}

/**
 * 自動調整該把大小聲差距設成多少。s：它建議的那組設定（還沒指定差距）。0 = 不用指定，這樣已經夠平。
 * 還沒分析完、沒人說話也回 0。
 */
export function rangeFor(mediaId: string, s: SoundSpec): number {
  const l = leveled(mediaId, 0);
  if (!l || l.plan.points.length < 2) return 0;
  const { units, points, after } = l.plan;
  const c = s.comp;
  const cut = c.on && c.ratio > 1 ? squeezed(units, seenBy(mediaId, l.db), l.local, c, points) : null;
  const now = cut ? spreadDb(points.map((p, i) => p.lufs + l.db[p.unit] + cut[i])) : after;
  return comfyRange(now, (want) => {
    const w = leveled(mediaId, want);
    return (w && aimSqueeze(w.plan.units, seenBy(mediaId, w.db), w.local, want, c, LIMITS)?.ratio) ?? null;
  });
}

function planOf(mediaId: string, leveling = useProject.getState().leveling): SoundPlan {
  return { params: packSound(specOf(mediaId)), level: leveling ? levelOf(mediaId) : [] };
}

export const jobOf = (mediaId: string, sound: SoundPlan = planOf(mediaId)): SoundJob => ({ clips: sampleMain(mediaId, mixFor(mediaId)), channels: channelsOf(mediaId), sound });

// ---- 播放 ----

const noises = new Map<string, number[]>();
let changed: () => void = () => {};

function noiseOf(mediaId: string): readonly number[] {
  const path = useProject.getState().media.find((m) => m.id === mediaId)?.path;
  if (!path) return [];
  const ch = channelsOf(mediaId);
  const key = `${ch}|${path}`;
  const hit = noises.get(key);
  if (hit) return hit;
  noises.set(key, []);
  api.soundNoise(path, ch).then(
    (v) => {
      noises.set(key, v);
      changed();
    },
    // 量不到就邊播邊學，效果差一點而已；下次再試
    () => noises.delete(key),
  );
  return [];
}

/** 播放器該怎麼處理聲音；處理程式還沒載好回 null，先照原音播。 */
export function rackFor(mediaId: string): RackSettings | null {
  if (!coreReady()) return null;
  const spec = specOf(mediaId);
  const channels = channelsOf(mediaId);
  // 處理前：還是走同一條路，切換的時候才接得起來，響度計也看得到
  const { dry, asExport } = useSound.getState();
  if (dry && !asExport) return { params: [], noise: [], gainDb: 0, ceilingDb: OPEN, channels, level: [] };
  const plan = planOf(mediaId, asExport?.leveling);
  return { ...plan, noise: spec.denoise.on && spec.denoise.db > 0 ? noiseOf(mediaId) : [], gainDb: outlook(spec.gainDb, useSound.getState().fits[mediaId], targetOf()).gain, ceilingDb: spec.ceilingDb, channels };
}

// ---- 量響度 ----

let timer: ReturnType<typeof setTimeout> | undefined;
let round = 0;
/** 上次量的是哪一組，一樣就不用再量。 */
let measured = "";
/** 最近量過的幾組：按回「自動」、復原，數字馬上就是準的。 */
const known = new Map<string, SoundFit | null>();
const KEEP = 12;

/**
 * 等 wait 毫秒沒有再變才量。量一次後端要把整集的聲音讀過一遍，不能每改一下就重來；
 * 中途又改了，前一次就白量了。自己這邊要算的只有幾毫秒。
 */
export function measureSoon(wait: number): void {
  clearTimeout(timer);
  timer = setTimeout(() => void measureNow(), wait);
}

/** 不等了，現在就量；量好才回來。 */
export function measureAll(): Promise<void> {
  clearTimeout(timer);
  return measureNow();
}

/** 先把這個錄音讀好、量好底噪和左右一不一樣：聽整集之前最花時間的一步。之後同一份就不用再量。 */
export async function readNoise(mediaId: string): Promise<void> {
  const path = jobOf(mediaId).clips.find((c) => !c.bed)?.path;
  await Promise.all([path && api.soundNoise(path, channelsOf(mediaId)), readSides(mediaId)]);
}

async function measureNow(): Promise<void> {
  const id = active();
  if (!id || !useProject.getState().media.find((m) => m.id === id)?.probe) return;
  // 輸出視窗開著，聽到的是視窗裡勾的樣子，總音量也要照那個樣子量
  const job = jobOf(id, planOf(id, useSound.getState().asExport?.leveling));
  const ask = [job, targetOf(), specOf(id).gainDb, specOf(id).ceilingDb] as const;
  const key = `${id}${JSON.stringify(ask)}`;
  if (key === measured) {
    // 改了又改回來：手上的數字就是對的，還在量的那一次不要了，不然晚到會蓋掉
    round++;
    useSound.setState({ measuring: false });
    return;
  }
  const mine = ++round;
  const seen = known.get(key);
  if (seen === undefined) useSound.setState({ measuring: true });
  try {
    const fit = seen !== undefined ? seen : job.clips.length ? await api.soundMeasure(job, ask[1], ask[3], ask[2]) : null;
    known.delete(key);
    known.set(key, fit);
    if (known.size > KEEP) known.delete(known.keys().next().value!);
    if (mine !== round) return;
    measured = key;
    useSound.setState((s) => {
      const fits = { ...s.fits };
      if (fit) fits[id] = { ...fit, target: ask[1], auto: ask[2] === null };
      else delete fits[id];
      return { fits };
    });
    changed();
  } catch (e) {
    void api.clientLog(`[sound] measure: ${errMessage(e)}`).catch(() => {});
  } finally {
    if (mine === round) useSound.setState({ measuring: false });
  }
}

/** 接上設定的變化。retune 是「換一種處理，從同一個地方接著播」。 */
export function installSound(retune: () => void): () => void {
  changed = retune;
  loadCore().then(retune, (e) => useSound.setState({ broken: errMessage(e) }));
  measureSoon(0);
  const sides = () => {
    const id = active();
    if (id) void readSides(id).then(() => readClips(id));
  };
  sides();
  const uns = [
    useEdits.subscribe((s, p) => {
      const id = active();
      if (!id) return;
      if (s.sounds[id] !== p.sounds[id]) {
        // 動了設定就是想聽處理後
        if (useSound.getState().dry) useSound.setState({ dry: false });
        retune();
        measureSoon(250);
      }
      // 剪了東西整集的響度會差一點點，不急
      if (s.timelines[id] !== p.timelines[id]) measureSoon(1500);
      // 開關某一條麥克風、調它的音量，整集多大聲就變了
      if (s.stems[id] !== p.stems[id]) measureSoon(600);
    }),
    useProject.subscribe((s, p) => {
      if (s.activeMediaId !== p.activeMediaId) useSound.setState({ dry: false });
      if (s.activeMediaId !== p.activeMediaId || s.media !== p.media) {
        measureSoon(300);
        sides();
      }
      if (s.leveling !== p.leveling) retune();
      if (s.leveling !== p.leveling || s.targetLufs !== p.targetLufs) measureSoon(100);
    }),
    useTranscript.subscribe((s, p) => {
      const id = active();
      if (id && s.local[id] !== p.local[id]) {
        retune();
        measureSoon(300);
      }
    }),
    useSound.subscribe((s, p) => {
      const other = s.asExport?.leveling !== p.asExport?.leveling;
      if (s.dry !== p.dry || other) retune();
      if (other) measureSoon(0);
    }),
  ];
  return () => {
    clearTimeout(timer);
    round++;
    changed = () => {};
    uns.forEach((u) => u());
  };
}
