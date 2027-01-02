// 最後更新：2027-01-02 14:51（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：看得出整集偏小聲是不是只因為配樂
// 聲音面板的設定：降噪、壓縮器、EQ、總音量。運算在 src-tauri/sound-dsp，這裡只決定數字。
import { LUFS_OK } from "../analysis/loudness/compliance";
import { LEVEL_RANGE } from "../analysis/loudness/plan";
import { RIDE_FROM_DB, RIDE_FULL_DB } from "../analysis/loudness/ride";

export interface Band {
  hz: number;
  db: number;
  q: number;
}

export interface SoundSpec {
  denoise: {
    on: boolean;
    /** 雜音減幾 dB。 */
    db: number;
    /** 這以下的低頻切掉（Hz），0 = 不切。 */
    rumbleHz: number;
    /** 齒音 0–1。 */
    deess: number;
  };
  comp: {
    on: boolean;
    threshold: number;
    ratio: number;
    attackMs: number;
    releaseMs: number;
  };
  eq: {
    on: boolean;
    /** 低音、中低、中高、高音。頭尾是整片一起抬，中間兩個是鐘形。 */
    bands: Band[];
  };
  /** 總音量（壓縮後的補償）；null = 自動開到剛好是目標響度。 */
  gainDb: number | null;
  /** 限制器的上限（dBTP）：最後一關，瞬間的峰值不會超過這裡。 */
  ceilingDb: number;
  /** 大小聲差距：想讓說話最小聲和最大聲最多差幾 dB。0 = 不指定。 */
  rangeDb: number;
  /** 差距收到最平之後，說話小聲的地方再一個字一個字往上補，最多補幾 dB。0 = 不補；rangeDb 是 0 時沒有用。 */
  rideDb: number;
  /**
   * 大小聲差距接手壓縮器之前，壓縮器原本的樣子：回到不指定、或用不到壓縮器時照這個還原。
   * null = 沒有接手（沒設差距，或接手之後人又自己改了壓縮器）。
   */
  compWas: CompKey | null;
}

/** 大小聲差距會動到壓縮器的這三樣。 */
export type CompKey = Pick<SoundSpec["comp"], "on" | "threshold" | "ratio">;

/** 限制器預設的上限。跟 analysis/loudness/compliance.ts 的 TRUE_PEAK_DBTP 一樣。 */
export const CEILING_DB = -2;

/** [最小, 最大, 一格]。滑桿、讀檔都照這張表。 */
export const LIMITS = {
  denoise: [0, 24, 1],
  rumble: [0, 160, 5],
  deess: [0, 1, 0.05],
  threshold: [-50, 0, 0.5],
  ratio: [1, 10, 0.5],
  attack: [1, 50, 1],
  release: [50, 1000, 10],
  gain: [-24, 36, 0.1],
  ceiling: [-9, -1, 0.5],
  hz: [20, 20_000, 1],
  db: [-12, 12, 0.5],
  q: [0.3, 4, 0.1],
} as const;

/** 人聲 EQ 的起點：清掉一點悶、加一點清楚。10 kHz 不加：純說話加那裡多半只是把嘶聲和齒音帶出來。 */
export const BANDS: readonly Band[] = [
  { hz: 120, db: 0, q: 0.7 },
  { hz: 300, db: 0, q: 1 },
  { hz: 3500, db: 0, q: 0.8 },
  { hz: 10_000, db: 0, q: 0.7 },
];
const VOICE_DB = [0, -2, 2, 0];

/** 全部關著；打開哪一塊就從這些數字開始。 */
export const START: SoundSpec = {
  denoise: { on: false, db: 10, rumbleHz: 80, deess: 0 },
  comp: { on: false, threshold: -18, ratio: 3, attackMs: 10, releaseMs: 200 },
  eq: { on: false, bands: BANDS.map((b, i) => ({ ...b, db: VOICE_DB[i] })) },
  gainDb: null,
  ceilingDb: CEILING_DB,
  rangeDb: 0,
  rideDb: 0,
  compWas: null,
};

const shape = (db: readonly number[]): Band[] => BANDS.map((b, i) => ({ ...b, db: db[i] }));

/** EQ 的現成設定：名字是「聽起來哪裡不對 → 選了會變怎樣」，不用懂頻率，也不會搞不清楚是症狀還是效果。第一個（下面註解裡說的「人聲清楚」）就是打開 EQ 時的起點。 */
export const EQ_PRESETS: readonly { id: string; label: string; bands: readonly Band[] }[] = [
  { id: "voice", label: "一般 → 更清楚", bands: shape(VOICE_DB) },
  { id: "muddy", label: "太悶 → 調亮", bands: shape([-2, -4, 3, 2]) },
  { id: "harsh", label: "太尖 → 調柔", bands: [BANDS[0], BANDS[1], { hz: 4000, db: -3, q: 1 }, { hz: 10_000, db: -2, q: 0.7 }] },
  { id: "thin", label: "太薄 → 補厚", bands: shape([3, 1.5, 0, 0]) },
  { id: "phone", label: "電話、線上 → 修自然", bands: [{ hz: 120, db: 2, q: 0.7 }, { hz: 500, db: -3, q: 1.2 }, { hz: 3000, db: 0, q: 0.8 }, { hz: 10_000, db: 3, q: 0.7 }] },
  { id: "flat", label: "不調", bands: shape([0, 0, 0, 0]) },
];

/** 現在這四個點是哪一個現成設定；自己拉過的回 null。 */
export function eqPresetOf(bands: readonly Band[]): string | null {
  const same = (a: Band, b: Band | undefined) => !!b && a.hz === b.hz && a.db === b.db && a.q === b.q;
  return EQ_PRESETS.find((p) => p.bands.length === bands.length && p.bands.every((b, i) => same(b, bands[i])))?.id ?? null;
}

/** 後端聽過一遍的結果（Rust 的 sound::Heard）。 */
export interface Heard {
  floor_db: number;
  voice_db: number;
  steady_db: number;
  spread_db: number;
  /** 說話的音色：低、中低、中、中高、高五段各有多少能量（dB，只有彼此的差有意義）。舊的主程式沒有這一欄。 */
  tone_db?: number[];
}

/**
 * 一般清楚的人聲，低／中低／中高／高四段比中段（500–2000 Hz）多多少 dB。
 * 來源是公開的長時平均語音頻譜（Byrne et al. 1994，十二種語言、男女合併），照後端同樣的分段
 * （src-tauri/src/sound.rs 的 TONE_HZ）積分算出來的。
 */
export const TONE_NORMAL: readonly number[] = [-2.5, 2, -12, -15];
/** 差這麼多以內算正常：人和人、麥克風和麥克風本來就不一樣。低音那段受距離影響最大，放最寬。 */
const TONE_SLACK = [3, 2, 2, 2.5];
/** 超出的部分補回多少。不補滿：量的是整集的平均，耳朵聽到的沒有差那麼多。 */
const TONE_PULL = [0.4, 0.6, 0.5, 0.5];
/** 每個點最多比「人聲清楚」多動這麼多。 */
export const TONE_MAX_DB = 4;
/** 聽過之後每個點總共最多加到這裡：中高音 4、高音 2，再多就刺。減的不受這個限制。 */
const TONE_TOP_DB = [12, 12, 4, 2];
/** 跟一般人聲差超過這麼多就不像在說話（音樂、音效、測試音）：不照它調。 */
const TONE_SANE_DB = 18;
/** 每一段太多、太少時怎麼講。 */
const TONE_WORDS: readonly (readonly [string, string])[] = [
  ["低音偏多", "低音偏少"],
  ["偏悶", "偏薄"],
  ["中高音偏亮", "不夠清楚"],
  ["高音偏亮", "高音不足"],
];

/** 這集說話的音色跟一般人聲差多少（dB，正的是比較多）：低、中低、中高、高。沒量到回 null。 */
export function toneOff(h: Heard): number[] | null {
  const t = h.tone_db;
  if (!t || t.length !== 5 || !t.every(Number.isFinite)) return null;
  const off = TONE_NORMAL.map((want, i) => t[i < 2 ? i : i + 1] - t[2] - want);
  return off.every((v) => Math.abs(v) <= TONE_SANE_DB) ? off : null;
}

/** 聽過之後的 EQ：四個點，和它聽到了什麼（照「太多／太少」的說法，沒有就是音色正常）。 */
export interface ToneAdvice {
  bands: Band[];
  words: string[];
}

/** 從「人聲清楚」出發：比一般人聲多的那段少補（或減），少的多補。 */
export function toneAdvice(off: readonly number[]): ToneAdvice {
  const words: string[] = [];
  const bands = START.eq.bands.map((b, i) => {
    const over = Math.sign(off[i]) * Math.max(0, Math.abs(off[i]) - TONE_SLACK[i]);
    const move = clamp(round(-over * TONE_PULL[i], 0.5), [-TONE_MAX_DB, TONE_MAX_DB, 0.5]);
    if (move !== 0) words.push(TONE_WORDS[i][move < 0 ? 0 : 1]);
    return { ...b, db: Math.min(TONE_TOP_DB[i], clamp(b.db + move, LIMITS.db)) };
  });
  return { bands, words };
}

/** 兩組 EQ 的點一模一樣。 */
export const sameBands = (a: readonly Band[], b: readonly Band[]): boolean => a.length === b.length && a.every((x, i) => x.hz === b[i].hz && x.db === b[i].db && x.q === b[i].q);

const clamp = (v: number, [lo, hi]: readonly [number, number, number]) => Math.max(lo, Math.min(hi, v));
const round = (v: number, step: number) => Math.round(v / step) * step;

/** 說話跟底噪差這麼多就聽不到雜音了。 */
const CLEAN_DB = 50;
/** 段跟段之間差超過這樣，算忽大忽小。 */
const UNEVEN_DB = 7;

/** 照錄音的狀況給一組設定。 */
export function suggest(h: Heard): SoundSpec {
  const short = CLEAN_DB - (h.voice_db - h.floor_db);
  const off = toneOff(h);
  return {
    // 已經夠乾淨就是 0，只留低頻和齒音
    denoise: { on: true, db: clamp(Math.round(short), [0, 18, 1]), rumbleHz: 80, deess: 0.3 },
    // 臨界值比平穩的段落低 2 dB；忽大忽小 4:1，平穩 2:1
    comp: { on: true, threshold: clamp(round(h.steady_db - 2, 0.5), LIMITS.threshold), ratio: h.spread_db > UNEVEN_DB ? 4 : 2, attackMs: START.comp.attackMs, releaseMs: START.comp.releaseMs },
    // 有量到音色就照它調；舊的主程式沒量，照舊用「人聲清楚」
    eq: { on: true, bands: off ? toneAdvice(off).bands : START.eq.bands.map((b) => ({ ...b })) },
    gainDb: null,
    ceilingDb: CEILING_DB,
    rangeDb: 0,
    rideDb: 0,
    compWas: null,
  };
}

const RIDE_RANGE = [0, RIDE_FULL_DB, 0.1] as const;
const compKey = ({ on, threshold, ratio }: CompKey): CompKey => ({ on, threshold, ratio });

/**
 * 設大小聲差距。設了（> 0）就由它管壓縮器，先記下壓縮器原本的樣子；
 * 回到 0（不指定）把壓縮器還原成那個樣子。壓縮器該多用力另外算（withAim）。rideDb：小聲的地方再往上補多少。
 */
export function withRange(s: SoundSpec, db: number, rideDb = 0): SoundSpec {
  const rangeDb = Math.round(clamp(db, LEVEL_RANGE));
  if (rangeDb > 0) return { ...s, rangeDb, rideDb: clamp(rideDb, RIDE_RANGE), compWas: s.compWas ?? compKey(s.comp) };
  return { ...s, rangeDb: 0, rideDb: 0, comp: s.compWas ? { ...s.comp, ...s.compWas } : s.comp, compWas: null };
}

/**
 * 照算出來的結果改壓縮器。want：要它出多少力；null = 逐段平衡自己就到了，壓縮器回到原本的樣子；
 * undefined = 算不出來（還沒分析完、逐段平衡關著），不動。沒設差距、或人已經自己接手壓縮器的也不動。
 */
export function withAim(s: SoundSpec, want: Pick<CompKey, "threshold" | "ratio"> | null | undefined): SoundSpec {
  if (want === undefined || s.rangeDb <= 0 || !s.compWas) return s;
  const comp = want ? { ...s.comp, on: true, ...want } : { ...s.comp, ...s.compWas };
  return comp.on === s.comp.on && comp.threshold === s.comp.threshold && comp.ratio === s.comp.ratio ? s : { ...s, comp };
}

/** 差距最平只收到這裡（dB）：再小就死板，換氣聲和底噪也被拉上來。還要再拉，換成一個字一個字往上補。 */
export const FLATTEST_DB = 3;

/** 「小聲拉大」的範圍，每一集都一樣。拉到 12，說話最小聲的那些句子跟大聲的句子只剩差一兩 dB，再上去量起來沒有差別。 */
export const LIFT_RANGE = [0, 12, 1] as const;
/** 收緊差距最多用到這一格，至少留兩格給一個字一個字往上補。 */
const LAST_SQUEEZE = LIFT_RANGE[1] - 2;

/** 小聲拉大從哪裡起算。 */
export interface LiftBase {
  /** 不另外拉（不指定差距）時調完差幾 dB。 */
  restDb: number;
  /** 壓縮器轉到底，最平收得到差幾 dB。 */
  flatDb: number;
}

/**
 * 前幾格是收緊大小聲差距，每一格 1 dB，收到只差 FLATTEST_DB 或壓縮器轉到底為止；再上去是一個字一個字往上補。
 * 壓縮器收不動之後就換，滑桿才不會有一段拉了沒有變化。
 */
const squeezeSteps = ({ restDb, flatDb }: LiftBase): number => Math.max(0, Math.min(LAST_SQUEEZE, Math.round(restDb) - Math.max(FLATTEST_DB, Math.floor(flatDb))));

/** 存著的兩個數字 → 畫面上的「小聲拉大」幾 dB。 */
export function liftOf({ rangeDb, rideDb }: Pick<SoundSpec, "rangeDb" | "rideDb">, base: LiftBase): number {
  if (rangeDb <= 0) return 0;
  const steps = squeezeSteps(base);
  if (rideDb <= 0) return Math.max(0, Math.min(steps, Math.round(base.restDb) - rangeDb));
  const part = (rideDb - RIDE_FROM_DB) / (RIDE_FULL_DB - RIDE_FROM_DB);
  return Math.max(steps + 1, Math.min(LIFT_RANGE[1], steps + Math.round(part * (LIFT_RANGE[1] - steps))));
}

/** 反過來：拉大幾 dB → 要存的兩個數字。0 = 不指定。 */
export function levelsOfLift(liftDb: number, base: LiftBase): Pick<SoundSpec, "rangeDb" | "rideDb"> {
  const lift = Math.round(clamp(liftDb, LIFT_RANGE));
  const steps = squeezeSteps(base);
  if (lift <= 0) return { rangeDb: 0, rideDb: 0 };
  if (lift <= steps) return { rangeDb: Math.round(base.restDb) - lift, rideDb: 0 };
  const part = (lift - steps) / (LIFT_RANGE[1] - steps);
  return { rangeDb: FLATTEST_DB, rideDb: Math.round((RIDE_FROM_DB + part * (RIDE_FULL_DB - RIDE_FROM_DB)) * 10) / 10 };
}

/** 人自己改了壓縮器（開關、臨界值、比率）：大小聲差距不再管它，也沒有東西要還原了。 */
export const ownComp = (s: SoundSpec, p: Partial<SoundSpec["comp"]>): SoundSpec => ({ ...s, comp: { ...s.comp, ...p }, compWas: "on" in p || "threshold" in p || "ratio" in p ? null : s.compWas });

/** 給運算核心的一串數字，順序要跟 src-tauri/sound-dsp/src/params.rs 一樣。 */
export function packSound(s: SoundSpec): number[] {
  const { denoise: d, comp: c, eq } = s;
  return [d.on ? d.rumbleHz : 0, d.on ? d.db : 0, d.on ? d.deess : 0, c.on ? 1 : 0, c.threshold, c.ratio, c.attackMs, c.releaseMs, eq.on ? 1 : 0, ...eq.bands.flatMap((b) => [b.hz, b.db, b.q])];
}

/** 運算核心的參數個數。 */
export const PARAM_LEN = 21;

type Loose = { [k: string]: unknown };
const obj = (v: unknown): Loose => (v && typeof v === "object" && !Array.isArray(v) ? (v as Loose) : {});

interface Fitted {
  gain_db: number;
  lufs: number;
  /** 只看錄音多大聲；沒有外加的音樂音效就跟整集一樣。 */
  voice_lufs?: number;
  /** 量的時候的目標。 */
  target: number;
  /** 量的時候增益是不是自動。 */
  auto: boolean;
}

/**
 * 現在的增益、整集會多大聲。重量一次要一兩秒，動增益或換目標時先照上次量到的推算，
 * 拉桿一動數字就跟著動。gainDb 是 null 代表自動開到目標。
 */
export function outlook(gainDb: number | null, last: Fitted | undefined, target: number): { gain: number; lufs: number } {
  if (!last || !Number.isFinite(last.lufs)) return { gain: gainDb ?? last?.gain_db ?? 0, lufs: -Infinity };
  if (gainDb !== null) return { gain: gainDb, lufs: last.lufs + gainDb - last.gain_db };
  if (last.auto && last.target === target) return { gain: last.gain_db, lufs: last.lufs };
  // 對準目標的是錄音，外加的音樂音效不算；整集就跟著差一樣多
  const voice = last.voice_lufs ?? last.lufs;
  return { gain: clamp(last.gain_db + target - voice, LIMITS.gain), lufs: target + last.lufs - voice };
}

/**
 * 總音量是手動的，照這樣輸出會不會偏離目標；會的話整集是幾 LUFS（還沒量到是 null）。
 * 不會偏離、或本來就是自動的，回 false。改成自動也差不多的（例如差的是配樂）不算，按了沒有用。
 */
export function missesTarget(gainDb: number | null, last: Fitted | undefined, target: number): false | { lufs: number | null } {
  if (gainDb === null) return false;
  const { lufs } = outlook(gainDb, last, target);
  if (!Number.isFinite(lufs)) return { lufs: null };
  const auto = outlook(null, last, target).gain;
  return Math.abs(lufs - target) > LUFS_OK && Math.abs(auto - gainDb) > LUFS_OK ? { lufs } : false;
}

/** 配樂至少把整集拉低這麼多，才說是配樂的關係。 */
const MUSIC_PULL = 0.3;

/**
 * 總音量是自動、說話已經對準目標，整集比較小聲只是因為配樂：回說話是幾 LUFS，不是就回 null。
 * 短的節目配樂佔得多才看得出來，不是沒調好。
 */
export function voiceOnTarget(gainDb: number | null, last: Fitted | undefined, target: number): number | null {
  const voice = last?.voice_lufs;
  if (gainDb !== null || !last?.auto || last.target !== target || voice === undefined) return null;
  return Math.abs(voice - target) <= LUFS_OK && voice - last.lufs >= MUSIC_PULL ? voice : null;
}

/** 專案檔裡的設定：缺的補預設、離譜的夾回範圍。 */
export function readSound(v: unknown): SoundSpec | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const [d, c, e] = [obj(obj(v).denoise), obj(obj(v).comp), obj(obj(v).eq)];
  const num = (x: unknown, def: number, range: readonly [number, number, number]) => (typeof x === "number" && Number.isFinite(x) ? clamp(x, range) : def);
  const bands = Array.isArray(e.bands) ? e.bands : [];
  const gain = obj(v).gainDb;
  const was = obj(v).compWas ? obj(obj(v).compWas) : null;
  return {
    denoise: { on: d.on === true, db: num(d.db, START.denoise.db, LIMITS.denoise), rumbleHz: num(d.rumbleHz, START.denoise.rumbleHz, LIMITS.rumble), deess: num(d.deess, START.denoise.deess, LIMITS.deess) },
    comp: {
      on: c.on === true,
      threshold: num(c.threshold, START.comp.threshold, LIMITS.threshold),
      ratio: num(c.ratio, START.comp.ratio, LIMITS.ratio),
      attackMs: num(c.attackMs, START.comp.attackMs, LIMITS.attack),
      releaseMs: num(c.releaseMs, START.comp.releaseMs, LIMITS.release),
    },
    eq: { on: e.on === true, bands: START.eq.bands.map((b, i) => ({ hz: num(obj(bands[i]).hz, b.hz, LIMITS.hz), db: num(obj(bands[i]).db, b.db, LIMITS.db), q: num(obj(bands[i]).q, b.q, LIMITS.q) })) },
    gainDb: typeof gain === "number" && Number.isFinite(gain) ? clamp(gain, LIMITS.gain) : null,
    ceilingDb: num(obj(v).ceilingDb, CEILING_DB, LIMITS.ceiling),
    rangeDb: Math.round(num(obj(v).rangeDb, 0, LEVEL_RANGE)),
    rideDb: num(obj(v).rideDb, 0, RIDE_RANGE),
    compWas: was && { on: was.on === true, threshold: num(was.threshold, START.comp.threshold, LIMITS.threshold), ratio: num(was.ratio, START.comp.ratio, LIMITS.ratio) },
  };
}

/** 專案檔裡的聲音設定；只有舊版「修聲」的，搬過來。 */
export function savedSound(sound: unknown, cleanup: unknown): SoundSpec | null {
  const now = readSound(sound);
  if (now) return now;
  const c = obj(cleanup);
  const at = (k: string) => (typeof c[k] === "number" && (c[k] as number) > 0 ? (c[k] as number) : 0);
  const denoise = { on: true, db: at("denoiseDb"), rumbleHz: at("rumbleHz"), deess: at("deessAmount") };
  return denoise.db || denoise.rumbleHz || denoise.deess ? readSound({ denoise }) : null;
}
