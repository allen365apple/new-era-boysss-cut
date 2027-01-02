// 最後更新：2027-01-02 14:27（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：一鍵放的音量改成跟人聲差不多大；照成品的聲道數量
import { api, type SoundJob } from "../api";
import { AUDIO_EXTENSIONS } from "../brand";
import { t } from "../i18n";
import { useEdits } from "../store/edits";
import { useProject } from "../store/project";
import { useSound } from "../store/sound";
import { channelsOf, targetOf } from "../sound/live";
import type { CueMusic } from "../tracks/cues";
import type { CueKind } from "../tracks/model";
import { ensureLocalAnalysis } from "./waveform";
import { pickOpenFile, toast } from "../ui";

/** 比人聲小這麼多：照節目自己調過的那一集量的，音樂自己播的時候跟講話差不多大聲。 */
const UNDER_VOICE_DB: Record<CueKind, number> = { opening: 1.2, break: 0.3 };
const GAIN = { min: -30, max: 9 };
/** 量不到的時候當作一般成品音樂的大小。 */
const USUAL_LUFS = -15;

const KEY = (kind: CueKind) => `aicut:cueMusic:${kind}`;
export const cueName = (kind: CueKind): string => (kind === "opening" ? t("開頭配樂") : t("中場配樂"));

/** 自己換過的那一首；沒換過回 null。 */
export function ownMusic(kind: CueKind): string | null {
  try {
    return localStorage.getItem(KEY(kind));
  } catch {
    return null;
  }
}
export function setOwnMusic(kind: CueKind, path: string | null): void {
  try {
    if (path) localStorage.setItem(KEY(kind), path);
    else localStorage.removeItem(KEY(kind));
  } catch {
    // 存不了就這次有效
  }
}

export const pickMusic = (): Promise<string | null> => pickOpenFile([{ name: t("音訊"), extensions: AUDIO_EXTENSIONS }]);

/** 換過的 → 內建的 → 都沒有（舊的主程式）才請使用者選。ask = false 就不跳選檔視窗。 */
async function pathOf(kind: CueKind, ask: boolean): Promise<string | null> {
  const own = ownMusic(kind);
  if (own) {
    const [there] = await api.pathsExist([own]).catch(() => [true]);
    if (there) return own;
    toast.info(t("換過的音樂找不到了，先用內建的"));
    setOwnMusic(kind, null);
  }
  const built = await api.showMusic(kind).catch(() => null);
  if (built || !ask) return built;
  const path = await pickMusic();
  if (path) setOwnMusic(kind, path);
  return path;
}

const loud = new Map<string, number>();
/** 成品是單聲道的話，立體聲音樂混下來會小 3 dB 以上：要照成品的聲道數量，跟人聲比才準。 */
async function loudness(id: string, path: string, ms: number, channels: number): Promise<number> {
  const key = `${id}:${channels}`;
  const known = loud.get(key);
  if (known !== undefined) return known;
  const job: SoundJob = {
    clips: [{ path, src: 0, out: 0, len: Math.round(ms * 48), gain_db: 0, fade_in: 0, fade_out: 0, linear_in: true, linear_out: true, points: [], bed: false }],
    channels,
    sound: { params: [], level: [] },
  };
  const lufs = await api.soundMeasure(job, -16, 0, 0).then((f) => f.lufs, () => NaN);
  if (!Number.isFinite(lufs)) return USUAL_LUFS;
  loud.set(key, lufs);
  return lufs;
}

/** 這一集的人聲輸出後多大聲：總音量自動就是目標響度，手動的照量到的推。 */
function voiceLufs(mediaId: string): number {
  const spec = useEdits.getState().sounds[mediaId];
  const fit = useSound.getState().fits[mediaId];
  const voice = fit?.voice_lufs ?? fit?.lufs;
  if (spec?.gainDb == null || !fit || voice === undefined || !Number.isFinite(voice)) return targetOf();
  return voice + spec.gainDb - fit.gain_db;
}

export const musicGain = (kind: CueKind, voice: number, music: number): number => Math.round(Math.max(GAIN.min, Math.min(GAIN.max, voice - UNDER_VOICE_DB[kind] - music)) * 10) / 10;

export interface Loaded {
  music: CueMusic;
  /** 為了這次才加進專案的：取消的話要收掉。 */
  fresh: boolean;
}

/** 準備好要放的那一首（加進專案、量好音量）。使用者沒選檔、換到別的錄音了回 null。 */
export async function loadMusic(mediaId: string, kind: CueKind, ask = true): Promise<Loaded | null> {
  const path = await pathOf(kind, ask);
  const now = () => useProject.getState();
  if (!path || now().activeMediaId !== mediaId) return null;
  const had = new Set(now().media.map((m) => m.id));
  const id = await now().openMedia(path, { activate: false });
  const ms = Math.round(now().media.find((m) => m.id === id)?.probe?.duration_ms ?? 0);
  if (ms < 1000) throw new Error(t("這首太短了，換一首"));
  void ensureLocalAnalysis(id).catch(() => {}); // 挑位置的時候就看得到波形
  const lufs = await loudness(id, path, ms, channelsOf(mediaId));
  if (now().activeMediaId !== mediaId) return null;
  // 量音量的這段時間，另一個預覽取消會把同一首收掉
  if (!now().media.some((m) => m.id === id)) {
    await now().openMedia(path, { activate: false });
    if (now().activeMediaId !== mediaId) return null;
  }
  return { music: { mediaId: id, inMs: 0, outMs: ms, gainDb: musicGain(kind, voiceLufs(mediaId), lufs), name: cueName(kind) }, fresh: !had.has(id) };
}
