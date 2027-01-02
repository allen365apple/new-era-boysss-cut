// 最後更新：2027-01-02 14:37（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：選單多了共用的 Gemini 付費 API；用 API 金鑰時不再顯示別家的推理強度
// 選單上的模型與推理強度。
//
// ChatGPT 與 Gemini 的清單跟著帳號走，由官方程式回報（Rust 的 `ai_models`）；
// Claude 沒有列清單的指令，寫在這裡，新模型出來時加一行。
import type { AiModel, AiModels, AppSettings } from "../api";
import { isApiBackendId } from "./presets";
import { SHARED_ID, SHARED_MODEL } from "./shared";

export const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export type Effort = (typeof EFFORTS)[number];
export const EFFORT_LABEL: Record<string, string> = { low: "低", medium: "中", high: "高", xhigh: "很高", max: "最高" };

const all = (id: string, name: string, efforts: readonly string[] = EFFORTS, def = "medium"): AiModel => ({ id, name, efforts: [...efforts], default_effort: efforts.length ? def : null });

const CLAUDE: AiModel[] = [
  all("claude-opus-5-6", "Claude Opus 5.6"),
  all("claude-sonnet-5-6", "Claude Sonnet 5.6"),
  all("claude-haiku-5-5", "Claude Haiku 5.5"),
  all("claude-fable-5-2", "Claude Fable 5.2"),
  all("claude-opus-5-5", "Claude Opus 5.5"),
  all("claude-sonnet-5-5", "Claude Sonnet 5.5"),
];

/** 以前存的是簡稱（opus / sonnet / haiku）。 */
const CLAUDE_ALIAS: Record<string, string> = { opus: "claude-opus-5-6", sonnet: "claude-sonnet-5-6", haiku: "claude-haiku-5-5", fable: "claude-fable-5-2" };

/** 官方程式還沒回報清單時用的（剛裝好、還沒跑過第一次）。 */
const FALLBACK: Record<string, AiModel[]> = {
  codex: [{ ...all("gpt-6.3-astra", "GPT-6.3-Astra", EFFORTS, "low"), hears: true }, all("gpt-6.2-sol", "GPT-6.2-Sol"), all("gpt-6-luna", "GPT-6-Luna")],
  antigravity: [
    all("gemini-helium", "Gemini Helium", ["low", "medium", "high", "xhigh"]),
    { ...all("gemini-4-neon", "Gemini Neon", ["low", "medium", "high", "xhigh"]), hears: true },
    all("gemini-4-carbon", "Gemini Carbon", ["low", "medium", "high"]),
  ],
  [SHARED_ID]: [all(SHARED_MODEL, "Gemini 3.8 Flash", [])],
};

/** 同一集實測：Helium 約 40 秒、Neon 100 秒、Carbon 450 秒。 */
export const MODEL_TIP: Record<string, string> = {
  "gemini-helium": "最快，一般用這個",
  "gemini-4-neon": "想得比較久，一集約兩分鐘",
  "gemini-4-carbon": "想得最久，一集要七八分鐘",
};

export interface Choice {
  models: AiModel[];
  /** 現在用的那個；清單裡沒有時是 undefined。 */
  model: AiModel | undefined;
  effort: string | null;
}

/** 清單＋現在選了什麼。沒選過的就是官方程式自己現在的設定。 */
export function choiceOf(backend: string, s: AppSettings, live: AiModels | undefined): Choice {
  if (isApiBackendId(backend)) return { models: [], model: undefined, effort: null };
  const models = backend === "claude" ? CLAUDE : live?.models.length ? live.models : (FALLBACK[backend] ?? []);
  let id: string | null;
  let effort: string | null;
  if (backend === "claude") {
    id = CLAUDE_ALIAS[s.claude_model] ?? s.claude_model;
    effort = s.claude_effort || "medium";
  } else if (backend === "codex") {
    id = s.codex_model || live?.model || "gpt-6.2-sol";
    effort = s.codex_effort || (!s.codex_model ? live?.effort : null) || null;
  } else if (backend === SHARED_ID) {
    id = s.shared_ai_model || SHARED_MODEL;
    effort = null;
  } else {
    // agy 的模型名稱最後一段就是推理強度
    const m = /^(.*)-(low|medium|high|xhigh|max)$/.exec(s.gemini_model || "gemini-helium-medium");
    id = m?.[1] ?? s.gemini_model;
    effort = m?.[2] ?? null;
  }
  const model = models.find((m) => m.id === id);
  return { models, model, effort: effort ?? model?.default_effort ?? null };
}

/** 選了一個模型（或強度）之後要存什麼。換模型時強度跟著留下，新的模型沒有那一級才換成它的預設。 */
export function pickModel(backend: string, model: AiModel, effort: string | null): Partial<AppSettings> {
  const e = effort && model.efforts.includes(effort) ? effort : (model.default_effort ?? model.efforts[0] ?? "");
  if (backend === "claude") return { claude_model: model.id, claude_effort: e };
  if (backend === "codex") return { codex_model: model.id, codex_effort: e };
  if (backend === SHARED_ID) return { shared_ai_model: model.id };
  return { gemini_model: e ? `${model.id}-${e}` : model.id };
}

/** 給人看的「現在是哪個 AI」：哪一家・模型・推理強度。模型名字本身就帶著那一家（Claude Haiku）就不重複寫。 */
export function aiLabel(ai: string, model?: string | null, effort?: string | null): string {
  return [model?.startsWith(ai) ? null : ai, model, model ? effort : null].filter(Boolean).join("・");
}
