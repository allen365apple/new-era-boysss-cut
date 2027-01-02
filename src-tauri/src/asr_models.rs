//! 最後更新：2027-01-02 21:32（台北時間）
//! 誰幫忙的：Claude Code（Claude Opus 5.6）
//! 修改摘要：找語音模型：資料夾太多時，已經排到的還是會看完
//!
//! 語音辨識的模型：這台電腦有哪些、要用哪一個、沒有就下載。
//!
//! 一律交給 sidecar 一個**路徑**，不給名字 —— 給名字的話 faster-whisper 會自己上網抓，
//! 沒有進度、取消不了，而且在沒網路的時候連已經下載好的都載不起來。
//!
//! 路徑有兩種：faster-whisper 的**資料夾**，或 whisper.cpp 的一個 **ggml 檔**（Memo AI、MacWhisper、Vibe 用的）。
//! 兩種裝的是同一份權重、只是排法不同，ggml 的載入時在記憶體裡換排法（adopt_ggml.py），不多存一份。
//!
//! 平常只看固定的幾個地方加上 Spotlight 找到的，不翻桌面、文件、下載項目：
//! 那幾個資料夾一碰，macOS 就會跳出要權限的視窗。使用者按「幫我找」時才連那裡一起看。

use std::collections::{HashMap, HashSet};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use serde::Serialize;

use crate::error::{AppError, AppResult};
use crate::proc;

pub struct ModelFile {
    pub name: &'static str,
    pub bytes: u64,
}

/// 可以下載的模型。版本釘住，檔案大小才對得起來。
pub struct ModelSpec {
    pub name: &'static str,
    repo: &'static str,
    rev: &'static str,
    pub files: &'static [ModelFile],
    /// int8 跑在 NVIDIA 顯示卡上大約要多少顯存（MB，估計）。Mac 用不到。
    vram_int8_mb: u32,
}

impl ModelSpec {
    pub fn bytes(&self) -> u64 {
        self.files.iter().map(|f| f.bytes).sum()
    }
}

/// 由小到大排：越後面越準也越慢。
pub const MODELS: &[ModelSpec] = &[
    ModelSpec {
        name: "small",
        repo: "Systran/faster-whisper-small",
        rev: "536b0662742c02347bc0e980a01041f333bce120",
        files: &[
            ModelFile { name: "config.json", bytes: 2370 },
            ModelFile { name: "tokenizer.json", bytes: 2203239 },
            ModelFile { name: "vocabulary.txt", bytes: 459861 },
            ModelFile { name: "model.bin", bytes: 483546902 },
        ],
        vram_int8_mb: 900,
    },
    ModelSpec {
        name: "medium",
        repo: "Systran/faster-whisper-medium",
        rev: "08e178d48790749d25932bbc082711ddcfdfbc4f",
        files: &[
            ModelFile { name: "config.json", bytes: 2257 },
            ModelFile { name: "tokenizer.json", bytes: 2203239 },
            ModelFile { name: "vocabulary.txt", bytes: 459861 },
            ModelFile { name: "model.bin", bytes: 1527906378 },
        ],
        vram_int8_mb: 1700,
    },
    ModelSpec {
        name: "large-v3-turbo",
        repo: "dropbox-dash/faster-whisper-large-v3-turbo",
        rev: "0a363e9161cbc7ed1431c9597a8ceaf0c4f78fcf",
        files: &[
            ModelFile { name: "config.json", bytes: 2263 },
            ModelFile { name: "preprocessor_config.json", bytes: 340 },
            ModelFile { name: "tokenizer.json", bytes: 2710337 },
            ModelFile { name: "vocabulary.json", bytes: 1068114 },
            ModelFile { name: "model.bin", bytes: 1617884929 },
        ],
        vram_int8_mb: 1900,
    },
    ModelSpec {
        name: "large-v3",
        repo: "Systran/faster-whisper-large-v3",
        rev: "edaa852ec7e145841d8ffdb056a99866b5f0a478",
        files: &[
            ModelFile { name: "config.json", bytes: 2394 },
            ModelFile { name: "preprocessor_config.json", bytes: 340 },
            ModelFile { name: "tokenizer.json", bytes: 2480617 },
            ModelFile { name: "vocabulary.json", bytes: 1068114 },
            ModelFile { name: "model.bin", bytes: 3087284237 },
        ],
        vram_int8_mb: 3100,
    },
];

pub fn spec(name: &str) -> Option<&'static ModelSpec> {
    MODELS.iter().find(|m| m.name == name)
}

fn mb(bytes: u64) -> u64 {
    bytes.div_ceil(1_000_000)
}

// ---- 這個資料夾是不是能用的模型 ----

/// 能用就回 model.bin 的大小；不能用就說少了什麼。會跟著捷徑走（HuggingFace 的快取都是捷徑）。
fn inspect(dir: &Path) -> Result<u64, &'static str> {
    let size = |n: &str| std::fs::metadata(dir.join(n)).ok().filter(|m| m.is_file()).map(|m| m.len()).unwrap_or(0);
    let bin = size("model.bin");
    if bin == 0 {
        return Err("model.bin");
    }
    if size("config.json") == 0 {
        return Err("config.json");
    }
    if size("tokenizer.json") == 0 {
        return Err("tokenizer.json");
    }
    if size("vocabulary.json") == 0 && size("vocabulary.txt") == 0 {
        return Err("vocabulary.json");
    }
    // large-v3 那一代多一種語言，看的頻段也比較細；少了這個檔會用錯的設定去聽，出來是亂的
    if size("preprocessor_config.json") == 0 && std::fs::read(dir.join("vocabulary.json")).is_ok_and(|v| is_v3_vocabulary(&v)) {
        return Err("preprocessor_config.json");
    }
    Ok(bin)
}

fn is_v3_vocabulary(json: &[u8]) -> bool {
    serde_json::from_slice::<Vec<String>>(json).is_ok_and(|v| v.len() == 51866)
}

fn subdirs(dir: &Path) -> Vec<PathBuf> {
    let mut v: Vec<PathBuf> = std::fs::read_dir(dir).into_iter().flatten().flatten().map(|e| e.path()).filter(|p| p.is_dir()).collect();
    v.sort();
    v
}

// ---- whisper.cpp 的 ggml 檔 ----

fn is_ggml_name(p: &Path) -> bool {
    p.file_name().map(|n| n.to_string_lossy()).is_some_and(|n| n.starts_with("ggml-") && n.ends_with(".bin"))
}

/// 為什麼用不到。畫面照這個代號說明。
#[derive(Serialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Why {
    /// 壓縮過（量化）的版本。
    Packed,
    /// 只會英文的版本。
    English,
    /// 這裡沒有對應設定檔的大小（tiny、base、large-v2…）。
    Size,
    /// 沒下載完，或少了檔案。
    Broken,
}

/// 這個 ggml 檔是哪一種大小的模型：只讀檔頭。不是語音模型的（例如偵測靜音用的）回 None。
fn read_ggml(path: &Path) -> Option<Result<&'static ModelSpec, Why>> {
    let mut head = [0u8; 48];
    let mut f = std::fs::File::open(path).ok()?;
    f.read_exact(&mut head).ok()?;
    let n: Vec<u32> = head.chunks(4).map(|c| u32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect();
    // 順序：magic、字數、（音訊）長度／寬／頭／層、（文字）長度／寬／頭／層、頻段、存法
    let (vocab, audio, text, mels, kind) = (n[1], n[5], n[9], n[10], n[11]);
    if n[0] != 0x6767_6d6c || !(51864..=51866).contains(&vocab) {
        return None;
    }
    let name = match (audio, text, mels) {
        _ if vocab == 51864 => return Some(Err(Why::English)),
        _ if kind > 1 => return Some(Err(Why::Packed)),
        (12, 12, 80) => "small",
        (24, 24, 80) => "medium",
        (32, 4, 128) => "large-v3-turbo",
        (32, 32, 128) => "large-v3",
        _ => return Some(Err(Why::Size)),
    };
    let m = spec(name)?;
    // 同一份權重，ggml 檔只會比 model.bin 大一點
    let whole = m.files.iter().find(|f| f.name == "model.bin").is_some_and(|b| f.metadata().is_ok_and(|x| x.len() >= b.bytes));
    Some(if whole { Ok(m) } else { Err(Why::Broken) })
}

/// 「…/Application Support/Memo/models/ggml-small.bin」→「Memo AI」：是哪個程式的。
fn app_of(path: &Path) -> Option<String> {
    let mut parts = path.components().map(|c| c.as_os_str().to_string_lossy());
    parts.find(|c| c == "Application Support")?;
    Some(match &*parts.next()? {
        "Memo" => "Memo AI".into(),
        "com.github.thewh1teagle.vibe" => "Vibe".into(),
        other => other.rsplit('.').next().unwrap_or(other).to_string(),
    })
}

/// 「models--Systran--faster-whisper-large-v3」→「large-v3」；認不得的留原名。
fn short_name(folder: &str) -> String {
    let repo = folder.rsplit("--").next().unwrap_or(folder);
    let core = repo.strip_prefix("faster-whisper-").unwrap_or(repo);
    let core = core.strip_suffix("-ct2").unwrap_or(core);
    if spec(core).is_some() { core.to_string() } else { repo.to_string() }
}

// ---- 去哪裡找 ----

#[derive(Clone, PartialEq, Debug)]
pub struct Found {
    pub name: String,
    /// faster-whisper 的資料夾，或一個 ggml 檔。
    pub path: PathBuf,
    pub bytes: u64,
}

impl Found {
    /// ggml 檔要配哪一種模型的設定檔；faster-whisper 的資料夾什麼都不缺，回 None。
    pub fn needs_parts(&self) -> Option<&'static ModelSpec> {
        if self.path.is_file() { read_ggml(&self.path)?.ok() } else { None }
    }
}

pub struct Places {
    /// 自己下載的放這裡。
    pub own: PathBuf,
    /// HuggingFace 格式的快取（別的 AI 工具也放這裡，不用再下載一次）。
    pub hubs: Vec<PathBuf>,
    /// 使用者選的資料夾或 ggml 檔。
    pub picked: Option<PathBuf>,
    /// 放 ggml 檔的程式。
    pub ggml: Vec<PathBuf>,
}

impl Places {
    pub fn on_this_computer(own: PathBuf, picked: Option<&str>) -> Self {
        let home = proc::home_dir().unwrap_or_default();
        let env = |k: &str| std::env::var_os(k).filter(|v| !v.is_empty()).map(PathBuf::from);
        let mut hubs: Vec<PathBuf> = [
            env("HF_HUB_CACHE"),
            env("HUGGINGFACE_HUB_CACHE"),
            env("HF_HOME").map(|p| p.join("hub")),
            env("XDG_CACHE_HOME").map(|p| p.join("huggingface/hub")),
            Some(home.join(".cache/huggingface/hub")),
            Some(home.join("Library/Caches/Buzz/models")),
        ]
        .into_iter()
        .flatten()
        .collect();
        hubs.dedup();
        let apps = home.join("Library/Application Support");
        Self {
            own,
            hubs,
            picked: picked.filter(|p| !p.trim().is_empty()).map(PathBuf::from),
            ggml: ["Memo/models", "MacWhisper/models", "com.github.thewh1teagle.vibe"].iter().map(|p| apps.join(p)).collect(),
        }
    }
}

fn folder_name(d: &Path) -> String {
    d.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()
}

/// 這個路徑是能用的模型就回它；資料夾和 ggml 檔都認得。
fn found(path: PathBuf) -> Option<Found> {
    if path.is_file() {
        read_ggml(&path)?.ok()?;
        let bytes = std::fs::metadata(&path).ok()?.len();
        // 「ggml-small.bin」→「small」。別人自己訓練的，檔名不會剛好是這幾個
        let name = path.file_stem()?.to_string_lossy().trim_start_matches("ggml-").to_string();
        return Some(Found { name, path, bytes });
    }
    // 名字取自看得懂的那一層：HuggingFace 的最裡層是一串亂碼
    let named = path.ancestors().take(3).map(folder_name).find(|n| n.starts_with("models--")).unwrap_or_else(|| folder_name(&path));
    inspect(&path).ok().map(|bytes| Found { name: short_name(&named), path, bytes })
}

fn ggml_files(dir: &Path) -> Vec<PathBuf> {
    let mut v: Vec<PathBuf> = std::fs::read_dir(dir).into_iter().flatten().flatten().map(|e| e.path()).filter(|f| is_ggml_name(f)).collect();
    v.sort();
    v
}

/// 固定的幾個地方，優先的在前面。
fn places(p: &Places) -> Vec<PathBuf> {
    // 自己選的排最前面：電腦裡有同名的，也以他選的為準
    let mut v: Vec<PathBuf> = p.picked.iter().cloned().collect();
    v.extend(subdirs(&p.own).into_iter().filter(|d| d.extension().is_none_or(|e| e != "part")));
    for hub in &p.hubs {
        v.extend(subdirs(hub).iter().filter(|d| folder_name(d).starts_with("models--")).flat_map(|d| subdirs(&d.join("snapshots"))));
    }
    // ggml 的每次載入都要先換排法，慢一點，所以排最後
    v.extend(p.ggml.iter().flat_map(|d| ggml_files(d)));
    v
}

/// 這台電腦上能用的模型。同一個有好幾份時只留第一份。
pub fn scan(p: &Places) -> Vec<Found> {
    let mut out: Vec<Found> = Vec::new();
    for f in places(p).into_iter().filter_map(found) {
        if !out.iter().any(|x| x.path == f.path || (x.name == f.name && spec(&f.name).is_some())) {
            out.push(f);
        }
    }
    out
}

/// Spotlight 找得到的（放在自己建的資料夾裡的）。`everywhere` = 連會跳出權限視窗的地方也看。
async fn spotlight_paths(home: &Path, everywhere: bool) -> Vec<PathBuf> {
    if !cfg!(target_os = "macos") {
        return Vec::new();
    }
    let mut c = proc::cmd("mdfind");
    c.args(["-onlyin", &home.to_string_lossy(), "kMDItemFSName == 'model.bin' || kMDItemFSName == 'ggml-*.bin'"]);
    let out = proc::probe(c).await.map(|x| x.1).unwrap_or_default();
    out.lines()
        .map(PathBuf::from)
        .filter(|p| everywhere || !is_guarded(p, home))
        .filter_map(|p| if is_ggml_name(&p) { Some(p) } else { p.parent().map(Path::to_path_buf) })
        .collect()
}

pub async fn spotlight(home: &Path) -> Vec<Found> {
    spotlight_paths(home, false).await.into_iter().filter_map(found).collect()
}

fn is_guarded(p: &Path, home: &Path) -> bool {
    ["Desktop", "Documents", "Downloads", "Library", ".Trash", "Pictures", "Movies", "Music"].iter().any(|d| p.starts_with(home.join(d)))
}

// ---- 「幫我找」 ----

/// 找到的一個模型，能不能用都列。
#[derive(Serialize, PartialEq, Debug)]
pub struct Seen {
    pub name: String,
    pub path: String,
    /// 哪個程式的；不知道就沒有。
    pub from: Option<String>,
    pub disk_mb: u64,
    /// 用不到的原因。
    pub why: Option<Why>,
}

fn look(path: PathBuf) -> Option<Seen> {
    let (name, why) = match found(path.clone()) {
        Some(f) => (f.name, None),
        None if path.is_file() => (folder_name(&path), Some(read_ggml(&path)?.err()?)),
        None => (folder_name(&path), Some(Why::Broken)),
    };
    Some(Seen { name, from: app_of(&path), disk_mb: mb(on_disk(&path)), why, path: path.to_string_lossy().into_owned() })
}

/// 一次最多看幾個資料夾，選到整顆硬碟時用的。在一台用了一陣子的 Mac 上量過：「Application Support」往下三層 1,850 個、0.6 秒，
/// 「桌面」往下四層 1,600 個、0.2 秒；兩萬個大約 6 秒，平常碰不到。
const MAX_DIRS: usize = 20_000;

/// 往下幾層找 ggml 檔和放 model.bin 的資料夾。淺的先看；到了 `max` 個就不再往下，已經排到的還是會看完。
fn walk(top: &Path, depth: usize, max: usize) -> Vec<PathBuf> {
    let (mut out, mut todo, mut left) = (Vec::new(), std::collections::VecDeque::from([(top.to_path_buf(), depth)]), max);
    while let Some((dir, deep)) = todo.pop_front() {
        if dir.join("model.bin").is_file() {
            out.push(dir.clone());
        }
        out.extend(ggml_files(&dir));
        if deep > 0 && left > 0 {
            // 同一層的兄弟一起排進去，不切一半
            let next = subdirs(&dir);
            left = left.saturating_sub(next.len());
            todo.extend(next.into_iter().map(|d| (d, deep - 1)));
        }
    }
    out
}

/// 把電腦裡的語音模型都找出來；給了 `dir` 就只看那個資料夾。能用的排前面。
pub async fn find(p: &Places, dir: Option<&Path>, home: &Path) -> Vec<Seen> {
    let mut all = match dir {
        Some(d) => walk(d, 4, MAX_DIRS),
        None => {
            let mut v = places(p);
            v.extend(walk(&home.join("Library/Application Support"), 3, MAX_DIRS).into_iter().filter(|x| is_ggml_name(x)));
            v.extend(spotlight_paths(home, true).await);
            // 沒有人指著說這是語音模型，少檔案的就可能是別的東西，不列
            v.retain(|x| x.is_file() || inspect(x).is_ok());
            v
        }
    };
    let mut met = HashSet::new();
    all.retain(|x| met.insert(x.canonicalize().unwrap_or_else(|_| x.clone())));
    let mut out: Vec<Seen> = all.into_iter().filter_map(look).collect();
    out.sort_by_key(|x| x.why.is_some());
    out
}

// ---- 實際佔多少空間 ----

/// 硬碟上真的用掉多少。HuggingFace 的快取用捷徑指來指去：整個模型的資料夾都算（含沒抓完的殘檔），
/// 跟著捷徑走，同一個檔只算一次。
fn on_disk(path: &Path) -> u64 {
    let top = path.ancestors().take(3).find(|d| folder_name(d).starts_with("models--")).unwrap_or(path);
    let (mut sum, mut met, mut todo) = (0, HashSet::new(), vec![top.to_path_buf()]);
    while let Some(p) = todo.pop() {
        let (Ok(real), Ok(m)) = (p.canonicalize(), std::fs::metadata(&p)) else { continue };
        if !met.insert(file_id(&real, &m)) {
            continue;
        }
        if m.is_dir() {
            todo.extend(std::fs::read_dir(&real).into_iter().flatten().flatten().map(|e| e.path()));
        } else {
            sum += used(&m);
        }
    }
    sum
}

#[cfg(unix)]
fn file_id(_: &Path, m: &std::fs::Metadata) -> (u64, u64) {
    use std::os::unix::fs::MetadataExt;
    (m.dev(), m.ino())
}
#[cfg(not(unix))]
fn file_id(real: &Path, _: &std::fs::Metadata) -> PathBuf {
    real.to_path_buf()
}

#[cfg(unix)]
fn used(m: &std::fs::Metadata) -> u64 {
    use std::os::unix::fs::MetadataExt;
    m.blocks() * 512
}
#[cfg(not(unix))]
fn used(m: &std::fs::Metadata) -> u64 {
    m.len()
}

// ---- 用哪一個 ----

#[derive(Debug, PartialEq)]
pub enum Want {
    Ready(Found),
    Download(&'static str),
}

/// 沒有指定時的順序，前面的優先。
fn order(ram_gb: u32, vram_mb: Option<u32>) -> Vec<&'static str> {
    if cfg!(target_os = "macos") {
        // 記憶體 8 GB 的電腦跑 large-v3 會很吃力，turbo 準度接近、快得多
        return if ram_gb >= 16 { vec!["large-v3", "large-v3-turbo", "medium"] } else { vec!["large-v3-turbo", "medium", "large-v3"] };
    }
    vec![pick_for_vram(vram_mb)]
}

/// 沒有的話下載哪一個。
pub fn suggested(vram_mb: Option<u32>) -> &'static str {
    if cfg!(target_os = "macos") { "large-v3-turbo" } else { pick_for_vram(vram_mb) }
}

/// 依 NVIDIA 顯存挑一個跑得動的（挑得動的裡面最準的）。
/// `None` = 沒有 NVIDIA 卡 → 會用 CPU 跑，挑最小的才不會等到天荒地老。
pub fn pick_for_vram(vram_mb: Option<u32>) -> &'static str {
    let Some(vram) = vram_mb else { return MODELS[0].name };
    MODELS.iter().rev().find(|m| vram as f32 >= m.vram_int8_mb as f32 * 1.25).map_or(MODELS[0].name, |m| m.name)
}

/// 設定裡選的是「folder」時用使用者指的那個資料夾。
pub const FOLDER: &str = "folder";

pub fn choose(setting: &str, folder: Option<&Path>, have: &[Found], ram_gb: u32, vram_mb: Option<u32>) -> Want {
    let by_name = |n: &str| have.iter().find(|f| f.name == n).cloned();
    let s = setting.trim();
    if s == FOLDER {
        if let Some(f) = folder.and_then(|d| have.iter().find(|f| f.path == d)) {
            return Want::Ready(f.clone());
        }
    } else if let Some(m) = spec(s) {
        return by_name(m.name).map_or(Want::Download(m.name), Want::Ready);
    }
    // ggml 的要在記憶體裡換排法，large-v3 最高會用到 6 GB：記憶體小的電腦不自動挑它
    let fits = |f: &Found| ram_gb >= 16 || f.name != "large-v3" || !f.path.is_file();
    order(ram_gb, vram_mb).into_iter().find_map(|n| by_name(n).filter(fits)).map_or(Want::Download(suggested(vram_mb)), Want::Ready)
}

/// 匯入字幕只要對時間，最小的就夠；電腦裡有別的就用別的，不為了這個去下載。
pub fn choose_for_align(have: &[Found]) -> Want {
    MODELS
        .iter()
        .find_map(|m| have.iter().find(|f| f.name == m.name))
        .or_else(|| have.first())
        .map_or(Want::Download(MODELS[0].name), |f| Want::Ready(f.clone()))
}

// ---- 給畫面看的清單 ----

#[derive(Serialize)]
pub struct ModelRow {
    pub name: String,
    /// 已經在電腦裡：資料夾或 ggml 檔的路徑。
    pub path: Option<String>,
    /// 模型檔多大；還沒有的是要下載多少（MB）。
    pub size_mb: u64,
    /// 硬碟上實際佔多少；還沒有的是下載完會佔多少（MB）。
    pub disk_mb: u64,
    /// 直接用哪個程式的（Memo AI…），不多佔空間。
    pub from: Option<String>,
    /// 下載到一半的，已經有多少（MB）。
    pub partial_mb: u64,
    /// 可以下載的那四個之一；false = 使用者自己的。
    pub known: bool,
    /// 在這台電腦上量過的：一小時的錄音要辨識幾分鐘。
    pub pace: Option<f64>,
}

#[derive(Serialize)]
pub struct ModelList {
    pub rows: Vec<ModelRow>,
    /// 按下語音辨識會用哪一個（rows 裡的位置）。
    pub active: usize,
    /// 放模型的硬碟還剩多少（MB）；問不到就沒有。
    pub free_mb: Option<u64>,
    /// 辨識用什麼跑："apple"、"nvidia"、"cpu"。
    pub device: &'static str,
    /// 這台電腦建議用哪一個。
    pub suggested: &'static str,
}

pub fn list(have: Vec<Found>, want: Want, own: &Path, free: Option<u64>, paces: &HashMap<String, f64>, device: &'static str, suggested: &'static str) -> ModelList {
    let pace = |n: &str| paces.get(n).copied().filter(|p| p.is_finite() && *p > 0.0);
    let mut rows: Vec<ModelRow> = MODELS
        .iter()
        .rev()
        .map(|m| {
            let got = have.iter().find(|f| f.name == m.name);
            ModelRow {
                name: m.name.into(),
                path: got.map(|f| f.path.to_string_lossy().into_owned()),
                size_mb: mb(got.map_or(m.bytes(), |f| f.bytes)),
                disk_mb: mb(got.map_or_else(|| m.files.iter().map(|f| f.bytes.next_multiple_of(4096)).sum(), |f| on_disk(&f.path))),
                from: got.and_then(|f| app_of(&f.path)),
                partial_mb: if got.is_some() { 0 } else { partial(own, m) / 1_000_000 },
                known: true,
                pace: pace(m.name),
            }
        })
        .collect();
    rows.extend(have.iter().filter(|f| spec(&f.name).is_none()).map(|f| ModelRow {
        name: f.name.clone(),
        path: Some(f.path.to_string_lossy().into_owned()),
        size_mb: mb(f.bytes),
        disk_mb: mb(on_disk(&f.path)),
        from: app_of(&f.path),
        partial_mb: 0,
        known: false,
        pace: pace(&f.name),
    }));
    let active = match &want {
        Want::Ready(f) => rows.iter().position(|r| r.path.as_deref() == Some(&*f.path.to_string_lossy())),
        Want::Download(n) => rows.iter().position(|r| r.name == *n),
    };
    ModelList { rows, active: active.unwrap_or(0), free_mb: free.map(|b| b / 1_000_000), device, suggested }
}

// ---- 下載 ----

/// 要下載的一組檔案：先放 `part`，到齊才改名成 `dir`。
struct Load {
    repo: &'static ModelSpec,
    files: Vec<&'static ModelFile>,
    dir: PathBuf,
    part: PathBuf,
}

impl Load {
    fn whole(m: &'static ModelSpec, own: &Path) -> Self {
        Self { repo: m, files: m.files.iter().collect(), dir: own.join(m.name), part: own.join(format!("{}.part", m.name)) }
    }
    /// 只要設定檔和字表（約 4 MB）：給 ggml 檔配的，權重用它自己的。
    fn parts(m: &'static ModelSpec, own: &Path) -> Self {
        let dir = own.join("parts");
        Self { repo: m, files: m.files.iter().filter(|f| f.name != "model.bin").collect(), part: dir.join(format!("{}.part", m.name)), dir: dir.join(m.name) }
    }
    fn total(&self) -> u64 {
        self.files.iter().map(|f| f.bytes).sum()
    }
    fn have(&self) -> u64 {
        self.files.iter().filter_map(|f| std::fs::metadata(self.part.join(f.name)).ok()).map(|x| x.len()).sum()
    }
    fn done(&self) -> bool {
        self.files.iter().all(|f| std::fs::metadata(self.dir.join(f.name)).is_ok_and(|x| x.len() > 0))
    }
}

fn partial(own: &Path, m: &'static ModelSpec) -> u64 {
    Load::whole(m, own).have()
}

/// 等到使用者按取消。
pub async fn canceled(flag: &AtomicBool) {
    while !flag.load(Ordering::Relaxed) {
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}

/// 下載完至少還要留這麼多。畫面上（speech.ts 的 SPARE_MB）同一個數字。
const SPARE: u64 = 500_000_000;

/// 同時按了兩個檔案的辨識：第二個等第一個下載完，不會各抓一份。
static FETCHING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

pub fn hub_url() -> String {
    std::env::var("HF_ENDPOINT").ok().filter(|s| !s.trim().is_empty()).unwrap_or_else(|| "https://huggingface.co".into())
}

/// 下載到自己的資料夾。先放 `.part`，全部到齊才改名 —— 看得到的就一定是完整的。
/// 取消或斷線後再來一次，會從斷掉的地方接著抓。
pub async fn fetch(m: &'static ModelSpec, own: &Path, base: &str, cancel: &AtomicBool, on: impl Fn(u64, u64)) -> AppResult<PathBuf> {
    tokio::select! {
        r = fetch_inner(Load::whole(m, own), base, on) => r,
        _ = canceled(cancel) => Err(AppError::Canceled),
    }
}

/// ggml 檔要配的設定檔和字表，抓過一次就留著。回放它們的資料夾。
pub async fn fetch_parts(m: &'static ModelSpec, own: &Path, base: &str, cancel: &AtomicBool) -> AppResult<PathBuf> {
    tokio::select! {
        r = fetch_inner(Load::parts(m, own), base, |_, _| {}) => r,
        _ = canceled(cancel) => Err(AppError::Canceled),
    }
}

async fn fetch_inner(l: Load, base: &str, on: impl Fn(u64, u64)) -> AppResult<PathBuf> {
    let total = l.total();
    // 有了就不用等別的下載
    if l.done() {
        return Ok(l.dir);
    }
    let _one = loop {
        tokio::select! {
            g = FETCHING.lock() => break g,
            // 別的檔案正在抓同一個：進度照樣要動
            _ = tokio::time::sleep(Duration::from_millis(500)) => on(l.have(), total),
        }
    };
    if l.done() {
        return Ok(l.dir);
    }
    let Load { repo: m, files, dir, part } = &l;
    tokio::fs::create_dir_all(part).await.map_err(|e| AppError::Storage(format!("建立模型資料夾失敗：{e}")))?;
    let left = total.saturating_sub(l.have());
    if let Some(free) = free_bytes(part).await {
        if free < left + SPARE {
            return Err(AppError::Storage(format!("硬碟空間不夠：還要 {:.1} GB，只剩 {:.1} GB", left as f64 / 1e9, free as f64 / 1e9)));
        }
    }
    let http = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .read_timeout(Duration::from_secs(30))
        .build()
        .map_err(|e| AppError::Io(e.to_string()))?;
    let mut before = 0;
    for f in files {
        let url = format!("{}/{}/resolve/{}/{}", base.trim_end_matches('/'), m.repo, m.rev, f.name);
        let to = part.join(f.name);
        let mut tries = 0;
        loop {
            let at = tokio::fs::metadata(&to).await.map(|x| x.len()).unwrap_or(0);
            match pull(&http, &url, &to, f.bytes, |n| on(before + n, total)).await {
                Ok(()) => break,
                Err(e) => {
                    // 有進展就不算失敗：大檔案斷個幾次很正常
                    let now = tokio::fs::metadata(&to).await.map(|x| x.len()).unwrap_or(0);
                    tries = if now > at { 1 } else { tries + 1 };
                    if tries >= 4 {
                        return Err(AppError::Io(format!("模型下載中斷：{e}。再按一次會從這裡接著下載")));
                    }
                    tokio::time::sleep(Duration::from_secs(tries)).await;
                }
            }
        }
        before += f.bytes;
    }
    tokio::fs::rename(part, dir).await.map_err(|e| AppError::Storage(format!("放好模型失敗：{e}")))?;
    Ok(l.dir)
}

/// 抓一個檔，已經有的部分不重抓。
async fn pull(http: &reqwest::Client, url: &str, to: &Path, size: u64, on: impl Fn(u64)) -> Result<(), String> {
    let mut have = tokio::fs::metadata(to).await.map(|m| m.len()).unwrap_or(0);
    if have == size {
        on(size);
        return Ok(());
    }
    let mut req = http.get(url);
    if have > 0 && have < size {
        req = req.header("Range", format!("bytes={have}-"));
    }
    let mut res = req.send().await.map_err(net)?;
    if !res.status().is_success() {
        return Err(format!("伺服器回 {}", res.status().as_u16()));
    }
    // 不支援續傳的伺服器會從頭給：那就從頭寫
    let resume = res.status().as_u16() == 206;
    if !resume {
        have = 0;
    }
    // 直接寫檔：tokio 的檔案有自己的緩衝，斷線或取消時還沒寫的會不見，續傳就少一截
    let mut out = std::fs::OpenOptions::new().create(true).write(true).append(resume).truncate(!resume).open(to).map_err(|e| e.to_string())?;
    let mut told = std::time::Instant::now();
    on(have);
    while let Some(b) = res.chunk().await.map_err(net)? {
        out.write_all(&b).map_err(|e| e.to_string())?;
        have += b.len() as u64;
        if told.elapsed() > Duration::from_millis(300) {
            told = std::time::Instant::now();
            on(have);
        }
    }
    if have != size {
        // 比預期大的整個不要，不然會一直接在錯的後面
        if have > size {
            let _ = out.set_len(0);
        }
        return Err(format!("檔案大小不對（{have}／{size}）"));
    }
    on(size);
    Ok(())
}

fn net(e: reqwest::Error) -> String {
    if e.is_timeout() { "連線逾時".into() } else if e.is_connect() { "連不上網路".into() } else { "連線中斷".into() }
}

pub async fn free_bytes(dir: &Path) -> Option<u64> {
    if cfg!(windows) {
        return None;
    }
    let mut c = proc::cmd("df");
    c.args(["-Pk"]).arg(dir);
    let (_, out) = proc::probe(c).await?;
    out.lines().nth(1)?.split_whitespace().nth(3)?.parse::<u64>().ok().map(|k| k * 1024)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    fn tmp() -> PathBuf {
        let d = std::env::temp_dir().join(format!("aicut-models-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn put(dir: &Path, files: &[&str]) {
        std::fs::create_dir_all(dir).unwrap();
        for f in files {
            std::fs::write(dir.join(f), b"x").unwrap();
        }
    }

    const OK: &[&str] = &["model.bin", "config.json", "tokenizer.json", "vocabulary.txt"];

    /// 到了上限時，已經排到的資料夾不能跳過。
    #[test]
    fn a_crowded_folder_is_still_searched_to_the_end() {
        let r = tmp();
        for i in 0..6 {
            put(&r.join(format!("d{i}")), &[]);
        }
        put(&r.join("d5"), &["ggml-tiny.bin"]);
        put(&r.join("d0/deep"), &["ggml-base.bin"]);
        assert_eq!(walk(&r, 3, 3), [r.join("d5/ggml-tiny.bin")]);
        assert_eq!(walk(&r, 3, 100).len(), 2);
    }

    fn places(root: &Path) -> Places {
        Places { own: root.join("own"), hubs: vec![root.join("hub")], picked: None, ggml: vec![root.join("memo")] }
    }

    fn f(name: &str) -> Found {
        Found { name: name.into(), path: PathBuf::from(format!("/m/{name}")), bytes: 1 }
    }

    /// 假的 ggml 檔：檔頭是真的格式，後面是空的（稀疏檔，不佔空間）。
    fn ggml(path: &Path, vocab: u32, audio: u32, text: u32, mels: u32, kind: u32, len: u64) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        let head: Vec<u8> = [0x6767_6d6c, vocab, 1500, 768, 12, audio, 448, 768, 12, text, mels, kind].iter().flat_map(|n: &u32| n.to_le_bytes()).collect();
        std::fs::write(path, head).unwrap();
        std::fs::OpenOptions::new().write(true).open(path).unwrap().set_len(len).unwrap();
    }
    const SMALL_LEN: u64 = 487_601_967;

    #[test]
    fn finds_models_other_tools_already_downloaded() {
        let r = tmp();
        put(&r.join("hub/models--Systran--faster-whisper-large-v3/snapshots/abc"), OK);
        put(&r.join("hub/models--someone--my-whisper-zh/snapshots/abc"), OK);
        // 別的模型、下載到一半的：不能列
        put(&r.join("hub/models--org--llama/snapshots/abc"), &["config.json", "tokenizer.json"]);
        put(&r.join("own/small.part"), OK);
        put(&r.join("own/medium"), OK);
        // whisper.cpp 的也算；已經有的 medium 不重複列
        ggml(&r.join("memo/ggml-small.bin"), 51865, 12, 12, 80, 1, SMALL_LEN);
        ggml(&r.join("memo/ggml-medium.bin"), 51865, 24, 24, 80, 1, 1_533_763_059);
        let p = places(&r);
        let got = scan(&p);
        assert_eq!(got.iter().map(|x| x.name.as_str()).collect::<Vec<_>>(), ["medium", "large-v3", "my-whisper-zh", "small"]);
        // 只有 ggml 的要另外配設定檔
        assert_eq!(got.iter().map(|x| x.needs_parts().map(|m| m.name)).collect::<Vec<_>>(), [None, None, None, Some("small")]);
    }

    #[test]
    fn tells_which_ggml_files_work_from_their_header() {
        let r = tmp();
        let p = r.join("ggml-x.bin");
        let mut kind = |vocab, audio, text, mels, kind, len| {
            ggml(&p, vocab, audio, text, mels, kind, len);
            read_ggml(&p).map(|x| x.map(|m| m.name))
        };
        assert_eq!(kind(51865, 12, 12, 80, 1, SMALL_LEN), Some(Ok("small")));
        assert_eq!(kind(51866, 32, 4, 128, 1, 1_624_555_275), Some(Ok("large-v3-turbo")));
        assert_eq!(kind(51866, 32, 32, 128, 1, 3_095_033_483), Some(Ok("large-v3")));
        assert_eq!(kind(51866, 32, 32, 128, 1, 900_000_000), Some(Err(Why::Broken)));
        assert_eq!(kind(51866, 32, 32, 128, 1008, 1_081_140_203), Some(Err(Why::Packed)));
        assert_eq!(kind(51864, 12, 12, 80, 1, SMALL_LEN), Some(Err(Why::English)));
        // large-v2：層數一樣，但頻段不同，配不到設定檔
        assert_eq!(kind(51865, 32, 32, 80, 1, 3_094_623_691), Some(Err(Why::Size)));
        // 偵測靜音用的小模型也叫 ggml-*.bin
        assert_eq!(kind(5, 0, 0, 0, 0, 900_000), None);
    }

    #[tokio::test]
    async fn looking_for_models_lists_everything_and_says_why_not() {
        let r = tmp();
        let memo = r.join("Library/Application Support/Memo/models");
        ggml(&memo.join("ggml-small.bin"), 51865, 12, 12, 80, 1, SMALL_LEN);
        ggml(&memo.join("ggml-large-v3-q5_0.bin"), 51866, 32, 32, 128, 1008, 1_081_140_203);
        ggml(&memo.join("ggml-silero.bin"), 5, 0, 0, 0, 0, 900_000);
        put(&r.join("hub/models--Systran--faster-whisper-small/snapshots/abc"), OK);
        // 不知道是什麼的 model.bin：使用者沒指著它，就不列
        put(&r.join("hub/models--org--other/snapshots/abc"), &["model.bin"]);
        let short = |v: Vec<Seen>| v.into_iter().map(|x| (x.name, x.from, x.why)).collect::<Vec<_>>();
        let mine = Some("Memo AI".to_string());
        // 兩份 small 都列出來，讓他自己挑
        assert_eq!(short(find(&places(&r), None, &r).await), [
            ("small".into(), None, None),
            ("small".into(), mine.clone(), None),
            ("ggml-large-v3-q5_0.bin".into(), mine.clone(), Some(Why::Packed)),
        ]);
        // 指定資料夾：選在外面幾層也找得到，少檔案的也說
        assert_eq!(short(find(&places(&r), Some(&r.join("Library")), &r).await).len(), 2);
        assert_eq!(short(find(&places(&r), Some(&r.join("hub")), &r).await), [("small".into(), None, None), ("abc".into(), None, Some(Why::Broken))]);
        assert!(find(&places(&r), Some(&r.join("nothing")), &r).await.is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn counts_what_is_really_on_the_disk() {
        let r = tmp();
        let repo = r.join("models--Systran--faster-whisper-small");
        let (blobs, snap) = (repo.join("blobs"), repo.join("snapshots/abc"));
        std::fs::create_dir_all(&blobs).unwrap();
        std::fs::create_dir_all(&snap).unwrap();
        // 捷徑指到共用區；blobs 和 snapshots 指的是同一個檔，只算一次
        std::fs::write(r.join("shared"), vec![1u8; 400_000]).unwrap();
        std::os::unix::fs::symlink(r.join("shared"), blobs.join("a")).unwrap();
        std::os::unix::fs::symlink(blobs.join("a"), snap.join("model.bin")).unwrap();
        let near = |n: u64, want: u64| (want..want + 20_000).contains(&n);
        assert!(near(on_disk(&snap), 400_000), "{}", on_disk(&snap));
        // 沒抓完的殘檔也佔空間
        std::fs::write(blobs.join("b.incomplete"), vec![1u8; 200_000]).unwrap();
        assert!(near(on_disk(&snap), 600_000), "{}", on_disk(&snap));
    }

    #[cfg(unix)]
    #[test]
    fn a_link_to_a_missing_file_is_not_a_model() {
        let r = tmp();
        let snap = r.join("hub/models--Systran--faster-whisper-small/snapshots/abc");
        put(&snap, &["config.json", "tokenizer.json", "vocabulary.txt"]);
        std::os::unix::fs::symlink(r.join("gone"), snap.join("model.bin")).unwrap();
        assert!(scan(&places(&r)).is_empty());
    }

    #[test]
    fn what_the_user_picked_wins() {
        let r = tmp();
        let snap = r.join("models--Systran--faster-whisper-small/snapshots/abc");
        put(&snap, OK);
        put(&r.join("hub/models--Systran--faster-whisper-small/snapshots/other"), OK);
        // 名字用看得懂的那一層；快取裡也有同名的，以自己選的為準
        let p = Places { picked: Some(snap.clone()), ..places(&r) };
        assert_eq!(scan(&p).iter().map(|f| (f.name.as_str(), f.path.clone())).collect::<Vec<_>>(), [("small", snap)]);
        // 選的是 ggml 檔也一樣
        let file = r.join("x/ggml-small.bin");
        ggml(&file, 51865, 12, 12, 80, 1, SMALL_LEN);
        let p = Places { picked: Some(file.clone()), ..places(&r) };
        assert_eq!(scan(&p).iter().map(|f| f.path.clone()).collect::<Vec<_>>(), [file]);
    }

    #[test]
    fn a_v3_model_needs_its_own_settings_file() {
        let r = tmp();
        put(&r, &["model.bin", "config.json", "tokenizer.json"]);
        std::fs::write(r.join("vocabulary.json"), serde_json::to_vec(&vec!["a"; 51866]).unwrap()).unwrap();
        assert_eq!(inspect(&r), Err("preprocessor_config.json"));
        std::fs::write(r.join("vocabulary.json"), serde_json::to_vec(&vec!["a"; 51865]).unwrap()).unwrap();
        assert!(inspect(&r).is_ok());
    }

    #[test]
    fn a_named_model_is_never_swapped_for_another() {
        let have = [f("large-v3")];
        assert_eq!(choose("small", None, &have, 24, None), Want::Download("small"));
        assert_eq!(choose(" large-v3 ", None, &have, 24, None), Want::Ready(f("large-v3")));
    }

    #[test]
    fn a_chosen_folder_is_used_and_falls_back_when_gone() {
        let have = [f("my-zh"), f("large-v3")];
        assert_eq!(choose(FOLDER, Some(Path::new("/m/my-zh")), &have, 24, None), Want::Ready(f("my-zh")));
        assert_ne!(choose(FOLDER, Some(Path::new("/m/gone")), &have, 24, None), Want::Ready(f("my-zh")));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn automatic_prefers_what_is_here_and_fits_the_memory() {
        let all = [f("small"), f("large-v3-turbo"), f("large-v3")];
        assert_eq!(choose("auto", None, &all, 24, None), Want::Ready(f("large-v3")));
        assert_eq!(choose("auto", None, &all, 8, None), Want::Ready(f("large-v3-turbo")));
        // 只有對時間用的 small：中文聽寫不夠準，不拿來頂
        assert_eq!(choose("auto", None, &all[..1], 24, None), Want::Download("large-v3-turbo"));
        assert_eq!(choose("", None, &[], 8, None), Want::Download("large-v3-turbo"));
    }

    #[test]
    fn importing_subtitles_uses_whatever_is_here() {
        assert_eq!(choose_for_align(&[f("large-v3")]), Want::Ready(f("large-v3")));
        assert_eq!(choose_for_align(&[f("large-v3"), f("small")]), Want::Ready(f("small")));
        assert_eq!(choose_for_align(&[f("my-zh")]), Want::Ready(f("my-zh")));
        assert_eq!(choose_for_align(&[]), Want::Download("small"));
    }

    #[test]
    fn picks_the_best_model_that_fits_the_card() {
        for (vram, want) in [(16303, "large-v3"), (4096, "large-v3"), (3000, "large-v3-turbo"), (2200, "medium"), (1200, "small"), (256, "small")] {
            assert_eq!(pick_for_vram(Some(vram)), want, "{vram}");
        }
        assert_eq!(pick_for_vram(None), "small");
    }

    #[test]
    fn the_list_marks_what_will_be_used() {
        let r = tmp();
        let l = list(vec![f("large-v3"), f("my-zh")], Want::Ready(f("my-zh")), &r, Some(53_000_000_000), &HashMap::from([("large-v3".into(), 9.5), ("my-zh".into(), 0.0)]), "apple", suggested(None));
        // 量過的才有；壞掉的數字不用
        assert_eq!((l.rows[0].pace, l.rows[1].pace, l.rows[4].pace), (Some(9.5), None, None));
        assert!(spec(l.suggested).is_some());
        assert_eq!(l.rows.iter().map(|x| (x.name.as_str(), x.path.is_some())).collect::<Vec<_>>(), [
            ("large-v3", true),
            ("large-v3-turbo", false),
            ("medium", false),
            ("small", false),
            ("my-zh", true)
        ]);
        assert_eq!(l.active, 4);
        assert_eq!((l.rows[1].size_mb, l.rows[1].disk_mb, l.free_mb), (1622, 1622, Some(53_000)));
        assert_eq!(list(vec![], Want::Download("small"), &r, None, &HashMap::new(), "cpu", "small").active, 3);
    }

    // ---- 下載：對著自己開的小伺服器跑，不碰網路 ----

    static TINY: ModelSpec = ModelSpec {
        name: "tiny-test",
        repo: "o/r",
        rev: "v",
        files: &[
            ModelFile { name: "config.json", bytes: 10 },
            ModelFile { name: "tokenizer.json", bytes: 10 },
            ModelFile { name: "vocabulary.txt", bytes: 10 },
            ModelFile { name: "model.bin", bytes: 200_000 },
        ],
        vram_int8_mb: 1,
    };

    fn body(name: &str) -> Vec<u8> {
        let n = TINY.files.iter().find(|f| f.name == name).unwrap().bytes as usize;
        (0..n).map(|i| (i % 251) as u8).collect()
    }

    /// `cut`：第一次要 model.bin 時只給這麼多就斷。`slow`：一小塊一小塊慢慢給。
    async fn server(cut: Option<usize>, slow: bool) -> (String, Arc<parking_lot::Mutex<Vec<String>>>) {
        use axum::{body::Body, extract::Path as P, http::HeaderMap, response::Response, routing::get, Router};
        let log: Arc<parking_lot::Mutex<Vec<String>>> = Default::default();
        let (l, first) = (log.clone(), Arc::new(AtomicBool::new(true)));
        let app = Router::new().route(
            "/o/r/resolve/v/{name}",
            get(move |P(name): P<String>, h: HeaderMap| {
                let (l, first) = (l.clone(), first.clone());
                async move {
                    let range = h.get("range").map(|v| v.to_str().unwrap().to_string());
                    l.lock().push(format!("{name} {}", range.clone().unwrap_or_default()));
                    let from: usize = range.as_deref().and_then(|r| r.strip_prefix("bytes=")?.strip_suffix('-')?.parse().ok()).unwrap_or(0);
                    let mut data = body(&name)[from..].to_vec();
                    let broken = name == "model.bin" && cut.is_some() && first.swap(false, Ordering::Relaxed);
                    if broken {
                        data.truncate(cut.unwrap());
                    }
                    let chunks: Vec<Vec<u8>> = data.chunks(20_000).map(|c| c.to_vec()).collect();
                    let s = futures_util::stream::unfold((chunks.into_iter(), broken), move |(mut it, broken)| async move {
                        if slow {
                            tokio::time::sleep(Duration::from_millis(200)).await;
                        }
                        match it.next() {
                            Some(c) => Some((Ok(c), (it, broken))),
                            None if broken => {
                                // 等前面給的送到再斷
                                tokio::time::sleep(Duration::from_millis(300)).await;
                                Some((Err(std::io::Error::other("斷線")), (it, false)))
                            }
                            None => None,
                        }
                    });
                    Response::builder().status(if from > 0 { 206 } else { 200 }).body(Body::from_stream(s)).unwrap()
                }
            }),
        );
        let on = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", on.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(on, app).await.unwrap() });
        (url, log)
    }

    #[tokio::test]
    async fn a_broken_download_continues_where_it_stopped() {
        let own = tmp();
        let (url, log) = server(Some(80_000), false).await;
        let seen: parking_lot::Mutex<Vec<(u64, u64)>> = Default::default();
        let dir = fetch(&TINY, &own, &url, &AtomicBool::new(false), |a, b| seen.lock().push((a, b))).await.unwrap();
        assert_eq!(std::fs::read(dir.join("model.bin")).unwrap(), body("model.bin"));
        assert!(!own.join("tiny-test.part").exists());
        assert_eq!(seen.lock().last(), Some(&(200_030, 200_030)));
        let l = log.lock().clone();
        assert!(l.last().unwrap().starts_with("model.bin bytes="), "要接著抓，不是從頭：{l:?}");
        // 已經有了就不再連線
        fetch(&TINY, &own, "http://127.0.0.1:1", &AtomicBool::new(false), |_, _| {}).await.unwrap();
    }

    #[tokio::test]
    async fn cancel_keeps_the_part_and_does_not_look_installed() {
        let own = tmp();
        let (url, _) = server(None, true).await;
        let flag = AtomicBool::new(false);
        // 大檔抓到一半才按取消
        let pressed: parking_lot::Mutex<Option<std::time::Instant>> = Default::default();
        let r = fetch(&TINY, &own, &url, &flag, |n, _| {
            if n > 20_000 && !flag.swap(true, Ordering::Relaxed) {
                *pressed.lock() = Some(std::time::Instant::now());
            }
        })
        .await;
        assert!(matches!(r, Err(AppError::Canceled)));
        assert!(pressed.lock().unwrap().elapsed() < Duration::from_millis(400), "按下去要馬上停");
        assert!(partial(&own, &TINY) > 30, "抓到的要留著");
        assert!(scan(&Places { own: own.clone(), hubs: vec![], picked: None, ggml: vec![] }).is_empty());
        // 再按一次接著抓完
        let (url, log) = server(None, false).await;
        fetch(&TINY, &own, &url, &AtomicBool::new(false), |_, _| {}).await.unwrap();
        assert!(log.lock().iter().any(|x| x.starts_with("model.bin bytes=")));
    }

    #[tokio::test]
    async fn a_shared_model_only_downloads_its_small_files() {
        let own = tmp();
        let (url, log) = server(None, false).await;
        let dir = fetch_parts(&TINY, &own, &url, &AtomicBool::new(false)).await.unwrap();
        assert_eq!(std::fs::read(dir.join("config.json")).unwrap(), body("config.json"));
        assert!(!log.lock().iter().any(|x| x.starts_with("model.bin")), "權重用原本那份，不下載");
        // 不會被當成一個模型；抓過就不再連線
        assert!(scan(&Places { own: own.clone(), hubs: vec![], picked: None, ggml: vec![] }).is_empty());
        fetch_parts(&TINY, &own, "http://127.0.0.1:1", &AtomicBool::new(false)).await.unwrap();
    }

    #[test]
    fn sizes_are_real() {
        // 續傳與「抓完了沒」都靠它；差一個 byte 就永遠抓不完
        assert_eq!(MODELS.iter().map(|m| mb(m.bytes())).collect::<Vec<_>>(), [487, 1531, 1622, 3091]);
        assert!(MODELS.iter().all(|m| m.rev.len() == 40 && m.files.iter().any(|f| f.name == "model.bin")));
    }
}
