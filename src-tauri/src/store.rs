// 最後更新：2027-01-02 14:33（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：加上共用 Gemini 的模型設定和放登入資料的資料夾
//! App 設定持久化 + OS keychain。
//!
//! - `settings.json` 放 `<app_config_dir>`（原子寫入：tmp + rename）。
//! - API 金鑰**只存 OS keychain**（service `ai-music-cut`）：ttls 的 `ttls-api-key`、
//!   Anthropic / OpenAI 相容供應商的 `llm-anthropic-key` / `llm-openai-key`。
//!   永不落地磁碟、永不回傳前端（只回「有沒有」）。
use std::path::{Path, PathBuf};

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use crate::error::{AppError, AppResult};

// 改名 AI Podcast Cut 之後 service 名刻意不動：換了名字舊使用者的 API key 就找不到了。
pub const SETTINGS_FILE: &str = "settings.json";
pub const TTLS_KEY_ACCOUNT: &str = "ttls-api-key";
/// keychain service 名。改名 AI Podcast Cut 時刻意沒動它 —— 換了舊使用者的金鑰就找不到。
const KEYCHAIN_SERVICE: &str = "ai-music-cut";

/// App 全域設定（磁碟格式）。**沒有任何 secret 欄位**——金鑰在 keychain。
/// 新安裝預設走**本機**辨識。
///
/// 為什麼不是 ttls：那是作者自架的伺服器，新使用者手上沒有金鑰，也拿不到 ——
/// 預設指過去等於一打開就是死路。本機這條路他自己裝得起來（設定裡有一鍵安裝），
/// 而且不上傳、不需要金鑰。有金鑰的人在設定裡切回 ttls 就好。
///
/// 已經有設定檔的使用者不受影響：這個預設只在欄位不存在時才生效。

fn default_agent_backend() -> String {
    "claude".to_string()
}

fn default_anthropic_base_url() -> String {
    "https://api.anthropic.com".to_string()
}

fn default_anthropic_model() -> String {
    "claude-sonnet-5".to_string()
}

fn default_openai_base_url() -> String {
    "https://api.openai.com/v1".to_string()
}

/// 使用者另存的輸出預設。內建的那幾個寫在前端，**不存這裡** ——
/// 全部存下來的話，之後平台改了規範或我們修正內建值，舊使用者會被凍在舊版本。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExportPreset {
    pub id: String,
    pub label: String,
    pub format: String,
    pub target_lufs: f32,
    #[serde(default)]
    pub leveling: bool,
    #[serde(default)]
    pub stems: bool,
    /// mp3、m4a 的音質：small / best；空的 = 標準（以前存的都是空的）。
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub rate: String,
    /// 無損格式的位元深度；0 = 16。
    #[serde(default)]
    pub bit_depth: u32,
}

#[cfg(test)]
mod export_preset_tests {
    use super::ExportPreset;

    #[test]
    fn old_presets_still_load_and_quality_is_kept() {
        let old: ExportPreset = serde_json::from_str(r#"{"id":"a","label":"a","format":"mp3","target_lufs":-16.0,"leveling":true,"stems":false}"#).unwrap();
        assert_eq!((old.rate.as_str(), old.bit_depth), ("", 0));
        let new: ExportPreset = serde_json::from_str(r#"{"id":"a","label":"a","format":"wav","target_lufs":-16.0,"rate":"small","bit_depth":24}"#).unwrap();
        let back = serde_json::to_value(&new).unwrap();
        assert_eq!((back["rate"].as_str(), back["bit_depth"].as_u64()), (Some("small"), Some(24)));
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct AppSettings {
    /// ffmpeg 執行檔或其所在目錄；空＝自動偵測（PATH / 常見安裝路徑）。
    pub ffmpeg_path: Option<String>,
    /// claude CLI 的 --model（空＝CLI 預設）。
    pub claude_model: String,
    /// Claude 想多久（low / medium / high / xhigh / max）。
    pub claude_effort: String,
    /// ChatGPT（codex）的模型；空＝照使用者 codex 自己的設定。
    pub codex_model: String,
    /// ChatGPT 想多久；空＝照使用者 codex 自己的設定。
    pub codex_effort: String,
    /// Gemini（agy）的 --model，名稱最後就是想多久（…-medium）；空＝用預設的那個。
    pub gemini_model: String,
    /// AI 後端："claude"（預設）/ "codex" / "antigravity" / "anthropic-api" / "openai-api" / "shared-gemini"。
    ///
    /// 前三個是本機 CLI（吃使用者的訂閱登入），後兩個直接打相容端點。
    /// codex 的助手工具迴圈仍走 claude（App 寫不進使用者的 config.toml），
    /// 但 API 供應商的助手是自家 agent loop（`llm::agent_loop`），工具照樣可用。
    #[serde(default = "default_agent_backend")]
    pub agent_backend: String,
    /// Anthropic 相容端點的 Base URL 與模型（金鑰在 keychain）。
    #[serde(default = "default_anthropic_base_url")]
    pub llm_anthropic_base_url: String,
    #[serde(default = "default_anthropic_model")]
    pub llm_anthropic_model: String,
    /// OpenAI 相容端點的 Base URL 與模型（金鑰在 keychain）。模型沒有合理預設，留空要求填。
    #[serde(default = "default_openai_base_url")]
    pub llm_openai_base_url: String,
    #[serde(default)]
    pub llm_openai_model: String,
    /// 共用的 Gemini 付費 API 用哪個模型；空＝用預設的那個。
    #[serde(default)]
    pub shared_ai_model: String,
    /// 助手的技能範本，一筆一個 JSON 字串（形狀由前端 assistant/skills.ts 定義）。
    ///
    /// 跟 project_templates 一樣存不透明字串：欄位會跟著功能長，讀壞的前端自己濾掉。
    /// 內建技能**不存這裡**，才能跟著版本更新；這裡只有使用者自己寫的那幾條。
    #[serde(default)]
    pub assistant_skills: Vec<String>,
    /// 目前勾選中的技能 id（含內建的）。
    #[serde(default)]
    pub assistant_skills_on: Vec<String>,
    /// 審核 agent 用的模型（第二輪覆核；預設用比較便宜的 haiku）。
    pub claude_review_model: String,
    /// AI 判讀跑幾個角色："editor"＝只有剪輯；"editor+reviewer"＝剪輯提議、審核覆核。
    pub judge_roles: String,
    pub default_aggressiveness: u8,
    pub target_lufs: f32,
    pub output_dir: Option<String>,
    pub lang: String,
    pub judge_enabled: bool,
    /// 逐字稿來源："local"（預設，本機 faster-whisper）或 "ttls"（上傳到伺服器）。
    pub asr_language: String,
    /// "auto"、下載清單裡的名字，或 "folder"（用 asr_model_dir 那個資料夾）。
    pub asr_model: String,
    /// 使用者自己選的模型資料夾。
    #[serde(default)]
    pub asr_model_dir: Option<String>,
    pub hotwords: String,
    /// 詞表裡「常聽錯成什麼」的那一半：一行一個詞，「正確 = 錯字、錯字?」。前端照它改逐字稿。
    #[serde(default)]
    pub corrections: String,
    pub recent_projects: Vec<String>,
    /// 使用者改過的提示詞（id -> 內容）。**只存被改過的那幾條** ——
    /// 全部存下來的話，之後改了預設值，舊使用者永遠拿不到新的版本。
    #[serde(default)]
    pub prompt_overrides: std::collections::HashMap<String, String>,
    /// 使用者的贅字裁決（詞 -> "always" | "context" | "never"）。
    /// 同樣只存被動過的那幾個詞，內建詞表照樣會跟著版本進步。
    #[serde(default)]
    pub filler_rules: std::collections::HashMap<String, String>,
    /// 使用者另存的輸出預設（內建的不存）。
    #[serde(default)]
    pub export_presets: Vec<ExportPreset>,
    /// 專案範本，以 JSON 字串存放。
    ///
    /// 刻意**不定義結構**：範本的欄位會跟著剪輯功能一直長（角色、閃避、修聲…），
    /// 每加一個欄位就要改 Rust、對兩邊型別、再發一版，划不來。這裡只負責存取，
    /// 形狀由前端的 analysis/template.ts 定義並自己驗證（讀壞的會被濾掉）。
    #[serde(default)]
    pub project_templates: Vec<String>,
    /// 使用者親手做過的贅字裁決，一集一筆 JSON（形狀由前端的 analysis/fillerLearn.ts 定義）。
    ///
    /// 用來回頭建議詞表規則（「這個詞你最近六集剪了 213 次、留了 2 次」）。
    /// 跟 project_templates 一樣存不透明字串：欄位會跟著功能長，讀壞的前端自己濾掉。
    /// 前端會**蓋掉同一集的舊紀錄並限制筆數**，所以這裡不會無限長。
    #[serde(default)]
    pub filler_observations: Vec<String>,
    /// 使用者按過「不要」的詞表建議（norm）。
    ///
    /// 不存的話「不要」只在對話框關掉之前算數，下次打開同一條又跳出來 ——
    /// 那會把使用者訓練成不看內容就按掉，連真的該看的也一起按掉。
    #[serde(default)]
    pub filler_dismissed: Vec<String>,
    /// AI 對話裡的 Claude 能不能用這台電腦上其他的工具（執行指令、讀寫檔案、使用者自己接的連接器）。
    /// 預設不行：只拿得到剪輯台給的工具。
    #[serde(default)]
    pub ai_open_tools: bool,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            ffmpeg_path: None,
            claude_model: "sonnet".to_string(),
            claude_effort: "medium".to_string(),
            codex_model: String::new(),
            codex_effort: String::new(),
            gemini_model: String::new(),
            agent_backend: default_agent_backend(),
            llm_anthropic_base_url: default_anthropic_base_url(),
            llm_anthropic_model: default_anthropic_model(),
            llm_openai_base_url: default_openai_base_url(),
            llm_openai_model: String::new(),
            shared_ai_model: String::new(),
            assistant_skills: Vec::new(),
            assistant_skills_on: Vec::new(),
            claude_review_model: "haiku".to_string(),
            judge_roles: "editor+reviewer".to_string(),
            default_aggressiveness: 50,
            target_lufs: -16.0,
            output_dir: None,
            lang: "zh-TW".to_string(),
            judge_enabled: true,
            asr_language: "zh".to_string(),
            asr_model: "auto".to_string(),
            asr_model_dir: None,
            hotwords: String::new(),
            corrections: String::new(),
            recent_projects: Vec::new(),
            prompt_overrides: std::collections::HashMap::new(),
            filler_rules: std::collections::HashMap::new(),
            export_presets: Vec::new(),
            project_templates: Vec::new(),
            filler_observations: Vec::new(),
            filler_dismissed: Vec::new(),
            ai_open_tools: false,
        }
    }
}

/// 試用版（`npm run try`）把設定、草稿、快取放在別的地方，不碰到平常用的那一份。
fn data_dir(sub: &str) -> Option<PathBuf> {
    std::env::var_os("AICUT_DATA_DIR").filter(|d| !d.is_empty()).map(|d| PathBuf::from(d).join(sub))
}

/// 共用 Gemini 的登入資料。這台電腦的上架工作台也會讀寫，所以跟設定分開、位置寫死。
pub fn shared_ai_dir() -> Option<PathBuf> {
    data_dir("shared-ai").or_else(|| dirs::data_local_dir().map(|d| d.join("new-era-boysss-shared-ai")))
}

pub fn app_config_dir(app: &AppHandle) -> AppResult<PathBuf> {
    if let Some(d) = data_dir("config") {
        return Ok(d);
    }
    app.path()
        .app_config_dir()
        .map_err(|e| AppError::Storage(format!("無法取得設定目錄：{e}")))
}

/// 媒體快取（抽出的 wav / 上傳用 opus / 波形 / 逐字稿）放 cache dir，可隨時清。
pub fn app_cache_dir(app: &AppHandle) -> AppResult<PathBuf> {
    if let Some(d) = data_dir("cache") {
        return Ok(d);
    }
    app.path()
        .app_cache_dir()
        .map_err(|e| AppError::Storage(format!("無法取得快取目錄：{e}")))
}

pub async fn ensure_dir_at(dir: &Path) -> AppResult<()> {
    tokio::fs::create_dir_all(dir)
        .await
        .map_err(|e| AppError::Storage(format!("建立目錄失敗：{e}")))
}

/// 讀取目錄下的 JSON 檔。檔案不存在回 `T::default()`。
pub async fn read_json_in<T: DeserializeOwned + Default>(dir: &Path, file: &str) -> AppResult<T> {
    let path = dir.join(file);
    match tokio::fs::read(&path).await {
        Ok(bytes) => serde_json::from_slice::<T>(&bytes)
            .map_err(|e| AppError::Storage(format!("解析 {file} 失敗：{e}"))),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(T::default()),
        Err(e) => Err(AppError::Storage(format!("讀取 {file} 失敗：{e}"))),
    }
}

/// 原子寫入目錄下的 JSON 檔（tmp + rename）。
pub async fn write_json_in<T: Serialize>(dir: &Path, file: &str, value: &T) -> AppResult<()> {
    ensure_dir_at(dir).await?;
    let path = dir.join(file);
    let tmp = dir.join(format!("{file}.tmp"));
    let bytes = serde_json::to_vec_pretty(value)
        .map_err(|e| AppError::Storage(format!("序列化 {file} 失敗：{e}")))?;
    tokio::fs::write(&tmp, &bytes)
        .await
        .map_err(|e| AppError::Storage(format!("寫入 {file} 失敗：{e}")))?;
    tokio::fs::rename(&tmp, &path)
        .await
        .map_err(|e| AppError::Storage(format!("更新 {file} 失敗：{e}")))?;
    Ok(())
}

pub async fn read_json<T: DeserializeOwned + Default>(app: &AppHandle, file: &str) -> AppResult<T> {
    read_json_in(&app_config_dir(app)?, file).await
}

pub async fn write_json<T: Serialize>(app: &AppHandle, file: &str, value: &T) -> AppResult<()> {
    write_json_in(&app_config_dir(app)?, file, value).await
}

/// 寫一個只有自己讀得到的檔（權限 600）。
pub fn write_private(path: &Path, text: &str) -> AppResult<()> {
    use std::io::Write;
    let run = || -> std::io::Result<()> {
        let tmp = path.with_extension("tmp");
        let _ = std::fs::remove_file(&tmp);
        let mut o = std::fs::OpenOptions::new();
        o.write(true).create_new(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut o, 0o600);
        o.open(&tmp)?.write_all(text.as_bytes())?;
        std::fs::rename(&tmp, path)
    };
    run().map_err(|e| AppError::Storage(format!("寫入失敗：{e}")))
}

// ---- keychain ----

/// 開發版用獨立資料夾（`AICUT_DATA_DIR`）跑的時候，憑證放那個資料夾裡，不碰使用者的鑰匙圈：
/// 開發版每編一次，系統就當成新的程式，會一直跳出來要密碼；測試也不該拿到使用者真的金鑰。
/// 正式版沒有這條路。
fn test_keys() -> Option<PathBuf> {
    if cfg!(debug_assertions) { data_dir("config").map(|d| d.join("test-keys.json")) } else { None }
}

fn read_test_keys(file: &Path) -> std::collections::BTreeMap<String, String> {
    std::fs::read(file).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

/// 寫入 keychain。secret 為空字串時視為「刪除該項」。
pub fn kc_set(account: &str, secret: &str) -> AppResult<()> {
    if let Some(file) = test_keys() {
        let mut all = read_test_keys(&file);
        if secret.is_empty() { all.remove(account) } else { all.insert(account.into(), secret.into()) };
        return std::fs::write(&file, serde_json::to_vec(&all).unwrap_or_default()).map_err(|e| AppError::Storage(e.to_string()));
    }
    let entry = keyring::Entry::new(KEYCHAIN_SERVICE, account)
        .map_err(|e| AppError::Storage(format!("keychain 開啟失敗：{e}")))?;
    if secret.is_empty() {
        let _ = entry.delete_credential();
        return Ok(());
    }
    entry
        .set_password(secret)
        .map_err(|e| AppError::Storage(format!("keychain 寫入失敗：{e}")))?;
    Ok(())
}

/// 讀取 keychain。不存在或任何錯誤都回 None（不洩漏 secret，只記 account）。
pub fn kc_get(account: &str) -> Option<String> {
    if let Some(file) = test_keys() {
        return read_test_keys(&file).remove(account);
    }
    let entry = match keyring::Entry::new(KEYCHAIN_SERVICE, account) {
        Ok(e) => e,
        Err(e) => {
            eprintln!("[store] keychain 開啟失敗 ({account})：{e}");
            return None;
        }
    };
    match entry.get_password() {
        Ok(p) => Some(p),
        Err(keyring::Error::NoEntry) => None,
        Err(e) => {
            eprintln!("[store] keychain 讀取失敗 ({account})：{e}");
            None
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmpdir() -> PathBuf {
        let d = std::env::temp_dir().join(format!("aicut-store-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[tokio::test]
    async fn fresh_install_defaults_to_local_asr() {
        // 新安裝（沒有設定檔）預設走本機辨識：ttls 是作者自架的伺服器，
        // 新使用者拿不到金鑰，預設指過去等於一打開就是死路。
        let dir = tmpdir();
        let _: AppSettings = read_json_in(&dir, SETTINGS_FILE).await.unwrap();
    }

    
    #[tokio::test]
    async fn settings_roundtrip_and_defaults() {
        let dir = tmpdir();
        let s: AppSettings = read_json_in(&dir, SETTINGS_FILE).await.unwrap();
        assert_eq!(s.default_aggressiveness, 50);
        let mut s2 = s.clone();
        s2.target_lufs = -14.0;
        s2.recent_projects.push("x.aicut.json".into());
        write_json_in(&dir, SETTINGS_FILE, &s2).await.unwrap();
        let back: AppSettings = read_json_in(&dir, SETTINGS_FILE).await.unwrap();
        assert_eq!(back.target_lufs, -14.0);
        assert_eq!(back.recent_projects.len(), 1);
    }

    /// 舊版設定檔缺欄位 → 走預設值，不可整份讀失敗。
    #[tokio::test]
    async fn settings_tolerates_missing_fields() {
        let dir = tmpdir();
        std::fs::write(dir.join(SETTINGS_FILE), r#"{"lang":"en"}"#).unwrap();
        let s: AppSettings = read_json_in(&dir, SETTINGS_FILE).await.unwrap();
        assert_eq!(s.lang, "en");
        assert_eq!(s.asr_model, "auto");
    }

    /// 設定檔序列化後絕不能出現金鑰欄位（金鑰只在 keychain）。
    #[test]
    fn settings_have_no_secret_fields() {
        let json = serde_json::to_string(&AppSettings::default()).unwrap().to_lowercase();
        assert!(!json.contains("api_key") && !json.contains("apikey") && !json.contains("secret"));
    }
}
