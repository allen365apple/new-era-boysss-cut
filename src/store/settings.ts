// 最後更新：2027-01-02 14:37（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：多一種 AI：共用的 Gemini 付費 API
import { create } from "zustand";
import { setFillerRules } from "../analysis/lexicon";
import { api, errMessage, type AiModels, type AppPaths, type AppSettings, type ClaudeStatus, type FfmpegStatus, type LlmStatus, type SharedAi } from "../api";
import { isApiBackendId, LLM_BACKENDS } from "../llm/presets";
import { t } from "../i18n";
import { toast } from "../ui";
import { SHARED_ID, SHARED_MODEL, SHARED_NAME } from "../llm/shared";

export const DEFAULT_SETTINGS: AppSettings = {
  ffmpeg_path: null,
  claude_model: "sonnet",
  claude_effort: "medium",
  codex_model: "",
  codex_effort: "",
  gemini_model: "",
  agent_backend: "claude",
  llm_anthropic_base_url: "https://api.anthropic.com",
  llm_anthropic_model: "claude-sonnet-5",
  llm_openai_base_url: "https://api.openai.com/v1",
  llm_openai_model: "",
  shared_ai_model: "",
  assistant_skills: [],
  assistant_skills_on: [],
  // 新安裝預設走本機辨識：ttls 是作者自架的伺服器，新使用者拿不到金鑰
  prompt_overrides: {},
  filler_rules: {},
  export_presets: [],
  project_templates: [],
  filler_observations: [],
  filler_dismissed: [],
  ai_open_tools: false,
  claude_review_model: "haiku",
  judge_roles: "editor+reviewer",
  default_aggressiveness: 50,
  target_lufs: -16,
  output_dir: null,
  lang: "zh-TW",
  judge_enabled: true,
  asr_language: "zh",
  asr_model: "auto",
  asr_model_dir: null,
  hotwords: "",
  corrections: "",
  recent_projects: [],
};

interface SettingsStore {
  s: AppSettings;
  loaded: boolean;
  ffmpeg: FfmpegStatus | null;
  claude: ClaudeStatus | null;
  /** codex 與 agy：選了它、或打開選單時才探（每探一次就是開一個 process）。 */
  codex: ClaudeStatus | null;
  agy: ClaudeStatus | null;
  /** HTTP AI 後端的狀態（key = "anthropic-api" / "openai-api"）。不開 process，隨時可重探。 */
  llm: Record<string, LlmStatus>;
  /** 共用的 Gemini 付費 API：能不能用、還剩多少。 */
  shared: SharedAi | null;
  /** 各家能用的模型（ChatGPT、Gemini）。打開選單時才問。 */
  models: Record<string, AiModels>;
  /** 正在幫忙安裝或登入哪一家。選單關掉也會繼續。 */
  setup: { backend: string; step: "install" | "login" } | null;
  setupError: { backend: string; text: string } | null;
  paths: AppPaths | null;
  probing: boolean;
  load: () => Promise<void>;
  save: (patch: Partial<AppSettings>) => Promise<void>;
  probeAll: () => Promise<void>;
  probeCodex: () => Promise<void>;
  probeAgy: () => Promise<void>;
  /** 四種都重查一次（打開選單時）。 */
  probeAi: () => Promise<void>;
  /** 還沒裝就先裝，再打開瀏覽器登入。 */
  connectAi: (backend: string) => Promise<void>;
  /** 重探一個 HTTP 後端（改完 Base URL / 金鑰 / 模型之後呼叫）。 */
  probeLlm: (kind: string) => Promise<void>;
  probeShared: () => Promise<void>;
  setShared: (st: SharedAi) => void;
}

export const useSettings = create<SettingsStore>((set, get) => ({
  s: DEFAULT_SETTINGS,
  loaded: false,
  ffmpeg: null,
  ttls: null,
  key: null,
  claude: null,
  codex: null,
  agy: null,
  llm: {},
  shared: null,
  models: {},
  setup: null,
  setupError: null,
  paths: null,
  probing: false,
  load: async () => {
    try {
      const s = await api.settingsGet();
      set({ s: { ...DEFAULT_SETTINGS, ...s }, loaded: true });
      // 提示詞與贅字詞表都是單向推進去的（那兩支是純函式，不反向讀設定）
      setFillerRules(s.filler_rules);
    } catch {
      set({ loaded: true });
    }
    try {
      set({ paths: await api.appPaths() });
    } catch {
      /* 非 Tauri 環境（vite preview）略過 */
    }
    void get().probeAll();
  },
  save: async (patch) => {
    const next = { ...get().s, ...patch };
    set({ s: next }); // 樂觀更新，UI 立即反映
    try {
      const saved = await api.settingsSet(next);
      set({ s: { ...DEFAULT_SETTINGS, ...saved } });
      setFillerRules(saved.filler_rules);
    } catch {
      /* 寫檔失敗保留記憶體中的值；呼叫端可再試 */
    }
  },
  probeAll: async () => {
    if (get().probing) return;
    set({ probing: true });
    const [ffmpeg, claude] = await Promise.all([api.ffmpegDetect().catch(() => null), api.claudeDetect().catch(() => null)]);
    set({ ffmpeg, claude, probing: false });
    const backend = get().s.agent_backend || "claude";
    if (backend === "codex") void get().probeCodex();
    if (backend === "antigravity") void get().probeAgy();
    if (isApiBackendId(backend)) void get().probeLlm(backend);
    if (backend === SHARED_ID) void get().probeShared();
  },
  probeCodex: async () => {
    set({ codex: await api.codexDetect().catch(() => null) });
  },
  probeAgy: async () => {
    set({ agy: await api.agyDetect().catch(() => null) });
  },
  probeAi: async () => {
    const claude = api.claudeDetect().then((c) => set({ claude: c })).catch(() => {});
    const models = ["codex", "antigravity"].map(async (b) => {
      const m = await api.aiModels(b).catch(() => null);
      if (m?.models.length) set({ models: { ...get().models, [b]: m } });
    });
    await Promise.all([claude, get().probeCodex(), get().probeAgy(), get().probeShared(), ...models, ...LLM_BACKENDS.map((b) => get().probeLlm(b))]);
  },
  connectAi: async (backend) => {
    if (get().setup) return;
    set({ setupError: null });
    try {
      if (aiState(backend, get()) === "missing") {
        set({ setup: { backend, step: "install" } });
        await api.aiInstall(backend);
        await get().probeAi();
      }
      if (aiState(backend, get()) !== "ready") {
        set({ setup: { backend, step: "login" } });
        await api.aiLogin(backend);
      }
    } catch (e) {
      // 自己按取消的不用再告訴他一次
      if ((e as { kind?: string }).kind !== "canceled") set({ setupError: { backend, text: errMessage(e) } });
    }
    set({ setup: null });
    await get().probeAi();
  },
  probeLlm: async (kind) => {
    const st = await api.llmStatus(kind).catch(() => null);
    if (st) set({ llm: { ...get().llm, [kind]: st } });
  },
  probeShared: async () => {
    const st = await api.sharedAiStatus().catch(() => null);
    if (st) get().setShared(st);
  },
  setShared: (st) => {
    const { shared: was, s } = get();
    if (st.room?.near && !st.room.spent && s.agent_backend === SHARED_ID && !was?.room?.near) toast.info(t("這個 API 這個月只剩 NT${left}，用完就會停。有自己的訂閱的話先換過去。", { left: st.room.left_twd }));
    const models = st.room?.models.map((m) => ({ ...m, efforts: [], default_effort: null }));
    set({ shared: st, ...(models?.length ? { models: { ...get().models, [SHARED_ID]: { models, model: null, effort: null } } } : {}) });
  },
}));

/** `blocked`：接好了，但現在不能用（額度用完、連不上、停用）。 */
export type AiState = "ready" | "login" | "missing" | "unset" | "checking" | "blocked";

/** 這個 AI 現在能不能用。 */
export function aiState(backend: string, st: Pick<SettingsStore, "claude" | "codex" | "agy" | "llm" | "shared">): AiState {
  if (backend === SHARED_ID) {
    const p = st.shared?.problem;
    if (!st.shared) return "checking";
    return !st.shared.on ? "blocked" : !p ? "ready" : ["login", "wrong", "locked"].includes(p) ? "login" : "blocked";
  }
  if (isApiBackendId(backend)) return st.llm[backend]?.ready ? "ready" : "unset";
  const cli = backend === "codex" ? st.codex : backend === "antigravity" ? st.agy : st.claude;
  if (!cli) return "checking";
  return !cli.installed ? "missing" : cli.logged_in ? "ready" : "login";
}

const AI_NAME: Record<string, string> = { claude: "Claude", codex: "ChatGPT", antigravity: "Gemini", [SHARED_ID]: SHARED_NAME };

export function aiName(backend: string): string {
  return AI_NAME[backend] ?? "API 金鑰";
}

/**
 * AI 後端：`"claude"` / `"codex"` / `"antigravity"`（本機 CLI）或 `"anthropic-api"` / `"openai-api"`（HTTP 相容端點）。
 *
 * codex 只吃結構化產出那條路 —— 它要連上 App 的 MCP server 得靠使用者自己的 config.toml，
 * App 寫不進去，所以選 codex 時助手仍走 claude。API 供應商沒有這個限制：
 * 助手的工具迴圈在 Rust 端自己跑（`llm::agent_loop`），直接呼叫內建 MCP bridge。
 */
export function agentBackend(): string {
  return useSettings.getState().s.agent_backend || "claude";
}

/** 走 HTTP 的：對話記在後端的記憶體裡，工具迴圈也在後端跑。共用的 Gemini 付費 API 也是。 */
export function isApiBackend(backend = agentBackend()): boolean {
  return isApiBackendId(backend) || backend === SHARED_ID;
}

/**
 * 判讀 / 助手 / 節目筆記用的模型。
 *
 * 回 `null` = 不指定，讓那個程式用它自己的設定。模型名各家不通用：把 claude 的 "sonnet"
 * 塞給 codex 或 OpenAI 端點，它會說沒有這個模型，每一次呼叫都失敗。
 */
export function primaryModel(): string | null {
  const s = useSettings.getState().s;
  if (s.agent_backend === "antigravity") return s.gemini_model || null;
  if (s.agent_backend === "codex") return s.codex_model || null;
  if ((s.agent_backend || "claude") !== "claude") return null;
  return s.claude_model || "sonnet";
}

/** 審核 agent 的模型；同 primaryModel，API 供應商回 null。 */
export function reviewModel(): string | null {
  const s = useSettings.getState().s;
  if ((s.agent_backend || "claude") !== "claude") return null;
  return s.claude_review_model || "haiku";
}

/**
 * 顯示 / 存證用的模型名稱（判讀意見會把它寫進專案檔）。
 *
 * 跟 `primaryModel()` 的差別：那個是「要不要把模型名送給後端」，這個是「這次是誰判的」，
 * API 供應商也一定要有值，不然專案檔裡會出現一堆 null。
 */
export function modelLabel(): string {
  const s = useSettings.getState().s;
  const b = s.agent_backend || "claude";
  if (b === "anthropic-api") return s.llm_anthropic_model || "anthropic-api";
  if (b === "openai-api") return s.llm_openai_model || "openai-api";
  if (b === SHARED_ID) return s.shared_ai_model || SHARED_MODEL;
  if (b === "codex" || b === "antigravity") return b;
  return s.claude_model || "sonnet";
}

/** 審核那一輪的模型名稱（存證用）。CLI 後端才有獨立的審核模型。 */
export function reviewModelLabel(): string {
  const s = useSettings.getState().s;
  const b = s.agent_backend || "claude";
  if (b === "claude") return s.claude_review_model || "haiku";
  return modelLabel();
}
