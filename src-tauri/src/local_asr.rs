//! 最後更新：2027-01-02 14:58（台北時間）
//! 誰幫忙的：Claude Code（Claude Opus 5.6）
//! 修改摘要：辨識的準備步驟也給麥克風（dictate.rs）用
//!
//! 本機語音辨識（faster-whisper）：不上傳、不需要金鑰。
//!
//! 一次辨識 = 準備程式 → 準備模型 → 跑 Python 腳本。前兩步有了就跳過，沒有就自己裝，
//! 裝在這個 App 自己的資料夾，不動使用者的 Python。
//!
//! **Python 腳本是執行期寫到設定目錄的**，不打包成資源：
//! 這樣腳本永遠跟著這個執行檔的版本走，不會出現「App 更新了但殘留舊腳本」的情況。
//!
//! **長檔踩過一個很難查的坑**，兩個地方都要留著：
//! 1. Windows 上 python 寫進「管線」用的是 ANSI 代碼頁（zh-TW 是 cp950），不是 UTF-8。
//!    sidecar 用 `ensure_ascii=False` 輸出中文，所以 bytes 不是合法 UTF-8。
//!    → `proc::cmd` 一律設 `PYTHONIOENCODING=utf-8`。
//! 2. 讀取迴圈不能寫成 `while let Ok(Some(..))` —— 一行讀不動就結束迴圈，
//!    之後沒有人讀 stdout，管線塞滿、python 卡在 flush，最後以結束碼 120 退出。
//!    短檔看不出來（寫不滿 64 KB），16 分鐘的節目必掛，而且中間的進度事件一直被丟掉。

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::AtomicBool;
use std::sync::OnceLock;

use serde::Serialize;
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncBufRead, AsyncBufReadExt, AsyncReadExt, BufReader};
use tokio::process::Command;

use crate::asr_models::{self as models, Want};
use crate::error::{AppError, AppResult};
use crate::proc;
use crate::store::AppSettings;

const COMMON: &str = include_str!("asr_common.py");
/// 別的程式的 ggml 模型，載入時換成這裡的排法。
const ADOPT: &str = include_str!("adopt_ggml.py");
const TRANSCRIBE: &str = include_str!("local_asr.py");
/// 匯入現成的 SRT / VTT：文字照用，只算每個字的時間。
const ALIGN: &str = include_str!("align_transcript.py");

/// 每個都釘住：量過速度與結果的是這一組。只釘 faster-whisper 的話，裝到新版 av（17 以後）會連音檔都打不開。
const PACKAGES: [&str; 7] =
    ["faster-whisper==1.2.1", "ctranslate2==4.9.5", "av==16.1.0", "onnxruntime==1.32.0", "tokenizers==0.23.3", "huggingface-hub==2.8.0", "numpy==2.5.5"];

/// 裝好了沒：只問找不找得到、版本合不合，不真的 import —— 那會把整個 ctranslate2 載進來，只為了畫一個勾不值得。
const PROBE: &str = "import importlib.util as u, importlib.metadata as m, sys; \
sys.exit(0 if u.find_spec('faster_whisper') and u.find_spec('ctranslate2') and int(m.version('av').split('.')[0]) < 17 else 1)";

/// 進度走 `local-asr`。event："engine"（裝程式）、"download"（抓模型）、"status"、"progress"、"done"、"error"。
#[derive(Serialize, Clone, Default)]
struct AsrEvent {
    job_id: String,
    event: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    message: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pct: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    done_mb: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    total_mb: Option<u64>,
}

/// 一次辨識用到的東西。
pub struct Job<'a> {
    pub app: AppHandle,
    pub id: String,
    pub settings: AppSettings,
    pub cancel: &'a AtomicBool,
}

impl Job<'_> {
    fn tell(&self, event: &str, f: impl FnOnce(&mut AsrEvent)) {
        let mut e = AsrEvent { job_id: self.id.clone(), event: event.into(), ..Default::default() };
        f(&mut e);
        let _ = self.app.emit("local-asr", e);
    }
}

// ---- 程式（Python + faster-whisper） ----

fn engine_dir(app: &AppHandle) -> AppResult<PathBuf> {
    Ok(crate::store::app_config_dir(app)?.join("speech"))
}

fn own_python(dir: &Path) -> PathBuf {
    dir.join(if cfg!(windows) { "venv/Scripts/python.exe" } else { "venv/bin/python" })
}

/// 找一個裝好 faster-whisper 的 python：指定的 → 自己裝的 → 系統的。
async fn find_engine(dir: &Path) -> Option<String> {
    let mut cand: Vec<String> = std::env::var("AICUT_PYTHON").ok().filter(|p| !p.trim().is_empty()).into_iter().collect();
    cand.push(own_python(dir).to_string_lossy().into_owned());
    for name in ["python3", "python", "py"] {
        cand.extend(proc::which(name).await.into_iter().take(1));
    }
    for py in cand {
        let mut c = proc::cmd(&py);
        c.args(["-c", PROBE]);
        if proc::probe(c).await.is_some_and(|r| r.0) {
            return Some(py);
        }
    }
    None
}

/// 裝好的辨識程式在哪；還沒裝回 None，不會去裝。
pub(crate) async fn python(app: &AppHandle) -> Option<String> {
    find_engine(&engine_dir(app).ok()?).await
}

/// 語音辨識的程式裝好了沒。
pub async fn ready(app: &AppHandle) -> bool {
    python(app).await.is_some()
}

/// 跑一個安裝步驟；失敗時把它自己說的原因帶回來。
async fn step(mut c: Command, cancel: &AtomicBool) -> AppResult<()> {
    c.stdout(Stdio::null()).stderr(Stdio::piped()).kill_on_drop(true);
    let mut child = c.spawn().map_err(|e| AppError::Agent(format!("安裝語音辨識失敗：{e}")))?;
    let mut err = child.stderr.take().expect("stderr");
    let said = tokio::spawn(async move {
        let mut v = Vec::new();
        let _ = err.read_to_end(&mut v).await;
        String::from_utf8_lossy(&v).into_owned()
    });
    let status = tokio::select! {
        s = child.wait() => s?,
        _ = models::canceled(cancel) => return Err(AppError::Canceled),
    };
    if status.success() {
        return Ok(());
    }
    let said = said.await.unwrap_or_default();
    let why = said.lines().map(str::trim).rfind(|l| !l.is_empty()).unwrap_or("").chars().take(200).collect::<String>();
    Err(AppError::Agent(format!("安裝語音辨識失敗：{}", if why.is_empty() { "沒有說明原因".into() } else { why })))
}

/// 裝在自己的資料夾：用 uv 帶一個專用的 Python，不需要也不影響使用者電腦上的 Python。
async fn install_engine(dir: &Path, cancel: &AtomicBool) -> AppResult<String> {
    tokio::fs::create_dir_all(dir).await.map_err(|e| AppError::Storage(format!("建立資料夾失敗：{e}")))?;
    let uv = match proc::which("uv").await.into_iter().next() {
        Some(p) => PathBuf::from(p),
        None => {
            // uv 官方的安裝指令；UV_UNMANAGED_INSTALL = 只放進這個資料夾，不動使用者的 PATH
            let bin = dir.join("bin");
            let exe = bin.join(if cfg!(windows) { "uv.exe" } else { "uv" });
            if !exe.is_file() {
                let mut c;
                if cfg!(windows) {
                    c = proc::cmd("powershell");
                    c.args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", "irm https://astral.sh/uv/install.ps1 | iex"]);
                } else {
                    c = proc::cmd("bash");
                    c.args(["-c", "set -o pipefail; curl -fsSL https://astral.sh/uv/install.sh | sh"]);
                }
                c.env("UV_UNMANAGED_INSTALL", &bin);
                step(c, cancel).await?;
            }
            exe
        }
    };
    let uv_cmd = || {
        let mut c = proc::cmd(&uv.to_string_lossy());
        c.env("UV_PYTHON_INSTALL_DIR", dir.join("python")).env("UV_CACHE_DIR", dir.join("cache")).env("UV_PYTHON_PREFERENCE", "only-managed").arg("--no-config");
        c
    };
    let py = own_python(dir);
    let mut c = uv_cmd();
    c.args(["venv", "--clear", "--python", "3.12"]).arg(dir.join("venv"));
    step(c, cancel).await?;
    let mut c = uv_cmd();
    c.args(["pip", "install", "--python"]).arg(&py).args(PACKAGES);
    step(c, cancel).await?;
    Ok(py.to_string_lossy().into_owned())
}

/// 同時按了兩個檔案：第二個等第一個裝完。
static INSTALLING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

pub(crate) async fn engine(job: &Job<'_>) -> AppResult<String> {
    let dir = engine_dir(&job.app)?;
    if let Some(py) = find_engine(&dir).await {
        return Ok(py);
    }
    job.tell("engine", |_| {});
    let _one = tokio::select! {
        g = INSTALLING.lock() => g,
        _ = models::canceled(job.cancel) => return Err(AppError::Canceled),
    };
    match find_engine(&dir).await {
        Some(py) => Ok(py),
        None => install_engine(&dir, job.cancel).await,
    }
}

// ---- 模型 ----

fn ram_gb() -> u32 {
    static GB: OnceLock<u32> = OnceLock::new();
    *GB.get_or_init(|| {
        let out = std::process::Command::new("sysctl").args(["-n", "hw.memsize"]).stdin(Stdio::null()).output().ok();
        let bytes = out.and_then(|o| String::from_utf8_lossy(&o.stdout).trim().parse::<u64>().ok());
        // 問不到就當一般的電腦
        bytes.map_or(16, |b| (b >> 30) as u32)
    })
}

/// NVIDIA 顯示卡的顯存（MB）。Mac 沒有，不問。
fn vram_mb() -> Option<u32> {
    if cfg!(target_os = "macos") {
        return None;
    }
    let out = std::process::Command::new("nvidia-smi")
        .args(["--query-gpu=memory.total", "--format=csv,noheader,nounits"])
        .stdin(Stdio::null())
        .output()
        .ok()
        .filter(|o| o.status.success())?;
    parse_vram(&String::from_utf8_lossy(&out.stdout))
}

/// 好幾張卡時看最大的那一張：faster-whisper 只會用一張。
fn parse_vram(out: &str) -> Option<u32> {
    out.lines().filter_map(|l| l.trim().parse().ok()).filter(|mb| *mb > 0).max()
}

/// 辨識會用什麼跑：Apple 晶片的 GPU、NVIDIA 顯示卡，不然就是處理器（慢很多）。
fn device(vram_mb: Option<u32>) -> &'static str {
    static APPLE: OnceLock<bool> = OnceLock::new();
    let apple = || {
        // 問硬體，不看這個程式是編給哪種晶片的
        let out = std::process::Command::new("sysctl").args(["-n", "hw.optional.arm64"]).stdin(Stdio::null()).output().ok();
        out.is_some_and(|o| String::from_utf8_lossy(&o.stdout).trim() == "1")
    };
    if cfg!(target_os = "macos") {
        return if *APPLE.get_or_init(apple) { "apple" } else { "cpu" };
    }
    if vram_mb.is_some() { "nvidia" } else { "cpu" }
}

// ---- 這台電腦跑多快 ----

/// 每個模型在這台電腦上，一小時的錄音要辨識幾分鐘。
type Paces = std::collections::HashMap<String, f64>;
const PACE_FILE: &str = "speech-pace.json";

/// 又跑完一次：跟之前的平均，不要因為哪一次電腦特別忙就差很多。太短的量不準，不算。
fn learn(before: Option<f64>, spent_sec: f64, audio_sec: f64) -> Option<f64> {
    if !(audio_sec >= 60.0 && spent_sec > 0.0 && spent_sec.is_finite()) {
        return None;
    }
    let now = spent_sec / audio_sec * 60.0;
    Some(before.filter(|b| b.is_finite() && *b > 0.0).map_or(now, |b| (b + now) / 2.0))
}

/// 記不起來也沒關係，只是下次的預估照舊。
async fn remember_pace(app: &AppHandle, name: &str, doc: &mut serde_json::Value) {
    let spent = doc.as_object_mut().and_then(|o| o.remove("spent_sec")).and_then(|v| v.as_f64());
    let (Some(spent), Some(audio)) = (spent, doc.get("duration_sec").and_then(|v| v.as_f64())) else { return };
    let mut all: Paces = crate::store::read_json(app, PACE_FILE).await.unwrap_or_default();
    if let Some(p) = learn(all.get(name).copied(), spent, audio) {
        all.insert(name.to_string(), p);
        if let Err(e) = crate::store::write_json(app, PACE_FILE, &all).await {
            eprintln!("[asr] 速度沒記起來：{e}");
        }
    }
}

fn models_dir(app: &AppHandle) -> AppResult<PathBuf> {
    Ok(crate::store::app_config_dir(app)?.join("models"))
}

pub(crate) async fn scan(app: &AppHandle, s: &AppSettings) -> AppResult<(models::Places, Vec<models::Found>)> {
    let p = models::Places::on_this_computer(models_dir(app)?, s.asr_model_dir.as_deref());
    let mut have = models::scan(&p);
    for f in models::spotlight(&proc::home_dir().unwrap_or_default()).await {
        if !have.iter().any(|x| x.path == f.path || x.name == f.name) {
            have.push(f);
        }
    }
    Ok((p, have))
}

fn want(s: &AppSettings, have: &[models::Found]) -> Want {
    models::choose(&s.asr_model, s.asr_model_dir.as_deref().map(Path::new), have, ram_gb(), vram_mb())
}

/// 電腦裡有哪些模型、會用哪一個。
pub async fn list_models(app: &AppHandle, s: &AppSettings) -> AppResult<models::ModelList> {
    let (p, have) = scan(app, s).await?;
    let vram = vram_mb();
    let w = models::choose(&s.asr_model, s.asr_model_dir.as_deref().map(Path::new), &have, ram_gb(), vram);
    let paces: Paces = crate::store::read_json(app, PACE_FILE).await.unwrap_or_default();
    Ok(models::list(have, w, &p.own, models::free_bytes(p.own.parent().unwrap_or(&p.own)).await, &paces, device(vram), models::suggested(vram)))
}

/// 把電腦裡的語音模型都找出來（`dir` = 只看這個資料夾），用不到的也說原因。
pub async fn find_models(app: &AppHandle, dir: Option<&Path>) -> AppResult<Vec<models::Seen>> {
    let p = models::Places::on_this_computer(models_dir(app)?, None);
    Ok(models::find(&p, dir, &proc::home_dir().unwrap_or_default()).await)
}

/// 準備好可以載入的模型。
pub(crate) struct Loadable {
    pub name: String,
    pub path: PathBuf,
    /// ggml 檔要配的設定檔放在哪。
    pub parts: Option<PathBuf>,
}

/// 照 `pick` 挑一個，沒有就下載。
pub(crate) async fn model(job: &Job<'_>, pick: impl FnOnce(&[models::Found]) -> Want) -> AppResult<Loadable> {
    let (p, have) = scan(&job.app, &job.settings).await?;
    prepare(job, &p, pick(&have)).await
}

/// 挑好的那一個準備到可以載入。
pub(crate) async fn prepare(job: &Job<'_>, p: &models::Places, want: Want) -> AppResult<Loadable> {
    match want {
        Want::Ready(f) => {
            let parts = match f.needs_parts() {
                Some(m) => Some(models::fetch_parts(m, &p.own, &models::hub_url(), job.cancel).await?),
                None => None,
            };
            Ok(Loadable { name: f.name, path: f.path, parts })
        }
        Want::Download(name) => {
            let spec = models::spec(name).ok_or_else(|| AppError::Invalid(format!("不認得的模型：{name}")))?;
            let on = |done: u64, total: u64| {
                job.tell("download", |e| {
                    e.pct = Some((done * 100 / total.max(1)).min(100) as u8);
                    e.done_mb = Some(done / 1_000_000);
                    e.total_mb = Some(total / 1_000_000);
                })
            };
            on(0, spec.bytes());
            let path = models::fetch(spec, &p.own, &models::hub_url(), job.cancel, on).await?;
            Ok(Loadable { name: name.to_string(), path, parts: None })
        }
    }
}

// ---- 辨識 ----

/// 匯入現成的逐字稿：不重新辨識，回傳與 `transcribe` 同一個形狀。
pub async fn align(job: Job<'_>, audio_path: String, subtitle_path: String) -> AppResult<serde_json::Value> {
    let py = engine(&job).await?;
    let m = model(&job, models::choose_for_align).await?;
    let script = write_scripts(&job.app, "align_transcript.py", ALIGN).await?;
    run_sidecar(&job, &py, script, &m, vec![audio_path, subtitle_path, m.path.to_string_lossy().into_owned()]).await
}

/// 跑一次本機轉寫。
pub async fn transcribe(job: Job<'_>, audio_path: String) -> AppResult<serde_json::Value> {
    let py = engine(&job).await?;
    let m = model(&job, |have| want(&job.settings, have)).await?;
    let script = write_scripts(&job.app, "local_asr.py", TRANSCRIBE).await?;
    let args = serde_json::json!({
        "audio": audio_path,
        "model": m.path,
        "name": m.name,
        "language": job.settings.asr_language,
        "terms": terms(&job.settings.hotwords),
    });
    let mut doc = run_sidecar(&job, &py, script, &m, vec![args.to_string()]).await?;
    remember_pace(&job.app, &m.name, &mut doc).await;
    Ok(doc)
}

/// 領域詞欄位是一行一個或用逗號、頓號隔開。
pub(crate) fn terms(raw: &str) -> Vec<&str> {
    raw.split(['\n', ',', '，', '、', ';', '；']).map(str::trim).filter(|w| !w.is_empty()).collect()
}

pub(crate) async fn write_scripts(app: &AppHandle, name: &str, body: &str) -> AppResult<PathBuf> {
    let dir = crate::store::app_config_dir(app)?;
    let fail = |e: std::io::Error| AppError::Io(format!("寫入語音辨識腳本失敗：{e}"));
    tokio::fs::create_dir_all(&dir).await.map_err(fail)?;
    tokio::fs::write(dir.join("asr_common.py"), COMMON).await.map_err(fail)?;
    tokio::fs::write(dir.join("adopt_ggml.py"), ADOPT).await.map_err(fail)?;
    let p = dir.join(name);
    tokio::fs::write(&p, body).await.map_err(fail)?;
    Ok(p)
}

/// 一行一行讀到沒有為止。壞掉的一行（不是合法 UTF-8）跳過就好，**不能停** ——
/// 沒有人讀的話管線會塞滿，子程序就卡死在寫入。
pub(crate) async fn each_line(r: impl AsyncBufRead + Unpin, mut f: impl FnMut(String)) {
    let mut lines = r.lines();
    loop {
        match lines.next_line().await {
            Ok(Some(l)) => f(l),
            Ok(None) => break,
            Err(_) => continue,
        }
    }
}

/// 跑 sidecar：`python 腳本 參數… 輸出檔`，把進度事件轉給前端，回傳輸出的 JSON。
async fn run_sidecar(job: &Job<'_>, py: &str, script: PathBuf, m: &Loadable, args: Vec<String>) -> AppResult<serde_json::Value> {
    let out = std::env::temp_dir().join(format!("aicut-asr-{}.json", uuid::Uuid::new_v4()));
    let mut cmd = proc::cmd(py);
    cmd.arg("-B").arg(&script).args(&args).arg(&out).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    if let Some(dir) = &m.parts {
        cmd.env("AICUT_MODEL_PARTS", dir);
    }
    let r = watch(cmd, job.cancel, |v| {
        let text = |k: &str| v.get(k).and_then(|x| x.as_str()).map(str::to_string);
        job.tell(&text("event").unwrap_or_default(), |e| {
            e.message = text("message");
            e.pct = v.get("pct").and_then(|x| x.as_u64()).map(|n| n.min(100) as u8);
        });
    })
    .await;
    let text = match r {
        Ok(()) => tokio::fs::read_to_string(&out).await.map_err(|e| AppError::Io(format!("讀不到語音辨識結果：{e}"))),
        Err(e) => Err(e),
    };
    let _ = tokio::fs::remove_file(&out).await;
    serde_json::from_str(&text?).map_err(|e| AppError::Agent(format!("語音辨識輸出不是合法 JSON：{e}")))
}

/// 等子程序跑完；`on` 收到每一個 JSON 事件。按取消就把它停掉。
async fn watch(mut cmd: Command, cancel: &AtomicBool, on: impl Fn(&serde_json::Value)) -> AppResult<()> {
    let mut child = cmd.spawn().map_err(|e| AppError::Agent(format!("啟動語音辨識失敗：{e}")))?;
    let (stdout, stderr) = (child.stdout.take().expect("stdout"), child.stderr.take().expect("stderr"));
    let mut said: Option<String> = None;
    // stderr 留兩樣：最後幾行（退路），以及最後一行像例外的。traceback 前面都是呼叫堆疊，
    // 只留「最後 N 行」時使用者會拿到「File …, line 26, in main」，等於什麼都沒說。
    let (mut tail, mut exc): (Vec<String>, Option<String>) = (Vec::new(), None);
    let read = async {
        tokio::join!(
            each_line(BufReader::new(stdout), |l| {
                let Ok(v) = serde_json::from_str::<serde_json::Value>(&l) else { return };
                if v.get("event").and_then(|x| x.as_str()) == Some("error") {
                    said = v.get("message").and_then(|x| x.as_str()).map(str::to_string);
                }
                on(&v);
            }),
            each_line(BufReader::new(stderr), |l| {
                if is_exception_line(&l) {
                    exc = Some(l.trim().to_string());
                }
                tail.push(l);
                if tail.len() > 8 {
                    tail.remove(0);
                }
            })
        )
    };
    tokio::select! {
        _ = read => {}
        _ = models::canceled(cancel) => {
            let _ = child.kill().await;
            return Err(AppError::Canceled);
        }
    }
    let status = child.wait().await.map_err(|e| AppError::Agent(format!("語音辨識失敗：{e}")))?;
    if status.success() {
        return Ok(());
    }
    // 腳本自己講的原因 → 例外那一行 → 最後幾行
    let detail = said.or(exc).or_else(|| Some(tail.join(" / ")).filter(|s| !s.trim().is_empty()));
    Err(AppError::Agent(error_message(status.code(), detail.as_deref())))
}

pub(crate) fn error_message(code: Option<i32>, detail: Option<&str>) -> String {
    match detail {
        Some(m) => format!("語音辨識失敗：{m}"),
        None => format!("語音辨識沒有完成（結束碼 {}）", code.map_or("無".into(), |c| c.to_string())),
    }
}

/// 這一行看起來是不是 Python 的例外（traceback 的最後一行）。
///
/// 形狀是 `SomeError: 說明` —— 開頭不縮排、冒號前是一個結尾為 Error / Exception 的識別字。
/// 縮排的是呼叫堆疊，`Traceback (most recent call last):` 也不算（冒號後面是空的）。
pub(crate) fn is_exception_line(line: &str) -> bool {
    if line.starts_with(' ') || line.starts_with('\t') {
        return false;
    }
    let Some((head, rest)) = line.split_once(':') else { return false };
    if rest.trim().is_empty() {
        return false;
    }
    // `torch.cuda.OutOfMemoryError` 這種帶模組前綴的也要認得
    let name = head.rsplit('.').next().unwrap_or(head);
    (name.ends_with("Error") || name.ends_with("Exception"))
        && name.chars().next().is_some_and(|c| c.is_ascii_uppercase())
        && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::Ordering;
    use std::sync::Arc;
    use std::time::Duration;

    #[test]
    fn the_pace_follows_what_this_computer_really_does() {
        assert_eq!(learn(None, 300.0, 3600.0), Some(5.0));
        // 第二次跟之前的平均
        assert_eq!(learn(Some(5.0), 540.0, 3600.0), Some(7.0));
        // 太短、沒有時間、之前記壞了
        assert_eq!(learn(Some(5.0), 30.0, 20.0), None);
        assert_eq!(learn(None, 0.0, 3600.0), None);
        assert_eq!(learn(Some(f64::NAN), 300.0, 3600.0), Some(5.0));
        assert!(TRANSCRIBE.contains("spent_sec"));
        if !cfg!(target_os = "macos") {
            assert_eq!((device(Some(8000)), device(None)), ("nvidia", "cpu"));
        }
    }

    #[test]
    fn sidecar_gives_the_fields_the_ui_reads() {
        // 前端的 normalizeTranscript 只認這幾個欄位；少一個規則層就會失去一種訊號
        for script in [TRANSCRIBE, ALIGN] {
            for key in ["id", "start", "end", "text", "avg_logprob", "no_speech_prob", "compression_ratio", "words", "probability", "duration_sec", "language", "model"] {
                assert!(script.contains(&format!("\"{key}\":")), "少了欄位 {key}");
            }
        }
        assert!(TRANSCRIBE.contains("word_timestamps=True"));
    }

    #[test]
    fn models_are_always_loaded_from_a_folder() {
        // 給名字的話 faster-whisper 會自己上網抓，沒有進度也取消不了
        assert!(TRANSCRIBE.contains("load_model(job[\"model\"])") && ALIGN.contains("load_model(model_path"));
    }

    /// 真的從網路裝一次（幾百 MB），平常不跑；自動打包時在 Mac 與 Windows 各跑一次。
    #[ignore]
    #[tokio::test]
    async fn installs_the_engine_from_nothing() {
        let dir = std::env::temp_dir().join(format!("aicut-engine-{}", uuid::Uuid::new_v4()));
        let py = install_engine(&dir, &AtomicBool::new(false)).await.expect("install");
        assert_eq!(py, own_python(&dir).to_string_lossy());
        let mut c = proc::cmd(&py);
        c.args(["-c", PROBE]);
        assert!(proc::probe(c).await.is_some_and(|r| r.0), "裝好的 python 載不進語音辨識");
    }

    fn sh(script: &str) -> Command {
        let mut c = proc::cmd("bash");
        c.args(["-c", script]).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
        c
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn cancel_really_stops_the_recognizer() {
        let flag = Arc::new(AtomicBool::new(false));
        let f = flag.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(300)).await;
            f.store(true, Ordering::Relaxed);
        });
        let pid = std::env::temp_dir().join(format!("aicut-pid-{}", uuid::Uuid::new_v4()));
        let t = std::time::Instant::now();
        let r = watch(sh(&format!("echo $$ > {}; exec sleep 30", pid.display())), &flag, |_| {}).await;
        assert!(matches!(r, Err(AppError::Canceled)) && t.elapsed() < Duration::from_secs(2));
        let id = std::fs::read_to_string(&pid).unwrap();
        assert!(!std::process::Command::new("kill").args(["-0", id.trim()]).stderr(Stdio::null()).status().unwrap().success(), "程式還在跑");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn events_and_the_reason_get_through() {
        let seen: parking_lot::Mutex<Vec<String>> = Default::default();
        let no = AtomicBool::new(false);
        // 壞掉的一行不能讓後面的都收不到
        let r = watch(sh(r#"echo '{"event":"progress","pct":5}'; printf '\xff\xfe\n'; echo '{"event":"error","message":"模型壞了"}'; exit 3"#), &no, |v| {
            seen.lock().push(v["event"].as_str().unwrap().into())
        })
        .await;
        assert_eq!(*seen.lock(), ["progress", "error"]);
        assert!(r.unwrap_err().message().contains("模型壞了"));
        // 腳本沒來得及說的，從 traceback 找那一行
        let r = watch(sh("printf 'Traceback (most recent call last):\n  File \"x.py\"\nMemoryError: 不夠\n' >&2; exit 1"), &no, |_| {}).await;
        assert!(r.unwrap_err().message().contains("MemoryError: 不夠"));
    }

    #[test]
    fn a_bare_exit_code_is_the_last_resort() {
        assert!(error_message(Some(9), None).contains('9'));
        // 被訊號砍掉時 code() 是 None，也不能 panic
        assert!(!error_message(None, None).is_empty());
    }

    #[test]
    fn picks_the_exception_line_out_of_a_traceback() {
        assert!(is_exception_line("RuntimeError: cuBLAS failed with status CUBLAS_STATUS_NOT_SUPPORTED"));
        assert!(is_exception_line("torch.cuda.OutOfMemoryError: CUDA out of memory"));
        assert!(!is_exception_line("Traceback (most recent call last):"));
        assert!(!is_exception_line("  File \"x.py\", line 26, in main"));
        assert!(!is_exception_line("RuntimeError:"), "冒號後面沒有說明就不算");
        assert!(!is_exception_line("warning: something"), "小寫開頭不是例外類別");
        assert!(!is_exception_line("no colon here"));
    }

    #[test]
    fn reads_the_biggest_card() {
        assert_eq!(parse_vram("16303\n12288\n"), Some(16303));
        // 沒有驅動時 nvidia-smi 會印錯誤訊息而不是數字
        assert_eq!(parse_vram("NVIDIA-SMI has failed because it couldn't communicate"), None);
        assert_eq!(parse_vram("0"), None);
    }

    #[test]
    fn terms_come_from_any_separator() {
        assert_eq!(terms("甲、乙\n丙, 丁；\n\n"), ["甲", "乙", "丙", "丁"]);
        assert!(terms("  ").is_empty());
    }
}
