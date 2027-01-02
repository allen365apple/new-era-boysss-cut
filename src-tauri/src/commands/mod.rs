// 最後更新：2027-01-02 14:59（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：對著麥克風說話變成文字
//! Tauri command 薄層：`AppState` + 設定 / ffmpeg / 媒體 / 專案 / 開啟路徑。
use std::path::PathBuf;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use parking_lot::{Mutex, RwLock};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, State};

use crate::error::{AppError, AppResult};
use crate::{ffmpeg, media, project, store};

pub struct AppState {
    pub http: reqwest::Client,
    /// 解析後的 ffmpeg / ffprobe 路徑快取；設定變更時清空重解析。
    pub ffmpeg: Arc<Mutex<Option<ffmpeg::FfmpegBins>>>,
    pub settings: Arc<RwLock<store::AppSettings>>,
    /// 可取消工作的旗標（key = job_id）：分析 / 輸出等長跑 ffmpeg 迴圈定期檢查。
    pub cancel_flags: Arc<Mutex<HashMap<String, Arc<AtomicBool>>>>,
    /// AI 助手進行中的問答背景任務（key = req_id）。取消時 abort 即終止 claude 子程序，
    /// HTTP 供應商則是 drop 掉 reqwest 串流關閉連線。
    pub agent_jobs: Arc<Mutex<HashMap<String, tauri::async_runtime::JoinHandle<()>>>>,
    /// HTTP 供應商（Anthropic / OpenAI 相容）的對話歷史（key = session id）。
    /// CLI 的 session 由 CLI 自己保管，走 HTTP 就得自己存 —— 每回合整串重送，
    /// 故 `llm::agent_loop::trim_history` 會修剪長度。App 關掉即消失（不落地）。
    pub llm_sessions: Arc<Mutex<HashMap<String, Vec<crate::llm::Message>>>>,
    /// 內建 MCP server 橋接（port / token / 工具目錄 / 等待中的工具呼叫）。
    pub mcp: Arc<crate::mcp::McpBridge>,
    /// 安裝檔內建的 ffmpeg 目錄（setup 時從 resource_dir 算出；dev / 未內建時為 None）。
    pub bundled_ffmpeg: Arc<RwLock<Option<std::path::PathBuf>>>,
    /// 進行中的錄音（key = job_id）：WebView 逐包送 PCM，這裡寫 wav。
    pub record_jobs: Arc<crate::record::RecordRegistry>,
    /// 每件工作新寫出來的檔：沒用上就收掉。
    pub made: Arc<crate::made::Made>,
}

impl AppState {
    pub fn new() -> Self {
        Self {
            http: reqwest::Client::builder()
                .user_agent(concat!("ai-podcast-cut/", env!("CARGO_PKG_VERSION")))
                .build()
                .expect("http client"),
            ffmpeg: Arc::new(Mutex::new(None)),
            settings: Arc::new(RwLock::new(store::AppSettings::default())),
            cancel_flags: Arc::new(Mutex::new(HashMap::new())),
            agent_jobs: Arc::new(Mutex::new(HashMap::new())),
            llm_sessions: Arc::new(Mutex::new(HashMap::new())),
            mcp: Arc::new(crate::mcp::McpBridge::new()),
            bundled_ffmpeg: Arc::new(RwLock::new(None)),
            record_jobs: Arc::new(crate::record::RecordRegistry::default()),
            made: Arc::default(),
        }
    }

    /// 取得（並快取）ffmpeg / ffprobe。
    pub async fn ffmpeg_bins(&self) -> AppResult<ffmpeg::FfmpegBins> {
        if let Some(b) = self.ffmpeg.lock().clone() {
            return Ok(b);
        }
        let custom = self.settings.read().ffmpeg_path.clone();
        let bundled = self.bundled_ffmpeg.read().clone();
        let b = ffmpeg::resolve(custom.as_deref(), bundled.as_deref())
            .await
            .ok_or_else(|| AppError::Ffmpeg("找不到 ffmpeg / ffprobe，請安裝或在設定指定路徑".into()))?;
        *self.ffmpeg.lock() = Some(b.clone());
        Ok(b)
    }

    pub fn cancel_flag(&self, job_id: &str) -> Arc<AtomicBool> {
        let flag = Arc::new(AtomicBool::new(false));
        self.cancel_flags.lock().insert(job_id.to_string(), flag.clone());
        flag
    }

    pub fn clear_flag(&self, job_id: &str) {
        self.cancel_flags.lock().remove(job_id);
    }

}

impl Default for AppState {
    fn default() -> Self {
        Self::new()
    }
}

/// 前端錯誤 / 除錯訊息 → stderr（tauri dev 終端可見）。
#[tauri::command]
pub fn client_log(msg: String) {
    eprintln!("[client] {msg}");
}

/// dev 煙霧測試用：只在 debug build 回環境變數（AICUT_DEV_OPEN / AICUT_DEV_ANALYZE）；release 一律 None。
#[tauri::command]
pub fn dev_env(name: String) -> Option<String> {
    if cfg!(debug_assertions) {
        std::env::var(name).ok().filter(|v| !v.trim().is_empty())
    } else {
        None
    }
}

/// 前端骨架屏完成首次繪製後呼叫：顯示主視窗（配合 tauri.conf.json 的 visible:false 消除白屏）。
#[tauri::command]
pub fn show_main_window(window: tauri::WebviewWindow) {
    let _ = window.show();
    let _ = window.set_focus();
}

// ---------------- 設定 ----------------

#[tauri::command]
pub fn settings_get(state: State<'_, AppState>) -> store::AppSettings {
    state.settings.read().clone()
}

#[tauri::command]
pub async fn settings_set(
    app: AppHandle,
    state: State<'_, AppState>,
    settings: store::AppSettings,
) -> AppResult<store::AppSettings> {
    store::write_json(&app, store::SETTINGS_FILE, &settings).await?;
    *state.settings.write() = settings.clone();
    *state.ffmpeg.lock() = None; // ffmpeg_path 可能變了 → 下次重解析
    Ok(settings)
}

#[derive(Serialize)]
pub struct AppPaths {
    pub config_dir: String,
    pub cache_dir: String,
}

#[tauri::command]
pub fn app_paths(app: AppHandle) -> AppResult<AppPaths> {
    Ok(AppPaths {
        config_dir: store::app_config_dir(&app)?.to_string_lossy().into_owned(),
        cache_dir: store::app_cache_dir(&app)?.to_string_lossy().into_owned(),
    })
}

// ---------------- ffmpeg / 媒體 ----------------

#[derive(Serialize)]
pub struct FfmpegStatus {
    pub found: bool,
    pub ffmpeg_path: Option<String>,
    pub ffprobe_path: Option<String>,
    pub version: Option<String>,
    pub source: Option<String>,
}

#[tauri::command]
pub async fn ffmpeg_detect(state: State<'_, AppState>, custom: Option<String>) -> AppResult<FfmpegStatus> {
    let custom = custom
        .filter(|s| !s.trim().is_empty())
        .or_else(|| state.settings.read().ffmpeg_path.clone());
    let bundled = state.bundled_ffmpeg.read().clone();
    match ffmpeg::resolve(custom.as_deref(), bundled.as_deref()).await {
        Some(b) => {
            *state.ffmpeg.lock() = Some(b.clone());
            Ok(FfmpegStatus {
                found: true,
                ffmpeg_path: Some(b.ffmpeg),
                ffprobe_path: Some(b.ffprobe),
                version: Some(b.version),
                source: Some(b.source),
            })
        }
        None => Ok(FfmpegStatus { found: false, ffmpeg_path: None, ffprobe_path: None, version: None, source: None }),
    }
}

#[tauri::command]
pub async fn media_probe(state: State<'_, AppState>, path: String) -> AppResult<ffmpeg::MediaProbe> {
    let bins = state.ffmpeg_bins().await?;
    ffmpeg::probe(&bins, &path).await
}

#[tauri::command]
pub async fn media_fingerprint(path: String) -> AppResult<String> {
    tokio::task::spawn_blocking(move || ffmpeg::fingerprint(&path))
        .await
        .map_err(|e| AppError::Io(e.to_string()))?
}

#[tauri::command]
pub fn media_cache_status(app: AppHandle, fingerprint: String) -> AppResult<media::CacheStatus> {
    Ok(media::cache_status(&media::media_dir(&app, &fingerprint)?))
}

#[derive(Serialize)]
pub struct PrepareResult {
    pub upload_path: String,
    pub cached: bool,
}

#[tauri::command]
pub async fn media_prepare(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
    fingerprint: String,
) -> AppResult<PrepareResult> {
    let bins = state.ffmpeg_bins().await?;
    let dir = media::media_dir(&app, &fingerprint)?;
    let (p, cached) = media::prepare_upload(&bins, &path, &dir).await?;
    Ok(PrepareResult { upload_path: p.to_string_lossy().into_owned(), cached })
}

/// 回二進位（ArrayBuffer）：格式見 media.rs `Analyzer::finish`。
#[tauri::command]
pub async fn media_analyze_local(
    app: AppHandle,
    state: State<'_, AppState>,
    job_id: String,
    path: String,
    fingerprint: String,
    duration_ms: u64,
) -> AppResult<tauri::ipc::Response> {
    let bins = state.ffmpeg_bins().await?;
    let dir = media::media_dir(&app, &fingerprint)?;
    let flag = state.cancel_flag(&job_id);
    let r = media::analyze_local(&app, &bins, &path, &dir, &job_id, duration_ms, flag).await;
    state.clear_flag(&job_id);
    Ok(tauri::ipc::Response::new(r?))
}

#[tauri::command]
pub fn media_cancel(state: State<'_, AppState>, job_id: String) {
    if let Some(f) = state.cancel_flags.lock().get(&job_id) {
        f.store(true, Ordering::Relaxed);
    }
}

#[tauri::command]
pub async fn media_cache_write_transcript(app: AppHandle, fingerprint: String, doc: serde_json::Value) -> AppResult<()> {
    let dir = media::media_dir(&app, &fingerprint)?;
    store::write_json_in(&dir, media::TRANSCRIPT_FILE, &doc).await
}

#[tauri::command]
pub async fn media_cache_read_transcript(app: AppHandle, fingerprint: String) -> AppResult<Option<serde_json::Value>> {
    let dir = media::media_dir(&app, &fingerprint)?;
    let p = dir.join(media::TRANSCRIPT_FILE);
    match tokio::fs::read(&p).await {
        Ok(b) => Ok(serde_json::from_slice(&b).ok()),
        Err(_) => Ok(None),
    }
}

#[tauri::command]
pub async fn media_cache_clear(app: AppHandle, fingerprint: Option<String>) -> AppResult<()> {
    let root = store::app_cache_dir(&app)?.join("media");
    let target = match fingerprint {
        Some(fp) => media::media_dir(&app, &fp)?,
        None => root,
    };
    if target.exists() {
        tokio::fs::remove_dir_all(&target).await?;
    }
    Ok(())
}



#[derive(Serialize)]
pub struct KeyStatus {
    pub present: bool,
    /// 末 4 碼提示（不是金鑰本身）。
    pub hint: Option<String>,
}

fn tail4(k: &str) -> String {
    let chars: Vec<char> = k.chars().collect();
    let n = chars.len().saturating_sub(4);
    chars[n..].iter().collect()
}











/// 新手教學練習場的示範錄音（編造的內容、合成的聲音，包在程式裡）。放到暫存資料夾，回路徑。
#[tauri::command]
pub fn practice_audio(app: AppHandle) -> AppResult<String> {
    const MP3: &[u8] = include_bytes!("../../resources/practice/practice.mp3");
    let dir = crate::store::app_cache_dir(&app)?.join("practice");
    std::fs::create_dir_all(&dir)?;
    let out = dir.join("practice.mp3");
    // 一樣大就是同一份：不重寫，媒體的暫存才接得上
    if std::fs::metadata(&out).map(|m| m.len()).ok() != Some(MP3.len() as u64) {
        std::fs::write(&out, MP3)?;
    }
    Ok(out.to_string_lossy().into_owned())
}

/// 把選取的一段切成 wav（放媒體快取目錄），給曲風轉換上傳用。
#[tauri::command]
pub async fn media_clip(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
    fingerprint: String,
    start_ms: f64,
    end_ms: f64,
) -> AppResult<String> {
    let bins = state.ffmpeg_bins().await?;
    let dir = media::media_dir(&app, &fingerprint)?;
    let out = dir.join(format!("clip-{}-{}.wav", start_ms.round() as i64, end_ms.round() as i64));
    media::clip_wav(&bins, &path, start_ms, end_ms, &out).await?;
    Ok(out.to_string_lossy().into_owned())
}

/// 多支麥克風對齊後併成一軌，回傳新檔路徑（放在第一軌旁邊）。
#[tauri::command]
pub async fn media_combine(
    state: State<'_, AppState>,
    srcs: Vec<String>,
    delays_ms: Vec<i64>,
    gates: Option<Vec<Option<media::GateSpec>>>,
    out_path: String,
) -> AppResult<String> {
    let bins = state.ffmpeg_bins().await?;
    let out = PathBuf::from(&out_path);
    let gates = gates.unwrap_or_default();
    media::combine_tracks(&bins, &srcs, &delays_ms, &gates, &out).await?;
    Ok(out_path)
}


// ---------------- ACE-Step 音樂生成 ----------------






// ---------------- 時間軸的聲音 ----------------

/// 播放前先準備好：不是 48 kHz WAV 的要先解碼，長的檔案會花幾秒。
#[tauri::command]
pub async fn pcm_prepare(app: AppHandle, state: State<'_, AppState>, path: String) -> AppResult<()> {
    crate::pcm::ready(&app, state.ffmpeg_bins(), &path).await.map(|_| ())
}

/// 讀一段聲音：48 kHz、左右交錯的 f32（little endian）。檔案以外是 0。
#[tauri::command]
pub async fn pcm_read(app: AppHandle, state: State<'_, AppState>, path: String, start: i64, frames: u32) -> AppResult<tauri::ipc::Response> {
    let file = crate::pcm::ready(&app, state.ffmpeg_bins(), &path).await?;
    let n = frames.min(crate::pcm::SR * 20) as usize;
    let bytes = tokio::task::spawn_blocking(move || -> AppResult<Vec<u8>> {
        let mut out = vec![0f32; n * 2];
        crate::pcm::Reader::open(&file)?.ok_or_else(|| AppError::Invalid("讀不到聲音".into()))?.read(start, &mut out)?;
        Ok(out.iter().flat_map(|v| v.to_le_bytes()).collect())
    })
    .await
    .map_err(|e| AppError::Io(e.to_string()))??;
    Ok(tauri::ipc::Response::new(bytes))
}

// ---------------- 輸出 ----------------

#[tauri::command]
pub async fn render_start(app: AppHandle, state: State<'_, AppState>, job_id: String, plan: crate::render::RenderPlan) -> AppResult<()> {
    let bins = state.ffmpeg_bins().await?;
    let work_dir = store::app_cache_dir(&app)?.join("render");
    tokio::fs::create_dir_all(&work_dir).await?;
    let flag = state.cancel_flag(&job_id);
    let flags = state.cancel_flags.clone();
    let app2 = app.clone();
    tauri::async_runtime::spawn(async move {
        let done = crate::render::run(app2.clone(), bins, plan, work_dir, job_id.clone(), flag).await;
        flags.lock().remove(&job_id);
        let _ = app2.emit("render-done", done);
    });
    Ok(())
}

/// 這份錄音安靜時的頻譜，播放時降噪要用；輸出用的是同一份。
#[tauri::command]
pub async fn sound_noise(app: AppHandle, state: State<'_, AppState>, path: String, channels: u32) -> AppResult<Vec<f32>> {
    let file = crate::pcm::ready(&app, state.ffmpeg_bins(), &path).await?;
    tokio::task::spawn_blocking(move || crate::sound::noise_of(&file, channels.clamp(1, 2) as usize)).await.map_err(|e| AppError::Io(e.to_string()))?
}

/// 這份錄音哪裡破音。parts 有給就只查那幾段修過之後的樣子，一段回一份。
#[tauri::command]
pub async fn clip_scan(app: AppHandle, state: State<'_, AppState>, path: String, parts: Option<Vec<crate::clips::Part>>) -> AppResult<Vec<Vec<crate::clips::Spot>>> {
    let file = crate::pcm::ready(&app, state.ffmpeg_bins(), &path).await?;
    let Some(parts) = parts else {
        return tokio::task::spawn_blocking(move || crate::clips::scan(&file).map(|s| vec![s])).await.map_err(|e| AppError::Io(e.to_string()))?;
    };
    let bins = state.ffmpeg_bins().await?;
    let mut out = Vec::with_capacity(parts.len());
    for p in &parts {
        out.push(crate::clips::scan_wet(&bins, &file, p).await?);
    }
    Ok(out)
}

#[derive(Debug, Deserialize)]
pub struct SoundJob {
    clips: Vec<crate::timeline::MixClip>,
    channels: u32,
    #[serde(default)]
    sound: crate::sound::SoundPlan,
}

/// 準備好來源檔，在背景算。
async fn with_show<T: Send + 'static>(app: &AppHandle, state: &State<'_, AppState>, job: SoundJob, f: impl FnOnce(&crate::sound::Show) -> AppResult<T> + Send + 'static) -> AppResult<T> {
    let bins = state.ffmpeg_bins().await?;
    let files = crate::render::prepare(app, &bins, &job.clips).await?;
    tokio::task::spawn_blocking(move || {
        let ch = job.channels.clamp(1, 2) as usize;
        let noise = crate::render::noise_for(&job.clips, &files, ch)?;
        f(&crate::sound::Show { clips: &job.clips, files: &files, ch, total: crate::timeline::total_frames(&job.clips), sound: &job.sound, noise, voice: None })
    })
    .await
    .map_err(|e| AppError::Io(e.to_string()))?
}

/// 這組設定要開多大聲才到目標（給了 gain_db 就只回會是多大聲）。
#[tauri::command]
pub async fn sound_measure(app: AppHandle, state: State<'_, AppState>, job: SoundJob, target_lufs: f64, true_peak_dbtp: f64, gain_db: Option<f64>) -> AppResult<crate::sound::Fit> {
    with_show(&app, &state, job, move |s| crate::sound::measure(s, target_lufs, true_peak_dbtp, gain_db)).await
}

/// 自動調整前先聽一遍：底噪、說話多大聲、忽大忽小的程度。
#[tauri::command]
pub async fn sound_listen(app: AppHandle, state: State<'_, AppState>, job: SoundJob) -> AppResult<Option<crate::sound::Heard>> {
    with_show(&app, &state, job, crate::sound::listen).await
}

/// 範圍濾波的 A/B 試聽：對來源檔直接切一段，dry / wet 各一份 mp3 放在媒體快取的 fx/ 下。
#[tauri::command]
pub async fn fx_preview(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
    fingerprint: String,
    start_ms: f64,
    end_ms: f64,
    chain: Vec<crate::fx::RangeFx>,
    key: String,
) -> AppResult<crate::fx::PreviewPair> {
    let bins = state.ffmpeg_bins().await?;
    let dir = media::media_dir(&app, &fingerprint)?.join("fx");
    let safe_key: String = key.chars().filter(|c| c.is_ascii_alphanumeric()).take(32).collect();
    if safe_key.is_empty() {
        return Err(AppError::Invalid("key 無效".into()));
    }
    crate::fx::preview(&bins, &path, start_ms, end_ms, &chain, &dir, &safe_key).await
}

/// 頻譜圖：畫面看哪一段就出哪一段的 PNG（快取在媒體目錄的 spec/）。
#[tauri::command]
pub async fn media_spectrogram(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
    fingerprint: String,
    start_ms: f64,
    end_ms: f64,
    w: u32,
    h: u32,
    palette: String,
) -> AppResult<String> {
    let bins = state.ffmpeg_bins().await?;
    let dir = media::media_dir(&app, &fingerprint)?.join("spec");
    let p = crate::spectrum::spectrogram_png(&bins, &path, start_ms, end_ms, w, h, &palette, &dir).await?;
    Ok(p.to_string_lossy().into_owned())
}

/// 選取的平均功率譜（嗡聲偵測用）。
#[tauri::command]
pub async fn media_spectrum(state: State<'_, AppState>, path: String, start_ms: f64, end_ms: f64, n: Option<u32>) -> AppResult<crate::spectrum::Spectrum> {
    let bins = state.ffmpeg_bins().await?;
    crate::spectrum::spectrum_of_range(&bins, &path, start_ms, end_ms, n.unwrap_or(8192).clamp(256, 65536) as usize).await
}

/// 轉檔一個檔（批次由前端逐檔呼叫：一個失敗不影響其他）。
#[tauri::command]
pub async fn convert_file(state: State<'_, AppState>, spec: crate::convert::ConvertSpec) -> AppResult<crate::convert::ConvertDone> {
    let bins = state.ffmpeg_bins().await?;
    let probe = ffmpeg::probe(&bins, &spec.src).await.ok();
    let has_chapters = crate::convert::count_chapters(&bins, &spec.src).await > 0;
    crate::convert::convert_file(&bins, &spec, probe.as_ref().and_then(|p| p.audio.as_ref()), has_chapters).await
}

/// 幾個檔接成一個（48k 24-bit wav）。有給 job_id 的可以用 `media_cancel` 取消，寫好的檔也會記著（`job_settle`）。
#[tauri::command]
pub async fn merge_files(state: State<'_, AppState>, spec: crate::merge::MergeSpec, job_id: Option<String>) -> AppResult<crate::merge::MergeDone> {
    let bins = state.ffmpeg_bins().await?;
    let Some(id) = job_id else { return crate::merge::merge_files(&bins, &spec, &AtomicBool::new(false)).await };
    let flag = state.cancel_flag(&id);
    let new = crate::made::fresh(std::iter::once(spec.out_path.as_str()));
    let r = crate::merge::merge_files(&bins, &spec, &flag).await;
    state.clear_flag(&id);
    if r.is_ok() {
        state.made.note(&id, new);
    }
    r
}

/// 接錄音結束了：keep = 接上了，這次寫的檔留著；不然（取消、沒接成）把這次新寫的收掉。
#[tauri::command]
pub async fn job_settle(state: State<'_, AppState>, job_id: String, keep: bool) -> AppResult<()> {
    let made = state.made.clone();
    tokio::task::spawn_blocking(move || made.settle(&job_id, keep)).await.map_err(|e| AppError::Io(e.to_string()))
}

#[derive(Serialize, Clone)]
struct StemsProgress {
    job_id: String,
    pct: f64,
}

/// 進度一秒最多講十次：一塊 16384 格，整份錄音有上萬塊。
fn stems_progress(app: AppHandle, job_id: String) -> impl FnMut(f64) {
    let mut last = std::time::Instant::now() - std::time::Duration::from_secs(1);
    move |pct| {
        if pct >= 100.0 || last.elapsed().as_millis() >= 100 {
            last = std::time::Instant::now();
            let _ = app.emit("stems-progress", StemsProgress { job_id: job_id.clone(), pct });
        }
    }
}

/// 分軌錄音：每個聲道最大聲到哪（都沒聲音的就是空聲道）。被取消回 null。
#[tauri::command]
pub async fn stems_scan(app: AppHandle, state: State<'_, AppState>, job_id: String, paths: Vec<String>) -> AppResult<Option<crate::stems::Scan>> {
    let flag = state.cancel_flag(&job_id);
    let id = job_id.clone();
    let r = tokio::task::spawn_blocking(move || crate::stems::scan(&paths, &flag, stems_progress(app, id))).await.map_err(|e| AppError::Io(e.to_string()));
    state.clear_flag(&job_id);
    r?
}

/// 分軌錄音：把要的聲道拆成各自的 WAV。被取消回 null。
#[tauri::command]
pub async fn stems_extract(app: AppHandle, state: State<'_, AppState>, job_id: String, paths: Vec<String>, picks: Vec<crate::stems::Pick>) -> AppResult<Option<Vec<String>>> {
    let flag = state.cancel_flag(&job_id);
    let id = job_id.clone();
    let new = crate::made::fresh(picks.iter().map(|p| p.out.as_str()));
    let r = tokio::task::spawn_blocking(move || crate::stems::extract(&paths, &picks, &flag, stems_progress(app, id))).await.map_err(|e| AppError::Io(e.to_string()));
    state.clear_flag(&job_id);
    let r = r?;
    if matches!(r, Ok(Some(_))) {
        state.made.note(&job_id, new);
    }
    r
}

/// 時間對齊：把 dub 依分段速率扭到 guide 的時間軸，輸出 wav。
#[tauri::command]
pub async fn align_render(state: State<'_, AppState>, spec: crate::align::AlignSpec) -> AppResult<crate::align::AlignDone> {
    let bins = state.ffmpeg_bins().await?;
    crate::align::render(&bins, &spec).await
}

/// 對齊試聽：guide 與另一軌同一段疊在一起或左右分開，回 mp3 路徑（快取在媒體目錄 align/）。
#[tauri::command]
pub async fn align_preview(app: AppHandle, state: State<'_, AppState>, guide: String, other: String, fingerprint: String, start_ms: f64, dur_ms: f64, split: bool, key: String) -> AppResult<String> {
    let bins = state.ffmpeg_bins().await?;
    let safe_key: String = key.chars().filter(|c| c.is_ascii_alphanumeric()).take(32).collect();
    let out = media::media_dir(&app, &fingerprint)?.join("align").join(format!("ab-{}-{}.mp3", safe_key, if split { "split" } else { "sum" }));
    if !out.is_file() {
        crate::align::preview_pair(&bins, &guide, &other, start_ms, dur_ms, split, &out).await?;
    }
    Ok(out.to_string_lossy().into_owned())
}

// ---------------- 錄音 ----------------

#[tauri::command]
pub fn record_start(state: State<'_, AppState>, job_id: String, out_path: String, sample_rate: u32, channels: u32) -> AppResult<()> {
    crate::record::start(&state.record_jobs, &job_id, &out_path, sample_rate, channels)
}

/// 一包 f32le PCM（raw body），job id 在 `x-job` header。回累計 frame 數。
#[tauri::command]
pub fn record_write(state: State<'_, AppState>, request: tauri::ipc::Request<'_>) -> AppResult<u64> {
    let job = request
        .headers()
        .get("x-job")
        .and_then(|v| v.to_str().ok())
        .ok_or_else(|| AppError::Invalid("缺 x-job header".into()))?
        .to_string();
    let body = match request.body() {
        tauri::ipc::InvokeBody::Raw(b) => b.as_slice(),
        _ => return Err(AppError::Invalid("record_write 要 raw body".into())),
    };
    crate::record::write(&state.record_jobs, &job, body)
}

#[tauri::command]
pub fn record_stop(state: State<'_, AppState>, job_id: String) -> AppResult<crate::record::RecordDone> {
    crate::record::stop(&state.record_jobs, &job_id)
}

#[tauri::command]
pub fn record_cancel(state: State<'_, AppState>, job_id: String) {
    crate::record::cancel(&state.record_jobs, &job_id)
}

#[tauri::command]
pub fn render_cancel(state: State<'_, AppState>, job_id: String) {
    if let Some(f) = state.cancel_flags.lock().get(&job_id) {
        f.store(true, Ordering::Relaxed);
    }
}

// ---------------- 專案 ----------------

#[tauri::command]
pub async fn project_save(app: AppHandle, path: String, doc: serde_json::Value) -> AppResult<()> {
    // 蓋掉之前先留舊的（十分鐘一份）。留不成只記下來，不能擋住存檔
    if let (Some(key), Ok(root)) = (crate::versions::key_of(&doc), store::app_config_dir(&app)) {
        let p = std::path::PathBuf::from(&path);
        match tokio::task::spawn_blocking(move || crate::versions::keep(&root, &key, &p, Some(chrono::Utc::now().timestamp_millis() as u64))).await {
            Ok(Ok(_)) => {}
            Ok(Err(e)) => eprintln!("[versions] {e}"),
            Err(e) => eprintln!("[versions] {e}"),
        }
    }
    project::save(&path, &doc).await
}

/// 這一集留著的舊版本，新的在前。key = 第一個媒體的 id。
#[tauri::command]
pub async fn project_versions(app: AppHandle, key: String) -> AppResult<Vec<crate::versions::Version>> {
    crate::versions::list(&store::app_config_dir(&app)?, &key)
}

/// 把 path 這份專案換成舊版本；換之前現在的樣子也會留一份。
#[tauri::command]
pub async fn project_version_restore(app: AppHandle, path: String, key: String, name: String) -> AppResult<()> {
    let root = store::app_config_dir(&app)?;
    tokio::task::spawn_blocking(move || crate::versions::restore(&root, &key, &name, std::path::Path::new(&path)))
        .await
        .map_err(|e| AppError::Storage(e.to_string()))?
}

/// 寫一份純文字檔（節目筆記的 .md）。
///
/// 只做這一件事：建好上層資料夾、以 UTF-8 覆寫。**不加 BOM** ——
/// Markdown 帶 BOM 的話很多靜態網站產生器會把第一行的 `#` 當成內文。
#[tauri::command]
pub async fn write_text_file(path: String, content: String) -> AppResult<()> {
    let p = std::path::PathBuf::from(&path);
    if let Some(dir) = p.parent() {
        tokio::fs::create_dir_all(dir).await.map_err(|e| AppError::Io(format!("建立資料夾失敗：{e}")))?;
    }
    tokio::fs::write(&p, content.as_bytes()).await.map_err(|e| AppError::Io(format!("寫入失敗：{e}")))?;
    Ok(())
}

/// 別的剪輯軟體匯出的時間軸檔（.xml / .drt）讀成文字，由前端解析。
#[tauri::command]
pub async fn timeline_file_read(path: String) -> AppResult<Vec<crate::interchange::Doc>> {
    tokio::task::spawn_blocking(move || crate::interchange::read(&path)).await.map_err(|e| AppError::Io(e.to_string()))?
}

/// 語音辨識的程式裝好了沒（沒有的話第一次辨識會自己裝）。
#[tauri::command]
pub async fn local_asr_ready(app: AppHandle) -> bool {
    crate::local_asr::ready(&app).await
}

/// 電腦裡有哪些語音模型、會用哪一個、可以下載哪些。
#[tauri::command]
pub async fn local_asr_models(state: State<'_, AppState>, app: AppHandle) -> AppResult<crate::asr_models::ModelList> {
    let s = state.settings.read().clone();
    crate::local_asr::list_models(&app, &s).await
}

/// 把電腦裡的語音模型都找出來；給了資料夾就只看那裡。
#[tauri::command]
pub async fn local_asr_find(app: AppHandle, dir: Option<String>) -> AppResult<Vec<crate::asr_models::Seen>> {
    crate::local_asr::find_models(&app, dir.as_deref().map(std::path::Path::new)).await
}

/// 本機分離（demucs）：python 與套件就緒了嗎。
#[tauri::command]
pub async fn local_separate_detect() -> crate::local_separate::LocalSeparateStatus {
    crate::local_separate::detect().await
}

/// 本機分離的安裝指令（畫面上先給人看過再按）。
#[tauri::command]
pub fn local_separate_install_command() -> Vec<String> {
    crate::local_separate::install_args()
}

#[tauri::command]
pub async fn local_separate_install(app: tauri::AppHandle, job_id: String) -> AppResult<bool> {
    crate::local_separate::install(app, job_id).await
}

/// 用本機 demucs 把音檔分成人聲 / 伴奏（或四軌）。
#[tauri::command]
pub async fn local_separate_run(
    app: tauri::AppHandle,
    job_id: String,
    path: String,
    stems: String,
    out_dir: Option<String>,
) -> AppResult<Vec<crate::local_separate::SeparateStem>> {
    crate::local_separate::separate(app, job_id, path, stems, out_dir).await
}

/// 用本機 faster-whisper 轉寫。缺程式或模型會先裝好；進度走 `local-asr`，`media_cancel` 會真的停。
#[tauri::command]
pub async fn local_asr_transcribe(state: State<'_, AppState>, app: AppHandle, job_id: String, audio_path: String) -> AppResult<serde_json::Value> {
    let cancel = state.cancel_flag(&job_id);
    let job = crate::local_asr::Job { app, id: job_id.clone(), settings: state.settings.read().clone(), cancel: &cancel };
    let r = crate::local_asr::transcribe(job, audio_path).await;
    state.clear_flag(&job_id);
    r
}

/// 按下麥克風：先把模型載入好。缺東西就回還缺什麼。
#[tauri::command]
pub async fn dictate_open(state: State<'_, AppState>, app: AppHandle, job_id: String, hint: String) -> AppResult<Option<crate::dictate::Need>> {
    let s = state.settings.read().clone();
    crate::dictate::open(app, s, job_id, hint).await
}

/// 說完了：16 kHz 單聲道 16-bit 的聲音（raw body），job id 在 `x-job` header。回文字，沒聽到人說話回空的。
#[tauri::command]
pub async fn dictate_finish(request: tauri::ipc::Request<'_>) -> AppResult<String> {
    let id = request.headers().get("x-job").and_then(|v| v.to_str().ok()).ok_or_else(|| AppError::Invalid("缺 x-job header".into()))?.to_string();
    let tauri::ipc::InvokeBody::Raw(pcm) = request.body() else { return Err(AppError::Invalid("dictate_finish 要 raw body".into())) };
    crate::dictate::finish(&id, pcm.clone()).await
}

#[tauri::command]
pub fn dictate_cancel(job_id: String) {
    crate::dictate::cancel(&job_id);
}

/// 下載麥克風要用的辨識程式和模型；用 `media_cancel` 取消，進度走 `local-asr`。
#[tauri::command]
pub async fn dictate_setup(state: State<'_, AppState>, app: AppHandle, job_id: String) -> AppResult<()> {
    let cancel = state.cancel_flag(&job_id);
    let job = crate::local_asr::Job { app, id: job_id.clone(), settings: state.settings.read().clone(), cancel: &cancel };
    let r = crate::dictate::setup(job).await;
    state.clear_flag(&job_id);
    r
}

/// 匯入現成的 SRT / VTT：文字照用，只把每個字對到音檔上。
#[tauri::command]
pub async fn local_asr_align(state: State<'_, AppState>, app: AppHandle, job_id: String, audio_path: String, subtitle_path: String) -> AppResult<serde_json::Value> {
    let cancel = state.cancel_flag(&job_id);
    let job = crate::local_asr::Job { app, id: job_id.clone(), settings: state.settings.read().clone(), cancel: &cancel };
    let r = crate::local_asr::align(job, audio_path, subtitle_path).await;
    state.clear_flag(&job_id);
    r
}

#[tauri::command]
pub async fn project_load(path: String) -> AppResult<serde_json::Value> {
    project::load(&path).await
}

// ---------------- 開啟 ----------------

#[tauri::command]
pub fn open_path(path: String) -> AppResult<()> {
    let p = std::path::PathBuf::from(&path);
    if !p.exists() {
        return Err(AppError::NotFound(path));
    }
    crate::proc::reveal(&p);
    Ok(())
}

#[tauri::command]
pub fn open_external(url: String) -> AppResult<()> {
    let u = url.trim();
    if !(u.starts_with("http://") || u.starts_with("https://")) {
        return Err(AppError::Invalid("僅允許開啟 http / https 連結".into()));
    }
    crate::proc::open_url(u);
    Ok(())
}

/// 團隊共用的詞表與上架規則包：手上現有的那一份（不連網路）。
#[tauri::command]
pub async fn team_read(app: AppHandle) -> AppResult<crate::team::Files> {
    Ok(crate::team::read(&crate::team::dir(&app)?).await)
}

/// 去抓最新的共用詞表與規則包；有變才寫檔。沒設定來源的電腦什麼都不抓。
#[tauri::command]
pub async fn team_sync(app: AppHandle) -> AppResult<crate::team::Synced> {
    Ok(crate::team::sync(&crate::team::dir(&app)?).await)
}

/// 節目內建的開頭、中場配樂：第一次用到時寫到設定資料夾，之後都用那一份。
/// 專案檔記的是路徑，所以要是磁碟上固定的檔，不能只留在程式裡。已經有的不蓋掉。
#[tauri::command]
pub async fn show_music(app: AppHandle, kind: String) -> AppResult<String> {
    let bytes: &[u8] = match kind.as_str() {
        "opening" => include_bytes!("../../resources/music/opening.mp3"),
        "break" => include_bytes!("../../resources/music/break.mp3"),
        _ => return Err(AppError::Invalid("沒有這首配樂".into())),
    };
    let dir = store::app_config_dir(&app)?.join("show-music");
    place_music(&dir, &kind, bytes).await.map(|p| p.to_string_lossy().into_owned())
}

async fn place_music(dir: &std::path::Path, kind: &str, bytes: &[u8]) -> AppResult<std::path::PathBuf> {
    let io = |e: std::io::Error| AppError::Io(format!("配樂寫入失敗：{e}"));
    let to = dir.join(format!("{kind}.mp3"));
    // 大小不對多半是上次寫到一半，重寫
    if tokio::fs::metadata(&to).await.is_ok_and(|m| m.len() == bytes.len() as u64) {
        return Ok(to);
    }
    tokio::fs::create_dir_all(dir).await.map_err(io)?;
    let part = dir.join(format!("{kind}.mp3.part"));
    tokio::fs::write(&part, bytes).await.map_err(io)?;
    tokio::fs::rename(&part, &to).await.map_err(io)?;
    Ok(to)
}

/// 這台電腦能不能傳剪輯經驗（有沒有設定收件口）。
#[tauri::command]
pub async fn notes_on(app: AppHandle) -> AppResult<bool> {
    Ok(crate::notes::on(&crate::team::dir(&app)?).await)
}

/// 把一集的剪輯經驗交給團隊的收件口。
#[tauri::command]
pub async fn notes_send(app: AppHandle, text: String) -> AppResult<crate::notes::Outcome> {
    crate::notes::send(&crate::team::dir(&app)?, &text).await
}

/// 回報問題：經團隊的收件口開成公開的 issue。
#[tauri::command]
pub async fn report_send(app: AppHandle, kind: String, title: String, body: String) -> AppResult<crate::notes::Reply> {
    crate::notes::report(&crate::team::dir(&app)?, &kind, &title, &body).await
}

/// 回報的那一則在 GitHub 上處理到哪了；問不到就是 None。
#[tauri::command]
pub async fn report_state(number: u64) -> AppResult<Option<crate::notes::Progress>> {
    Ok(crate::notes::report_state(number).await)
}

/// 剪輯守則。sync = 先去抓最新的。
#[tauri::command]
pub async fn notes_guide(app: AppHandle, sync: bool) -> AppResult<Option<String>> {
    let dir = crate::team::dir(&app)?;
    Ok(if sync { crate::notes::sync_guide(&dir).await } else { crate::notes::guide(&dir).await })
}

/// 有沒有比手上更新的一版。自己編的版本沒有版本編號，一律回「不檢查」。
#[tauri::command]
pub async fn update_check() -> AppResult<crate::update::Status> {
    Ok(crate::update::check().await)
}

/// 換上最新的一版：跑安裝程式，它會關掉這個程式再打開新的。
#[tauri::command]
pub fn update_apply(app: AppHandle) -> AppResult<()> {
    crate::update::apply(&crate::store::app_config_dir(&app)?)
}

/// 一批路徑存不存在（轉檔輸出 / 錄音 take / 對齊檔撞名用）。前端在決定檔名前先問一次，
/// 不然 `.part` → rename 會把磁碟上已經有的檔靜靜蓋掉（媒體清單裡沒有 ≠ 磁碟上沒有）。
#[tauri::command]
pub async fn paths_exist(paths: Vec<String>) -> AppResult<Vec<bool>> {
    let mut out = Vec::with_capacity(paths.len());
    for p in &paths {
        out.push(tokio::fs::metadata(p).await.is_ok());
    }
    Ok(out)
}

#[cfg(test)]
mod paths_exist_tests {
    #[tokio::test]
    async fn reports_existing_and_missing() {
        let dir = std::env::temp_dir().join(format!("aicut-pe-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let a = dir.join("a.wav");
        std::fs::write(&a, b"x").unwrap();
        let b = dir.join("b.wav");
        let r = super::paths_exist(vec![a.to_string_lossy().into_owned(), b.to_string_lossy().into_owned(), String::new()]).await.unwrap();
        assert_eq!(r, vec![true, false, false]);
        let _ = std::fs::remove_dir_all(&dir);
    }
}

#[cfg(test)]
mod show_music_tests {
    #[tokio::test]
    async fn writes_once_and_repairs_a_broken_copy() {
        let dir = std::env::temp_dir().join(format!("aicut-sm-{}", uuid::Uuid::new_v4()));
        let p = super::place_music(&dir, "opening", b"abcd").await.unwrap();
        assert_eq!(std::fs::read(&p).unwrap(), b"abcd");
        // 寫到一半的補好；已經完整的不再碰
        std::fs::write(&p, b"ab").unwrap();
        super::place_music(&dir, "opening", b"abcd").await.unwrap();
        assert_eq!(std::fs::read(&p).unwrap(), b"abcd");
        std::fs::write(&p, b"wxyz").unwrap();
        super::place_music(&dir, "opening", b"abcd").await.unwrap();
        assert_eq!(std::fs::read(&p).unwrap(), b"wxyz");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
