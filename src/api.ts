// 最後更新：2027-01-02 15:01（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：對著麥克風說話變成文字
import { invoke } from "@tauri-apps/api/core";
import type { Heard as HeardTone } from "./sound/spec";
import type { RenderFxRegion, RenderRangeFx } from "./analysis/fx/regions";
import type { RenderFormat } from "./analysis/formats";
import type { MixClip } from "./engine/mix";

/** 專案的一份舊版本。at = 那時候存檔的時間（毫秒）；out_ms = 成品多長，看不出來是 0。 */
export interface ClipSpot {
  start_ms: number;
  end_ms: number;
  /** 幾個波峰被切平。 */
  tops: number;
}

export interface ProjectVersion {
  name: string;
  at: number;
  out_ms: number;
}

// 單一 Rust 邊界：所有 invoke 集中在此，型別對齊 src-tauri（snake_case 欄位照 Rust struct）。

/** 一個可以選的模型；`efforts` 是它有的推理強度，由少到多。 */
export interface AiModel {
  id: string;
  name: string;
  efforts: string[];
  default_effort: string | null;
  /** 聽得到聲音。舊的主程式沒有這一欄。 */
  hears?: boolean;
}

/** 讓 AI 聽了一小段：它的回答，和本機在剪過的地方量到的東西。 */
export interface Heard {
  reply: unknown;
  joins: { sec: number; before_db: number | null; after_db: number | null; gap_ms: number }[];
  /** 每一句說話的音量，順序同傳進去的 spans。 */
  levels: (number | null)[];
}

/** 帳號能用的模型，以及官方程式自己現在的設定。 */
export interface AiModels {
  models: AiModel[];
  model: string | null;
  effort: string | null;
}

export interface AppSettings {
  ffmpeg_path: string | null;
  claude_model: string;
  /** Claude 想多久（low / medium / high / xhigh / max）。 */
  claude_effort: string;
  /** ChatGPT 訂閱用哪個模型；空＝照 codex 自己的設定。 */
  codex_model: string;
  /** ChatGPT 想多久；空＝照 codex 自己的設定。 */
  codex_effort: string;
  /** Gemini 訂閱用哪個模型，名稱最後一段是想多久；空＝預設（最快的）。 */
  gemini_model: string;
  /** AI 後端："claude" / "codex" / "antigravity"（本機 CLI）或 "anthropic-api" / "openai-api"（HTTP 相容端點）。 */
  agent_backend: string;
  /** Anthropic 相容端點（金鑰在 OS keychain，不在這裡）。 */
  llm_anthropic_base_url: string;
  llm_anthropic_model: string;
  /** OpenAI 相容端點（金鑰在 OS keychain，不在這裡）。 */
  llm_openai_base_url: string;
  llm_openai_model: string;
  /** 共用的 Gemini 付費 API 用哪個模型；空＝預設的那個。 */
  shared_ai_model: string;
  /** 助手技能：使用者自訂的那幾條（JSON 字串；形狀見 assistant/skills.ts）。內建的不存。 */
  assistant_skills: string[];
  /** 勾選中的技能 id（含內建）。 */
  assistant_skills_on: string[];
  claude_review_model: string;
  /** "editor" | "editor+reviewer" */
  judge_roles: string;
  default_aggressiveness: number;
  target_lufs: number;
  output_dir: string | null;
  lang: string;
  judge_enabled: boolean;
  asr_language: string;
  /** "auto"、清單裡的名字，或 "folder"（用 asr_model_dir）。 */
  asr_model: string;
  asr_model_dir: string | null;
  hotwords: string;
  /** 詞表裡「常聽錯成什麼」的那一半（一行一個詞，見 analysis/glossary）。 */
  corrections: string;
  recent_projects: string[];
  /** 使用者改過的提示詞（id -> 內容）；只存被改過的那幾條。 */
  prompt_overrides: Record<string, string>;
  /** 使用者的贅字裁決（詞 -> "always" | "context" | "never"）；只存被動過的那幾個。 */
  filler_rules: Record<string, string>;
  /** 使用者另存的輸出預設（內建的不存，見 analysis/exportPresets.ts）。 */
  export_presets: { id: string; label: string; format: string; target_lufs: number; leveling: boolean; stems: boolean; rate?: string; bit_depth?: number }[];
  /** 專案範本（JSON 字串；形狀由 analysis/template.ts 定義）。 */
  project_templates: string[];
  /** 使用者親手做過的贅字裁決，一集一筆 JSON（形狀由 analysis/fillerLearn.ts 定義）。 */
  filler_observations: string[];
  /** 按過「不要」的詞表建議（norm）。不存的話下次打開又會跳出同一條。 */
  filler_dismissed: string[];
  /** AI 對話裡的 Claude 能不能用這台電腦上其他的工具（指令、檔案、自己接的連接器）。預設不行。 */
  ai_open_tools: boolean;
}

/** HTTP AI 後端的狀態（Base URL 正規化與地端判定都由 Rust 端算，前端不重複實作）。 */
/** 共用的 Gemini 付費 API 現在能不能用、這個月還剩多少。 */
export interface SharedAi {
  /** 這個版本有沒有接；沒有就不顯示這個選項。 */
  on: boolean;
  problem: string | null;
  /** 為什麼不能用、接下來怎麼做。`{n}` 是要等幾分鐘。 */
  note: string | null;
  minutes: number;
  resets_at: number | null;
  room: { limit_twd: number; person_twd: number; left_twd: number; near: boolean; spent: boolean; resets_at: number; models: { id: string; name: string }[] } | null;
}

export interface LlmStatus {
  base: string;
  model: string;
  has_key: boolean;
  local: boolean;
  ready: boolean;
}

export interface FfmpegStatus {
  found: boolean;
  ffmpeg_path: string | null;
  ffprobe_path: string | null;
  version: string | null;
  source: string | null;
}

export interface AudioStreamInfo {
  codec: string;
  sample_rate: number;
  channels: number;
  bit_rate: number | null;
}

export interface MediaProbe {
  path: string;
  size_bytes: number;
  duration_ms: number;
  container: string;
  audio: AudioStreamInfo | null;
  video: { codec: string; width: number; height: number } | null;
  fingerprint: string;
  /** 錄音機寫在檔頭的錄音日期（WAV 的 ICRD）；舊的主程式不給這三個。 */
  recorded?: string | null;
  /** 檔案什麼時候建立、最後寫完（Unix 毫秒）。 */
  born_ms?: number | null;
  saved_ms?: number | null;
}

export interface TtlsHealth {
  ok: boolean;
  status: string | null;
  queue_pending: number | null;
  max_pending: number | null;
  gpu_locked: boolean | null;
  degraded: boolean | null;
  latency_ms: number | null;
  error: string | null;
}

export interface KeyStatus {
  present: boolean;
  hint: string | null;
}

export interface AppPaths {
  config_dir: string;
  cache_dir: string;
}

export interface CacheStatus {
  upload: boolean;
  analysis: boolean;
  transcript: boolean;
  dir: string;
}

export interface PrepareResult {
  upload_path: string;
  cached: boolean;
}

/** 轉寫工作的狀態快照。 */
export interface TranscribeJobInfo {
  job_id: string;
  status: "queued" | "running" | "post" | "done" | "failed" | "cancelled";
  error: string | null;
  progress: string | null;
  summary: Record<string, unknown>;
  result_url: string | null;
  waiting_sec: number;
  running_sec: number | null;
}

/** 分軌錄音掃出來的樣子：幾個聲道、每個檔多長、每個聲道最大聲到哪（dB，完全沒聲音是 −200）。 */
export interface StemScan {
  channels: number;
  sample_rate: number;
  files: { path: string; frames: number }[];
  peak_db: number[];
}

/** 要拆出來的一個檔：哪幾個聲道（從 0 算，一或兩個）、寫到哪。 */
export interface StemPick {
  channels: number[];
  out: string;
  /** 前面那幾個檔之前拆好的那一份：從它後面接著寫，不用重拆。對不起來後端會自己從頭拆。 */
  base?: string;
}

/** `stems-progress` 事件 payload。 */
export interface StemsProgress {
  job_id: string;
  pct: number;
}

/** `media-progress` 事件 payload。 */
export interface MediaProgress {
  job_id: string;
  phase: string;
  pct: number;
}

export interface ClaudeStatus {
  installed: boolean;
  version: string | null;
  logged_in: boolean;
  path: string | null;
}

/** `claude-stream` 事件 payload。 */
export interface ClaudeStreamEvent {
  req_id: string;
  kind: "system" | "text" | "tool" | "tool_result" | "result" | "error" | "done";
  text?: string;
  session_id?: string;
  model?: string;
  tool?: string;
  /** 這一次工具呼叫的編號。有它＝剪輯台以外的工具，`text` 是它要做什麼。 */
  call_id?: string;
  is_error?: boolean;
  duration_ms?: number;
  code?: number;
}

/** `mcp-tool-call` 事件 payload。 */
export interface McpToolCall {
  id: string;
  name: string;
  args: unknown;
}

export interface McpToolDef {
  name: string;
  description: string;
  inputSchema: unknown;
}

export interface McpInfo {
  port: number;
  url: string;
  tools: number;
}

export interface RenderPlan {
  /** 混音清單（engine/mix.ts），播放用的也是這一份。 */
  clips: MixClip[];
  target_lufs: number;
  true_peak_dbtp: number;
  /** 成品多長。結尾那一段靜音時，光看 clips 會少算。 */
  out_ms: number;
  format: RenderFormat;
  /** 無損格式的位元深度（0 / 省略 = 16）。 */
  bit_depth?: number;
  /** mp3、m4a 的位元率（0 / 省略 = 原本的音質）。 */
  kbps?: number;
  out_path: string;
  channels: number;
  /** 範圍濾波（降噪、去爆音…）：剪完之後的時間，由 analysis/fx/regions.ts 換算。 */
  fx_regions?: RenderFxRegion[];
  /** 試聽：不對齊目標響度，編碼用小檔。 */
  preview?: boolean;
  /** 降噪、壓縮器、EQ、逐段音量。 */
  sound: SoundPlan;
  /** 總音量；不給就算到剛好是目標響度。 */
  gain_db?: number;
  /** 寧可小聲，也不要碰到限幅器。 */
  preserve_dynamics?: boolean;
}

/** 聲音面板的處理，播放與輸出用同一組數字。 */
export interface SoundPlan {
  /** sound/spec.ts 的 packSound；空的 = 全部關掉。 */
  params: number[];
  level: { ms: number; db: number }[];
}

/** 要量的這一集。 */
export interface SoundJob {
  clips: MixClip[];
  channels: number;
  sound: SoundPlan;
}

/** 總音量要開多少，以及開了之後多大聲。 */
export interface SoundFit {
  gain_db: number;
  /** 整集（含外加的音樂音效）多大聲。 */
  lufs: number;
  /** 只看錄音多大聲：總音量對準目標看這個。 */
  voice_lufs?: number;
  true_peak: number;
  limited_db: number;
}

/** 一個語音模型（Rust 的 asr_models::ModelRow）。 */
export interface SpeechModel {
  name: string;
  /** 已經在電腦裡：資料夾，或 whisper.cpp 的 ggml 檔；null = 要下載。 */
  path: string | null;
  /** 模型檔多大；還沒有的是要下載多少。 */
  size_mb: number;
  /** 硬碟上實際佔多少；還沒有的是下載完會佔多少（舊的主程式沒有這一欄）。 */
  disk_mb?: number;
  /** 直接用哪個程式的（Memo AI…），不多佔空間。 */
  from?: string | null;
  /** 下載到一半的，已經有多少。 */
  partial_mb: number;
  /** 可以下載的那幾個之一；false = 使用者自己的。 */
  known: boolean;
  /** 在這台電腦上量過的：一小時的錄音要辨識幾分鐘。還沒跑過是 null（舊的主程式沒有這一欄）。 */
  pace?: number | null;
}

export interface SpeechModels {
  rows: SpeechModel[];
  /** 按下語音辨識會用哪一個（rows 裡的位置）。 */
  active: number;
  /** 放模型的硬碟還剩多少；問不到就沒有。 */
  free_mb?: number | null;
  /** 辨識用什麼跑：Apple 晶片的 GPU、NVIDIA 顯示卡、處理器。舊的主程式沒有這兩欄。 */
  device?: "apple" | "nvidia" | "cpu";
  /** 這台電腦建議用哪一個。 */
  suggested?: string;
}

/** 「幫我找」找到的一個模型（Rust 的 asr_models::Seen）。 */
export interface FoundModel {
  name: string;
  path: string;
  /** 哪個程式的；不知道就是 null。 */
  from: string | null;
  disk_mb: number;
  /** 用不到的原因：壓縮過、只會英文、不支援的大小、檔案不完整。null = 能用。 */
  why: "packed" | "english" | "size" | "broken" | null;
}

/** `local-asr` 事件：裝程式 → 下載模型 → 辨識。 */
export interface SpeechEvent {
  job_id: string;
  event: "engine" | "download" | "status" | "progress" | "done" | "error";
  message?: string;
  pct?: number;
  done_mb?: number;
  total_mb?: number;
}

/** 串音衰減（ffmpeg agate 的參數；門檻由該軌自己的能量分布量出來）。 */
export interface RenderGate {
  threshold: number;
  range: number;
  attack_ms: number;
  release_ms: number;
}

export interface RenderProgress {
  job_id: string;
  stage: "cut" | "fx" | "measure" | "encode";
  pct: number;
}
export interface RenderDone {
  job_id: string;
  ok: boolean;
  out_path: string | null;
  error: string | null;
  output_lufs: number | null;
  output_tp: number | null;
  /** 總音量開了多少（分軌輸出要沿用）。 */
  gain_db: number | null;
  /** 限幅器壓最多的一次（0 或負值）。 */
  limited_db: number | null;
  elapsed_ms: number;
  /** 沒帶進成品的東西（flac 不能寫章節…）。 */
  dropped?: string[];
}

export interface ConvertSpec {
  src: string;
  out_path: string;
  format: RenderFormat;
  sample_rate: number;
  channels: number;
  bit_depth: number;
  target_lufs: number | null;
  true_peak_dbtp: number;
  copy_if_possible: boolean;
}
export interface ConvertDone {
  out_path: string;
  copied: boolean;
  input_lufs: number | null;
  output_lufs: number | null;
  dropped: string[];
  elapsed_ms: number;
}
export interface MergeSpec {
  inputs: { path: string; gain_db: number }[];
  join: "gap" | "crossfade";
  join_ms: number;
  channels: number;
  out_path: string;
}
export interface MergeDone {
  out_path: string;
  elapsed_ms: number;
}
export interface AlignSpec {
  src: string;
  out_path: string;
  /** dub 相對 guide 的位移（正 = 前面補靜音；負 = 砍掉開頭）。 */
  offset_ms: number;
  segments: { dub_start_ms: number; tempo: number }[];
  channels: number;
}
export interface AlignDone {
  out_path: string;
  elapsed_ms: number;
}

/** 分離出來的各軌。 */
/** 本機 demucs 的就緒狀態。 */
export interface LocalSeparateStatus {
  python: boolean;
  python_version: string | null;
  demucs: boolean;
  install_hint: string;
}

/** 分離過程的事件（Rust 從 demucs 的 stderr 轉出來）。 */
export interface LocalSeparateEvent {
  job_id: string;
  event: "status" | "progress" | "line" | "done";
  message?: string;
  pct?: number;
}

export interface SeparateStem {
  name: string;
  label: string;
  format: string;
  path: string;
  bytes: number;
}

/** POST /v1/gpu/release 的結果。 */
export interface GpuRelease {
  ok: boolean;
  before_free_mb: number;
  after_free_mb: number;
  freed_mb: number;
}

/** ACE-Step 音樂生成送單參數（對齊伺服器 MusicRequest）。 */
export interface MusicOpts {
  prompt: string;
  duration_sec: number;
  /** 0 = 不指定。 */
  bpm: number;
  /** fast | fine | max；空字串 = 伺服器預設。 */
  quality: string;
  n_candidates: number;
  format: string;
  /** -1 = 隨機。 */
  seed: number;
}

/** 曲風轉換送單參數（POST /v1/music/style，audio2audio）。 */
export interface MusicStyleOpts {
  prompt: string;
  /** 參考音檔路徑（通常是選取範圍切出來的 wav）。 */
  audio_path: string;
  /** 0–1，越高越貼近原曲。 */
  cover_strength: number;
  /** 0 = 跟隨參考長度。 */
  duration_sec: number;
  n_candidates: number;
  format: string;
  seed: number;
}

export interface MusicJobInfo {
  job_id: string;
  kind: string;
  status: "queued" | "running" | "post" | "done" | "failed" | "cancelled";
  error: string | null;
  audio_format: string | null;
  outputs: { index: number; audio_url: string; seed?: number; audio_format?: string }[];
  seed: number | null;
  waiting_sec: number;
  running_sec: number | null;
}

/** Rust `AppError` 序列化形狀。 */
export interface AppErrorShape {
  kind: string;
  code: string;
  message: string;
  status?: number | null;
}

export function isAppError(e: unknown): e is AppErrorShape {
  return !!e && typeof e === "object" && "code" in e && "message" in e;
}

/** 任何 catch 到的東西 → 可顯示的訊息。 */
export function errMessage(e: unknown, fallback = "發生未知錯誤"): string {
  if (isAppError(e)) return e.message;
  if (e instanceof Error) return e.message;
  if (typeof e === "string") return e;
  return fallback;
}

export function errStatus(e: unknown): number | null {
  return isAppError(e) ? (e.status ?? null) : null;
}

export function errKind(e: unknown): string | null {
  return isAppError(e) ? e.kind : null;
}

export type TeamSync = "none" | "same" | "updated" | "failed";
/** 傳剪輯經驗的結果（src-tauri/src/notes.rs 的 Outcome）。 */
export type NotesOutcome = "ok" | "off" | "busy" | "closed" | "public" | "offline" | "failed";

/** current = 手上這一版（null = 這一版不檢查更新）；newer = GitHub 上有比它新的。 */
export interface UpdateStatus {
  current: string | null;
  latest: string | null;
  newer: boolean;
}
/** 回報問題的結果；number = 開成第幾號 issue。full = 今天太多了。 */
export interface Reported {
  result: NotesOutcome | "full";
  number: number | null;
}

/** 連接網頁版上架工作台的狀態（studio_link.rs）。 */
/** 帶到網頁版工作台的一集（欄位名稱照工作台的）。 */
export interface StudioEpisode {
  name: string;
  srt: string;
  duration_ms: number;
  meta: { episode_no: string; guests: string; sponsor: string; links: string; notes: string };
  chapters: { ms: number; title: string }[];
}

export interface StudioLink {
  host: string | null;
  phase: "off" | "connecting" | "online" | "offline" | "revoked";
  problem: "login" | "engine" | "busy" | "cap" | "old" | null;
  /** 正在做的工作種類。 */
  working: string[];
  /** 這台電腦自己有工作台：auto = 按「上架」就會連；ask = 中斷過，要在設定按一下。舊的主程式沒有這一項。 */
  here?: "auto" | "ask" | null;
}

export const api = {
  showMainWindow: () => invoke<void>("show_main_window"),
  clientLog: (msg: string) => invoke<void>("client_log", { msg }),
  devEnv: (name: string) => invoke<string | null>("dev_env", { name }),
  settingsGet: () => invoke<AppSettings>("settings_get"),
  settingsSet: (settings: AppSettings) => invoke<AppSettings>("settings_set", { settings }),
  appPaths: () => invoke<AppPaths>("app_paths"),
  ffmpegDetect: (custom?: string | null) => invoke<FfmpegStatus>("ffmpeg_detect", { custom: custom ?? null }),
  mediaProbe: (path: string) => invoke<MediaProbe>("media_probe", { path }),
  mediaFingerprint: (path: string) => invoke<string>("media_fingerprint", { path }),
  mediaCacheStatus: (fingerprint: string) => invoke<CacheStatus>("media_cache_status", { fingerprint }),
  mediaPrepare: (path: string, fingerprint: string) => invoke<PrepareResult>("media_prepare", { path, fingerprint }),
  /** 回自訂二進位（見 analysis/peaks.ts）。 */
  mediaAnalyzeLocal: (jobId: string, path: string, fingerprint: string, durationMs: number) =>
    invoke<ArrayBuffer>("media_analyze_local", { jobId, path, fingerprint, durationMs }),
  mediaCancel: (jobId: string) => invoke<void>("media_cancel", { jobId }),
  /** 分軌錄音：每個聲道有沒有聲音（幾個檔照順序當成一份）。被取消回 null。 */
  stemsScan: (jobId: string, paths: string[]) => invoke<StemScan | null>("stems_scan", { jobId, paths }),
  /** 分軌錄音：把要的聲道拆成各自的 WAV，回寫好的檔案。被取消回 null。 */
  stemsExtract: (jobId: string, paths: string[], picks: StemPick[]) => invoke<string[] | null>("stems_extract", { jobId, paths, picks }),
  /** 把 [startMs, endMs] 切成 wav（曲風轉換的參考片段）；回輸出路徑。 */
  /** 多支麥克風對齊後併成一軌（delaysMs 都必須 ≥ 0；adelay 只能往後推）。gates 為每軌的串音衰減（null = 不處理）。 */
  mediaCombine: (srcs: string[], delaysMs: number[], outPath: string, gates?: (RenderGate | null)[]) =>
    invoke<string>("media_combine", { srcs, delaysMs, outPath, gates: gates ?? null }),
  mediaClip: (path: string, fingerprint: string, startMs: number, endMs: number) =>
    invoke<string>("media_clip", { path, fingerprint, startMs, endMs }),
  /** 新手教學練習場的內建示範錄音：放到暫存資料夾，回路徑。 */
  practiceAudio: () => invoke<string>("practice_audio"),
  mediaCacheWriteTranscript: (fingerprint: string, doc: unknown) => invoke<void>("media_cache_write_transcript", { fingerprint, doc }),
  mediaCacheReadTranscript: (fingerprint: string) => invoke<unknown | null>("media_cache_read_transcript", { fingerprint }),
  mediaCacheClear: (fingerprint?: string) => invoke<void>("media_cache_clear", { fingerprint: fingerprint ?? null }),
  /** 本機分離（demucs）：python 與套件就緒了嗎。 */
  localSeparateDetect: () => invoke<LocalSeparateStatus>("local_separate_detect"),
  localSeparateInstallCommand: () => invoke<string[]>("local_separate_install_command"),
  localSeparateInstall: (jobId: string) => invoke<boolean>("local_separate_install", { jobId }),
  /** 去人聲 / 分軌（本機 demucs；用 mediaCancel(jobId) 放棄）。stems："2" 或 "4"。 */
  localSeparateRun: (jobId: string, path: string, stems: string, outDir: string | null) =>
    invoke<SeparateStem[]>("local_separate_run", { jobId, path, stems, outDir }),
  /** 播放前先準備好聲音：48 kHz 的 WAV 不用等，其他格式要先解開一次。 */
  /** 哪裡破音（錄音上的時間）。parts 有給就只查那幾段修過之後的樣子，一段回一份；沒給是整個檔，回一份。 */
  clipScan: (path: string, parts?: { start_ms: number; end_ms: number; chain: RenderRangeFx[] }[]) => invoke<ClipSpot[][]>("clip_scan", { path, parts: parts ?? null }),
  pcmPrepare: (path: string) => invoke<void>("pcm_prepare", { path }),
  /** 從第 start 格讀 frames 格：48 kHz、左右交錯的 f32。檔案以外是 0。 */
  pcmRead: (path: string, start: number, frames: number) => invoke<ArrayBuffer>("pcm_read", { path, start, frames }),
  renderStart: (jobId: string, plan: RenderPlan) => invoke<void>("render_start", { jobId, plan }),
  /** 錄音安靜時的頻譜；整份都沒有安靜的地方回空的。 */
  soundNoise: (path: string, channels: number) => invoke<number[]>("sound_noise", { path, channels }),
  /** 要開多大聲才到目標（抽樣量，約一秒）。給了 gainDb 就只回會是多大聲。 */
  soundMeasure: (job: SoundJob, targetLufs: number, truePeakDbtp: number, gainDb: number | null) => invoke<SoundFit>("sound_measure", { job, targetLufs, truePeakDbtp, gainDb }),
  /** 自動調整前先聽一遍。沒有聲音回 null。 */
  soundListen: (job: SoundJob) => invoke<HeardTone | null>("sound_listen", { job }),
  /** 範圍濾波的 A/B 試聽：對來源檔切一段，dry / wet 各一份 mp3（快取在媒體目錄的 fx/）。 */
  fxPreview: (path: string, fingerprint: string, startMs: number, endMs: number, chain: RenderRangeFx[], key: string) =>
    invoke<{ dry: string; wet: string }>("fx_preview", { path, fingerprint, startMs, endMs, chain, key }),
  /** 頻譜圖 PNG（showspectrumpic），畫面看哪一段要哪一段；回快取路徑。 */
  mediaSpectrogram: (path: string, fingerprint: string, startMs: number, endMs: number, w: number, h: number, palette: string) =>
    invoke<string>("media_spectrogram", { path, fingerprint, startMs, endMs, w, h, palette }),
  /** 一段的平均功率譜（dB / bin）：嗡聲偵測用。 */
  mediaSpectrum: (path: string, startMs: number, endMs: number, n = 8192) =>
    invoke<{ sample_rate: number; n: number; db: number[]; frames: number }>("media_spectrum", { path, startMs, endMs, n }),
  /** 轉檔一個檔（格式 / 取樣率 / 聲道 / 位元深度 / 正規化；能複製就不重編）。 */
  convertFile: (spec: ConvertSpec) => invoke<ConvertDone>("convert_file", { spec }),
  /** 幾個檔接成一個 48k 24-bit wav。 */
  /** 有給 jobId 的可以用 mediaCancel 取消（會丟 ERR_CANCELED）。 */
  mergeFiles: (spec: MergeSpec, jobId?: string) => invoke<MergeDone>("merge_files", { spec, jobId: jobId ?? null }),
  /** 接錄音結束了：keep = 接上了；不然把這件工作新寫的檔收掉。舊的主程式沒有這個指令。 */
  jobSettle: (jobId: string, keep: boolean) => invoke<void>("job_settle", { jobId, keep }),
  /** 時間對齊：dub 依分段速率（asendcmd 驅動的 atempo）扭到 guide 時間軸。 */
  alignRender: (spec: AlignSpec) => invoke<AlignDone>("align_render", { spec }),
  /** 對齊試聽：guide + 另一軌同一段（sum / split），回 mp3 路徑。 */
  alignPreview: (guide: string, other: string, fingerprint: string, startMs: number, durMs: number, split: boolean, key: string) =>
    invoke<string>("align_preview", { guide, other, fingerprint, startMs, durMs, split, key }),
  renderCancel: (jobId: string) => invoke<void>("render_cancel", { jobId }),
  /** 這一集留著的舊版本（新的在前）。key = 第一個媒體的 id。舊的主程式沒有這兩個指令。 */
  projectVersions: (key: string) => invoke<ProjectVersion[]>("project_versions", { key }),
  projectVersionRestore: (path: string, key: string, name: string) => invoke<void>("project_version_restore", { path, key, name }),
  projectSave: (path: string, doc: unknown) => invoke<void>("project_save", { path, doc }),
  /** 寫純文字檔（節目筆記的 .md）。不加 BOM。 */
  writeTextFile: (path: string, content: string) => invoke<void>("write_text_file", { path, content }),
  projectLoad: (path: string) => invoke<unknown>("project_load", { path }),
  /** 別的剪輯軟體的時間軸檔（.xml / .drt）讀成文字；.drt 是壓縮檔，回裡面的每一份 XML。 */
  timelineFileRead: (path: string) => invoke<{ name: string; text: string }[]>("timeline_file_read", { path }),
  /** 一批路徑存不存在（轉檔輸出 / 錄音 take 撞名用）。後端指令 paths_exist；還沒有時呼叫端要自己退回。 */
  pathsExist: (paths: string[]) => invoke<boolean[]>("paths_exist", { paths }),
  /** 內建的開頭、中場配樂在這台電腦的哪裡。舊的主程式沒有這個指令，呼叫端要自己退回。 */
  showMusic: (kind: "opening" | "break") => invoke<string>("show_music", { kind }),
  /** 團隊共用的詞表與上架規則包：手上現有的那一份（不連網路）。舊的主程式沒有這個指令，呼叫端要自己退回。 */
  teamRead: () => invoke<{ glossary: string | null; pack: string | null }>("team_read"),
  /** 去 GitHub 抓最新的共用詞表與規則包；updated = 換了新的一份。 */
  teamSync: () => invoke<{ glossary: TeamSync; pack: TeamSync }>("team_sync"),
  /** 這台電腦能不能傳剪輯經驗。舊的主程式沒有這個指令。 */
  notesOn: () => invoke<boolean>("notes_on"),
  notesSend: (text: string) => invoke<NotesOutcome>("notes_send", { text }),
  /** 回報問題：經團隊的收件口開成公開的 issue。舊的主程式沒有這個指令。 */
  reportSend: (kind: "bug" | "idea", title: string, body: string) => invoke<Reported>("report_send", { kind, title, body }),
  /** 那一則在 GitHub 上處理到哪了；問不到是 null。 */
  reportState: (number: number) => invoke<"open" | "known" | "done" | null>("report_state", { number }),
  /** 剪輯守則。sync = 先去抓最新的，抓不到就回手上那一份。 */
  notesGuide: (sync: boolean) => invoke<string | null>("notes_guide", { sync }),
  /** 有沒有比手上更新的一版（發給夥伴的版本才會真的去問）。 */
  updateCheck: () => invoke<UpdateStatus>("update_check"),
  /** 換上最新的一版：主程式會關掉再打開。 */
  updateApply: () => invoke<void>("update_apply"),
  /** 連著哪個上架工作台。舊的主程式沒有這個指令，會丟錯。 */
  studioLinkStatus: () => invoke<StudioLink>("studio_link_status"),
  studioLinkLocal: () => invoke<StudioLink>("studio_link_local"),
  studioLinkConnect: (code: string) => invoke<StudioLink>("studio_link_connect", { code }),
  /** 按「上架」：把這一集帶過去，回傳要打開的網址。 */
  studioLinkHandoff: (episode: StudioEpisode) => invoke<string>("studio_link_handoff", { episode }),
  /** 帶過去的那一集，人在工作台改了哪些名字。沒連著、問不到是 null；舊的主程式沒有這個指令，會丟錯。 */
  studioLinkBack: (id: string) => invoke<unknown>("studio_link_back", { id }),
  studioLinkDisconnect: () => invoke<StudioLink>("studio_link_disconnect"),
  openPath: (path: string) => invoke<void>("open_path", { path }),
  openExternal: (url: string) => invoke<void>("open_external", { url }),
  claudeDetect: () => invoke<ClaudeStatus>("claude_detect"),
  codexDetect: () => invoke<ClaudeStatus>("codex_detect"),
  /** Antigravity CLI（Gemini 訂閱）。舊版的程式沒有這個指令，會丟錯。 */
  agyDetect: () => invoke<ClaudeStatus>("agy_detect"),
  /** 這個帳號能用的模型（ChatGPT、Gemini）。 */
  aiModels: (backend: string) => invoke<AiModels>("ai_models", { backend }),
  /** 裝好官方程式。 */
  aiInstall: (backend: string) => invoke<void>("ai_install", { backend }),
  /** 打開瀏覽器登入，登入完才回來。 */
  aiLogin: (backend: string) => invoke<void>("ai_login", { backend }),
  aiSetupCancel: () => invoke<void>("ai_setup_cancel"),
  speechReady: () => invoke<boolean>("local_asr_ready"),
  /** 電腦裡有哪些語音模型、會用哪一個、可以下載哪些。 */
  speechModels: () => invoke<SpeechModels>("local_asr_models"),
  /** 把電腦裡的語音模型都找出來；給了資料夾就只看那裡。 */
  speechFind: (dir?: string) => invoke<FoundModel[]>("local_asr_find", { dir: dir ?? null }),
  /** 用本機模型辨識；缺程式或模型會先裝好。用哪個模型、什麼語言照設定。 */
  localAsrTranscribe: (jobId: string, audioPath: string) => invoke<unknown>("local_asr_transcribe", { jobId, audioPath }),
  /** 匯入現成的 SRT / VTT：文字照用，只算每個字的時間。 */
  localAsrAlign: (jobId: string, audioPath: string, subtitlePath: string) =>
    invoke<unknown>("local_asr_align", { jobId, audioPath, subtitlePath }),
  /** 按下麥克風：先把語音模型載入好。缺東西回缺什麼，準備好了回 null。 */
  dictateOpen: (jobId: string, hint: string) => invoke<{ engine: boolean; model_mb: number } | null>("dictate_open", { jobId, hint }),
  /** 說完了：16 kHz 單聲道 16-bit 的聲音 → 文字。 */
  dictateFinish: (jobId: string, pcm: Int16Array) => invoke<string>("dictate_finish", new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength), { headers: { "x-job": jobId } }),
  dictateCancel: (jobId: string) => invoke<void>("dictate_cancel", { jobId }),
  /** 下載麥克風要用的；用 mediaCancel(jobId) 取消，進度走 `local-asr`。 */
  dictateSetup: (jobId: string) => invoke<void>("dictate_setup", { jobId }),
  claudeSend: (reqId: string, prompt: string, sessionId: string | null, model: string | null, mode: "agent" | "advise", systemPrompt: string | null) =>
    invoke<void>("claude_send", { reqId, prompt, sessionId, model, mode, systemPrompt }),
  claudeCancel: (reqId: string) => invoke<void>("claude_cancel", { reqId }),
  /**
   * 結構化產出。`backend` 給 "codex" 就走 codex CLI，其餘一律 claude。
   * 助手的工具迴圈沒有這個開關 —— codex 要連我們的 MCP server 得靠使用者自己的
   * config.toml，App 寫不進去，所以助手仍然只走 claude。
   */
  claudeStructured: (prompt: string, schema: unknown, model: string | null, systemPrompt: string | null, timeoutMs?: number, backend?: string | null) =>
    invoke<unknown>("claude_structured", { prompt, schema, model, systemPrompt, timeoutMs: timeoutMs ?? null, backend: backend ?? null }),
  /** 把快取裡做好的一小段聲音交給會聽的 AI。取消用 renderCancel(jobId)；聽完那個小檔會拿掉。 */
  aiHear: (jobId: string, backend: string, model: string, path: string, prompt: string, schema: unknown, joins: readonly number[], spans: readonly (readonly [number, number])[]) => invoke<Heard>("ai_hear", { jobId, backend, model, path, prompt, schema, joins, spans }),
  // HTTP AI 後端（Anthropic / OpenAI 相容）：金鑰只進 OS keychain，前端只能寫入與查詢「有沒有」。
  llmKeySet: (kind: string, key: string) => invoke<void>("llm_key_set", { kind, key }),
  llmKeyStatus: (kind: string) => invoke<boolean>("llm_key_status", { kind }),
  llmStatus: (kind: string) => invoke<LlmStatus>("llm_status", { kind }),
  sharedAiStatus: () => invoke<SharedAi>("shared_ai_status"),
  /** 通行碼只在這一次呼叫裡，後端算完就丟，不存。 */
  sharedAiLogin: (word: string) => invoke<SharedAi>("shared_ai_login", { word }),
  sharedAiLogout: () => invoke<void>("shared_ai_logout"),
  // 模型清單（同時當「測試連線」）。抓不到回空陣列，UI 退回手填。
  llmListModels: (kind: string, baseUrl?: string | null) => invoke<string[]>("llm_list_models", { kind, baseUrl: baseUrl ?? null }),
  mcpSetTools: (tools: McpToolDef[]) => invoke<number>("mcp_set_tools", { tools }),
  mcpToolResult: (id: string, result: unknown, error: string | null) => invoke<boolean>("mcp_tool_result", { id, result, error }),
  mcpInfo: () => invoke<McpInfo>("mcp_info"),
};
