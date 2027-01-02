// 最後更新：2027-01-02 14:42（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：語音模型寫出原名和佔多少空間；可以找電腦裡已經有的模型來用
// 語音辨識的模型：電腦裡有哪些、會用哪一個。
import { create } from "zustand";
import { api, type FoundModel, type SpeechModel, type SpeechModels } from "../api";
import { t } from "../i18n";
import { useSettings } from "./settings";

interface SpeechStore {
  models: SpeechModels | null;
  /** 辨識程式裝好了沒；null = 還沒查。 */
  ready: boolean | null;
  refresh: () => Promise<void>;
  /** 換一個模型。還沒下載的也可以選，按下辨識時才下載。 */
  choose: (m: SpeechModel) => Promise<void>;
  /** 改用「幫我找」找到的那一個。 */
  adopt: (m: FoundModel) => Promise<void>;
}

export const useSpeech = create<SpeechStore>((set, get) => ({
  models: null,
  ready: null,
  refresh: async () => {
    const [models, ready] = await Promise.all([api.speechModels().catch(() => null), api.speechReady().catch(() => null)]);
    set((s) => ({ models: models ?? s.models, ready }));
  },
  choose: async (m) => {
    await useSettings.getState().save(m.known ? { asr_model: m.name } : { asr_model: "folder", asr_model_dir: m.path });
    await get().refresh();
  },
  adopt: async (m) => {
    await useSettings.getState().save({ asr_model: "folder", asr_model_dir: m.path });
    await get().refresh();
  },
}));

export function activeModel(m: SpeechModels | null): SpeechModel | null {
  return m?.rows[m.active] ?? null;
}

/** 白話的名稱；沒有的照原名。 */
export const MODEL_NAME: Record<string, string> = { "large-v3-turbo": "快又準", "large-v3": "最準", small: "最快", medium: "普通" };

/** 下載完至少還要留這麼多。跟主程式（asr_models.rs 的 SPARE）同一個數字。 */
const SPARE_MB = 500;
/** 還沒下載、而且硬碟放不下：回要空出多少（MB）；放得下回 null。 */
export function needsRoom(m: SpeechModel, free: SpeechModels["free_mb"]): number | null {
  const need = m.size_mb - m.partial_mb + SPARE_MB;
  return !m.path && free != null && need > free ? need : null;
}

/** MB → 「3.1 GB」「487 MB」。 */
export function sizeText(mb: number): string {
  return mb < 1000 ? `${Math.round(mb)} MB` : `${(mb / 1000).toFixed(1)} GB`;
}

/** 一小時的錄音大約要幾分鐘：在 Mac 的 GPU 上量的，只有 medium 是照大小估的。 */
const GPU: Record<string, number> = { small: 4, medium: 8, "large-v3-turbo": 5, "large-v3": 12 };
const ESTIMATED = "medium";
/** 沒有能用的 GPU、只靠處理器跑：small 和 large-v3 在 Mac 的處理器上量過，再放寬成一般電腦；另外兩個照大小估。全部都是粗估。 */
const CPU: Record<string, number> = { small: 10, medium: 40, "large-v3-turbo": 40, "large-v3": 80 };

/** 推薦的順序：又快又準 → 最準 → 最快 → 沒有特別強的。 */
const ADVICE = ["large-v3-turbo", "large-v3", "small", "medium"];

/** 照推薦的順序排，這台電腦建議的那一個在最前面（只有處理器的電腦，建議的是最小的）；使用者自己的放最後。 */
export function byAdvice({ rows, suggested }: SpeechModels): SpeechModel[] {
  const at = (m: SpeechModel) => (m.name === suggested ? -1 : m.known ? ADVICE.indexOf(m.name) : ADVICE.length);
  return [...rows].sort((a, b) => at(a) - at(b));
}

export const HOUR_MS = 3_600_000;

/** 要辨識多久。here = 在這台電腦上量過；measured = 同類的電腦量過；rough = 粗估。 */
export interface Wait {
  ms: number;
  basis: "here" | "measured" | "rough";
}

/** 這麼長的錄音用這個模型要多久。自己的模型還沒跑過就不知道，回 null。畫面上寫的時間都從這裡來，才會一致。 */
export function waitFor(durationMs: number, model: SpeechModel | null | undefined, device: SpeechModels["device"]): Wait | null {
  if (!model || durationMs <= 0) return null;
  const rate = model.pace ?? (model.known ? (device === "cpu" ? CPU : GPU)[model.name] : undefined);
  if (!rate) return null;
  const ms = Math.max(1, Math.ceil((durationMs / HOUR_MS) * rate)) * 60_000;
  return { ms, basis: model.pace ? "here" : device === "apple" && model.name !== ESTIMATED ? "measured" : "rough" };
}

/** 「5 分鐘」「1 小時 10 分鐘」。 */
export function waitText(ms: number): string {
  const min = Math.round(ms / 60_000);
  const [h, m] = [Math.floor(min / 60), min % 60];
  if (!h) return t("{n} 分鐘", { n: m });
  return m ? t("{h} 小時 {m} 分鐘", { h, m }) : t("{h} 小時", { h });
}
