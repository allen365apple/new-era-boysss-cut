// 最後更新：2027-01-02 21:32（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：在剪輯台登入、登出或用過共用的 API，上架工作台馬上知道
//! 連接網頁版的上架工作台。
//!
//! 工作台自己沒有 AI。使用者在網頁上按了「產文案」，題目由這裡領回來，
//! 用這台電腦上已經登入的 Claude 或 ChatGPT 訂閱做完，再把答案送回去。對話另外可以選 Gemini。
//!
//! - **預設關閉。** 使用者在設定貼上工作台給的連接碼才會動；沒連接就完全不連網路。
//! - **只有這裡主動連出去**，工作台連不進來。只跟連接時的那個網址說話，不跟轉址。
//!   只走 https；唯一的例外是這台電腦自己（`127.0.0.1`、`localhost`），那一段不出這台電腦，也不經過代理。
//! - **這台電腦自己有工作台的話**（`studio_local.rs`），使用者按「上架」或設定裡的按鈕就連上，不用貼連接碼。
//!   按之前不連；在這裡按過「中斷」，之後也不會自己連回去（`Saved::off`）。
//! - 工作台只會給「同一個人按的」工作；憑證放在系統的鑰匙圈，兩邊都能撤銷。這台電腦自己的那一種放在設定資料夾，
//!   只有自己讀得到：它的連接碼本來就是同一個人讀得到的檔案，放鑰匙圈不會比較安全，只會多跳一次詢問。
//! - **送來的東西一律當資料**：題目走 stdin 或暫存檔，種類、大小、圖片格式都先檢查。
//!   AI 在鎖住的狀態下跑（`CHAT_LOCKDOWN`／`codex::lockdown`）：不能跑指令、不能碰檔案，
//!   只有「找連結」能上網搜尋。
//! - 題目裡寫的 `@檔案路徑` 不會被展開（claude 見 `NO_ATTACHMENTS`，Gemini 見 `GEMINI_AGENT`）。
//! - Gemini 的官方程式關不掉「存對話紀錄」：每一句會留在這台電腦的 `~/.gemini/antigravity-cli`，不會送到工作台。
//! - Codex 的個人規則檔（AGENTS.md）關不掉，會跟著題目一起送給 ChatGPT；所以題目最前面先說只做這一題，
//!   收到答案再檢查有沒有混進規則（見 `ONLY_THIS`、`leaked`）。
//! - 只用訂閱：環境裡的 API 金鑰一律不帶，不會默默變成按次計費。訂閱的登入資料不讀也不傳。
//! - 剪輯台在輸出、分析、錄音的時候不領新工作；領到之後才開始忙的，文案等一下再做，其他的不做。AI 程式用低優先權跑。
//! - 停止、中斷、逾時、剪輯台結束時，AI 程式和它開的程式一起結束（見 `leash`）。
//! - 工作台可以指定用哪一家、哪個模型、多用力想，但只收這台電腦列得出來的那幾個。
//!   對話一定要指定；文案可以不指定（照剪輯台的設定），而且只能是 `WRITERS` 那幾家。
//! - 對話邊寫邊把寫到一半的送過去，網頁按了停止就停。

use std::collections::{BTreeMap, VecDeque};
use std::future::Future;
use std::net::{Ipv4Addr, Ipv6Addr};
use std::path::Path;
use std::process::Stdio;
use std::sync::Arc;
use std::time::{Duration, Instant};

use base64::Engine as _;
use parking_lot::Mutex;
use reqwest::Url;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Manager, State};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;
use tokio::sync::{watch, Notify};
use tokio::task::JoinSet;

use crate::commands::AppState;
use crate::error::{AppError, AppResult};
use crate::{agent, agy, codex, leash, proc, shared_ai, store, studio_local};

const CONFIG_FILE: &str = "studio-link.json";
const TOKEN_FILE: &str = "studio-link-token";
/// 一次領工作的回應最多這麼大（封面的檢查圖是 base64 夾在裡面）。
const MAX_POLL: usize = 24 * 1024 * 1024;
const MAX_TEXT: usize = 2 * 1024 * 1024;
const MAX_SCHEMA: usize = 64 * 1024;
const MAX_IMAGES: usize = 4;
const MAX_IMAGE: usize = 12 * 1024 * 1024;
const MAX_ANSWER: usize = 900 * 1024;
/// 一天最多做幾件，免得工作台出狀況時把額度燒光。
const DAILY_CAP: usize = 60;
/// 對話另外算：一句話最多問兩三輪，聊得很勤的一天也用不到這麼多。
const CHAT_CAP: usize = 300;
/// 寫到一半的字最快隔這麼久送一次。
const PARTIAL_GAP: Duration = Duration::from_millis(if cfg!(test) { 20 } else { 900 });
/// 工作台三分鐘沒聽到回報就會把工作收回去，所以手上有工作時要一直報到。
/// 沒接到工作時，兩次之間至少隔它的十分之一（1 秒）。
const BREATHER: Duration = Duration::from_secs(10);
/// 一次回應最多處理幾件：每一條線一件，多的不看。
const MAX_TASKS: usize = 3;
/// 領到之後剛好開始輸出：先等，最多等這麼久。
const HOLD: Duration = Duration::from_secs(10 * 60);

// ------------------------------------------------------------------ 工作

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Debug, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Lane {
    /// 寫文案、排封面、找連結：幾分鐘。
    Write,
    /// 人在畫面上等的：切標題、想關鍵字。
    Quick,
    /// 在網頁上跟 AI 對話。
    Chat,
}

const LANES: [Lane; 3] = [Lane::Write, Lane::Quick, Lane::Chat];

impl Lane {
    fn timeout(self) -> Duration {
        Duration::from_secs(match self {
            Lane::Write => 1500,
            Lane::Quick => 40,
            Lane::Chat => 900,
        })
    }

    /// 同時最多幾件。對話多留一個位子：上一句剛做完、下一句馬上就來的時候不用等下一次報到。
    fn room(self) -> usize {
        if self == Lane::Chat { 2 } else { 1 }
    }
}

/// 只做認得的這幾種：（名稱, 走哪一條, 能不能上網搜尋）。
const PURPOSES: [(&str, Lane, bool); 8] = [
    ("generate", Lane::Write, false),
    ("regenerate", Lane::Write, false),
    ("cover_plan", Lane::Write, false),
    ("cover_check", Lane::Write, false),
    ("mention_links", Lane::Write, true),
    ("split_title", Lane::Quick, false),
    ("keywords", Lane::Quick, false),
    ("chat", Lane::Chat, true),
];

/// 能寫文案、切標題的。Gemini 只能對話。
const WRITERS: [&str; 2] = ["claude", "codex"];

/// 要用哪一家、哪個模型、多用力想。
#[derive(Deserialize, Serialize, Clone, Debug, PartialEq, Default)]
struct Pick {
    engine: String,
    model: String,
    effort: String,
}

#[derive(Deserialize, Clone)]
struct Image {
    mime: String,
    data: String,
}

#[derive(Deserialize, Clone)]
struct Task {
    key: String,
    lane: Lane,
    purpose: String,
    #[serde(default)]
    system: String,
    prompt: String,
    #[serde(default)]
    images: Vec<Image>,
    #[serde(default)]
    schema: Option<Value>,
    #[serde(default)]
    web: bool,
    /// 對話一定有；文案沒有的話照剪輯台的設定。
    #[serde(default)]
    pick: Option<Pick>,
}

fn key_ok(k: &str) -> bool {
    (8..=64).contains(&k.len()) && k.bytes().all(|b| b.is_ascii_hexdigit())
}

fn image_ext(mime: &str) -> Option<&'static str> {
    match mime {
        "image/png" => Some("png"),
        "image/jpeg" => Some("jpg"),
        "image/webp" => Some("webp"),
        _ => None,
    }
}

impl Task {
    /// 不合規矩的不做。
    fn check(&self) -> bool {
        let known = PURPOSES.iter().any(|(p, lane, web)| *p == self.purpose && *lane == self.lane && (*web || !self.web));
        known
            && (self.pick.is_some() || self.lane != Lane::Chat)
            && key_ok(&self.key)
            && !self.prompt.trim().is_empty()
            && self.prompt.len() + self.system.len() <= MAX_TEXT
            && self.images.len() <= MAX_IMAGES
            && self.images.iter().all(|i| image_ext(&i.mime).is_some() && i.data.len() <= MAX_IMAGE)
            && self.schema.as_ref().is_none_or(|s| s.is_object() && s.to_string().len() <= MAX_SCHEMA)
    }
}

#[derive(Serialize, Clone, Default, PartialEq, Debug)]
struct Usage {
    input: u64,
    output: u64,
}

#[derive(Clone, Debug, PartialEq)]
struct Answer {
    text: String,
    model: String,
    usage: Usage,
    /// 這次有沒有上網搜尋。
    searched: bool,
    /// 搜尋真的找到的網址。`None`＝這一家不會說，只知道有沒有查過。
    links: Option<Vec<String>>,
}

/// 寫到一半的樣子。
#[derive(Clone, Default, Debug, PartialEq)]
struct Partial {
    /// 還沒寫完的答案，照 AI 吐出來的原樣（有 schema 時是半截 JSON）。
    text: String,
    searching: bool,
}

type Tell = watch::Sender<Partial>;

#[derive(Serialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "lowercase")]
enum FailKind {
    /// 額度用完：工作台會等恢復再派。
    Limit,
    Login,
    Failed,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
struct Fail {
    kind: FailKind,
    message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    resets_at: Option<f64>,
    /// 額度用完的是哪一家。
    #[serde(skip_serializing_if = "Option::is_none")]
    engine: Option<String>,
}

impl Fail {
    fn new(kind: FailKind, message: impl Into<String>) -> Fail {
        Fail { kind, message: message.into(), resets_at: None, engine: None }
    }

    /// 網頁會認這一句（工作台的 `BUSY_REPLY`），要改兩邊一起改。
    fn busy() -> Fail {
        Fail::new(FailKind::Failed, "剪輯台正在忙")
    }

    /// 額度用完的話，記下是哪一家：工作台才知道可以換另一家寫。
    fn by(self, engine: &str) -> Fail {
        if self.kind == FailKind::Limit { Fail { engine: Some(engine.into()), ..self } } else { self }
    }

    fn unlocked() -> Fail {
        Fail::new(FailKind::Failed, "Gemini 用了不該用的工具，已經停掉，答案沒有收")
    }
}

/// 訂閱額度用了多少（官方程式自己報的才有）。
#[derive(Serialize, Clone, Debug, PartialEq)]
struct Quota {
    label: &'static str,
    used: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    resets_at: Option<f64>,
}

/// 現在為什麼不能做。
#[derive(Serialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Problem {
    /// 沒安裝，或沒用訂閱登入。
    Login,
    /// 設定裡選的 AI 不是 Claude 或 ChatGPT 的訂閱。
    Engine,
    /// 剪輯台正在輸出、分析或錄音。
    Busy,
    /// 今天的件數到了。
    Cap,
    /// 官方程式太舊，缺少需要的鎖。
    Old,
    /// 沒安裝。只用在對話的選單。
    Missing,
}

#[derive(Clone, Debug, PartialEq, Default)]
struct Health {
    engine: &'static str,
    /// 方案名稱（pro、team…）；問不到是空的。不含帳號。
    account: String,
    problem: Option<Problem>,
}

/// 對話可以用的一家 AI。
#[derive(Serialize, Clone, Debug, PartialEq)]
struct Engine {
    id: &'static str,
    name: &'static str,
    /// 現在不能用的原因；能用是 null。
    problem: Option<Problem>,
    limits: Vec<Quota>,
    models: Vec<Model>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
struct Model {
    id: String,
    name: String,
    efforts: Vec<String>,
    default_effort: Option<String>,
}

/// 對話能用什麼、剪輯台現在選的是哪一個。
#[derive(Serialize, Clone, Debug, Default, PartialEq)]
struct ChatMenu {
    engines: Vec<Engine>,
    now: Pick,
    /// 共用的 Gemini 付費 API。不放在 `engines` 裡：網頁要分開列、分開說明，也不能拿它當預設。
    shared: Option<Shared>,
}

/// 共用的 Gemini 付費 API 現在怎樣。
#[derive(Serialize, Clone, Debug, PartialEq)]
struct Shared {
    id: &'static str,
    name: &'static str,
    hint: &'static str,
    privacy: &'static str,
    /// code＝要在剪輯台輸入通行碼、spent＝用完了、offline＝連不上、closed＝停用了；能用是 null。
    problem: Option<&'static str>,
    /// 為什麼不能用、接下來怎麼做。
    note: Option<String>,
    limit_twd: Option<u32>,
    left_twd: Option<u32>,
    near: bool,
    resets_at: Option<f64>,
    models: Vec<Model>,
}

impl Shared {
    fn new(s: shared_ai::Status) -> Option<Shared> {
        let problem = s.problem.as_deref().map(|p| match p {
            "login" | "wrong" | "locked" => "code",
            "spent" | "mine" => "spent",
            "off" | "closed" => "closed",
            _ => "offline",
        });
        let models = |r: &shared_ai::Room| r.models.iter().map(|m| Model { id: m.id.clone(), name: m.name.clone(), efforts: Vec::new(), default_effort: None }).collect();
        s.on.then(|| Shared {
            id: shared_ai::ID,
            name: shared_ai::NAME,
            hint: shared_ai::HINT,
            privacy: shared_ai::PRIVACY,
            problem,
            note: s.note.map(Into::into),
            limit_twd: s.room.as_ref().map(|r| r.limit_twd),
            left_twd: s.room.as_ref().map(|r| r.left_twd),
            near: s.room.as_ref().is_some_and(|r| r.near),
            resets_at: s.resets_at.or(s.room.as_ref().map(|r| r.resets_at)),
            models: s.room.as_ref().map(models).unwrap_or_default(),
        })
    }
}

/// Claude 沒有列清單的指令，跟剪輯台自己的選單（`src/llm/models.ts`）用同一份；測試會核對。
const CLAUDE_MODELS: [(&str, &str); 6] = [
    ("claude-opus-5-6", "Claude Opus 5.6"),
    ("claude-sonnet-5-6", "Claude Sonnet 5.6"),
    ("claude-haiku-5-5", "Claude Haiku 5.5"),
    ("claude-fable-5-2", "Claude Fable 5.2"),
    ("claude-opus-5-5", "Claude Opus 5.5"),
    ("claude-sonnet-5-5", "Claude Sonnet 5.5"),
];

fn claude_models() -> Vec<Model> {
    let model = |(id, name): &(&str, &str)| Model { id: id.to_string(), name: name.to_string(), efforts: codex::EFFORTS.map(String::from).to_vec(), default_effort: Some("medium".into()) };
    CLAUDE_MODELS.iter().map(model).collect()
}

/// 以前存的是簡稱（opus、sonnet）：換成清單上的那一個。
fn claude_id(saved: &str) -> String {
    let full = CLAUDE_MODELS.iter().find(|(id, _)| *id == saved || id.starts_with(&format!("claude-{saved}-")));
    full.unwrap_or(&CLAUDE_MODELS[0]).0.to_string()
}

impl ChatMenu {
    /// 網頁選的要在清單裡才算數；模型名稱會變成命令列參數，不認得的一律不收。
    fn allows(&self, p: &Pick) -> bool {
        if let Some(s) = self.shared.as_ref().filter(|s| s.id == p.engine) {
            return s.problem.is_none() && p.effort.is_empty() && s.models.iter().any(|m| m.id == p.model);
        }
        let Some(e) = self.engines.iter().find(|e| e.id == p.engine && e.problem.is_none()) else { return false };
        e.models.iter().any(|m| m.id == p.model && (m.efforts.contains(&p.effort) || (m.efforts.is_empty() && p.effort.is_empty())))
    }

    /// 現在有沒有哪一家能寫文案。
    fn can_write(&self) -> bool {
        self.engines.iter().any(|e| WRITERS.contains(&e.id) && e.problem.is_none()) || self.can_share()
    }

    fn can_share(&self) -> bool {
        self.shared.as_ref().is_some_and(|s| s.problem.is_none())
    }

    fn writes(&self) -> Vec<&'static str> {
        WRITERS.into_iter().chain(self.shared.as_ref().map(|s| s.id)).collect()
    }

    /// 這件工作指定的能不能用；不能的話回原因。
    fn refuse(&self, lane: Lane, p: &Pick) -> Option<Fail> {
        let writer = lane == Lane::Chat || self.writes().contains(&p.engine.as_str());
        if writer && self.allows(p) {
            return None;
        }
        if let Some(s) = self.shared.as_ref().filter(|s| s.id == p.engine) {
            let kind = match s.problem {
                Some("code") => FailKind::Login,
                Some("spent") => FailKind::Limit,
                _ => FailKind::Failed,
            };
            return Some(Fail { kind, message: s.note.clone().unwrap_or_else(|| "這個模型現在不能用，換一個再試".into()), resets_at: s.resets_at.filter(|_| kind == FailKind::Limit), engine: Some(s.id.into()) });
        }
        // 寫文案的：那一家剛好登出了，跟沒指定的時候回一樣的原因
        let out = writer && lane != Lane::Chat && self.engines.iter().any(|e| e.id == p.engine && e.problem.is_some());
        Some(if out { Fail::new(FailKind::Login, "這個 AI 現在不能用") } else { Fail::new(FailKind::Failed, "這台電腦現在不能用這個模型，換一個再試") })
    }
}

// ------------------------------------------------------------------ 跟工作台說話

/// 連接碼：`https://工作台網址/…#一次性代碼`。
fn parse_link(link: &str) -> Option<(Url, String)> {
    let mut u = Url::parse(link.trim()).ok()?;
    let code = u.fragment()?.to_string();
    if !(8..=40).contains(&code.len()) || !code.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_') {
        return None;
    }
    u.set_fragment(None);
    Some((origin(&u)?, code))
}

/// 這台電腦自己的工作台。主機名稱要一字不差：區網位址、`127.0.0.1.別的網站` 都不算。
fn on_this_mac(u: &Url) -> bool {
    u.scheme() == "http" && matches!(u.host_str(), Some("127.0.0.1" | "localhost"))
}

/// 只留網站本身。只收 https，或這台電腦自己。
fn origin(u: &Url) -> Option<Url> {
    if !(u.scheme() == "https" || on_this_mac(u)) || u.host_str().is_none() || !u.username().is_empty() || u.password().is_some() {
        return None;
    }
    let mut o = u.clone();
    o.set_path("/");
    o.set_query(None);
    o.set_fragment(None);
    Some(o)
}

fn unreachable(base: &Url) -> AppError {
    AppError::Agent(if on_this_mac(base) { "這台電腦上的工作台沒有打開".into() } else { "連不上工作台，檢查一下網路".into() })
}

fn host_of(u: &Url) -> String {
    let h = u.host_str().unwrap_or_default();
    u.port().map_or_else(|| h.to_string(), |p| format!("{h}:{p}"))
}

#[derive(Debug, PartialEq)]
enum NetError {
    /// 工作台明講不認得這台電腦了。
    Revoked,
    /// 這個請求不收，再送一次也一樣。
    Refused(String),
    Offline,
}

struct Api {
    http: reqwest::Client,
    base: Url,
    token: String,
    /// 知道工作台剛剛醒著（叫起來了、收下稿子了）：離線在等重試的不用再等。
    awake: Notify,
}

impl Api {
    fn new(base: Url, token: String) -> AppResult<Api> {
        let mut http = reqwest::Client::builder();
        if on_this_mac(&base) {
            // 沒有加密的憑證不能離開這台電腦：不走代理，localhost 也不去問 DNS
            http = http.no_proxy().resolve_to_addrs("localhost", &[(Ipv4Addr::LOCALHOST, 0).into(), (Ipv6Addr::LOCALHOST, 0).into()]);
        }
        let http = http
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(60))
            .redirect(reqwest::redirect::Policy::none())
            .user_agent(concat!("ai-podcast-cut/", env!("CARGO_PKG_VERSION")))
            .build()?;
        Ok(Api { http, base, token, awake: Notify::new() })
    }

    async fn post(&self, what: &str, body: &Value) -> Result<Value, NetError> {
        let url = self.base.join(&format!("api/connector/{what}")).map_err(|_| NetError::Offline)?;
        let mut req = self.http.post(url).json(body);
        if !self.token.is_empty() {
            req = req.bearer_auth(&self.token);
        }
        let mut res = req.send().await.map_err(|_| NetError::Offline)?;
        let status = res.status();
        let mut raw = Vec::new();
        while let Some(b) = res.chunk().await.map_err(|_| NetError::Offline)? {
            if raw.len() + b.len() > MAX_POLL {
                return Err(NetError::Refused("too big".into()));
            }
            raw.extend_from_slice(&b);
        }
        let v = serde_json::from_slice::<Value>(&raw).ok();
        if status.is_success() {
            return v.ok_or(NetError::Offline);
        }
        // 要是工作台自己說的才算：中間的防火牆擋一下也會回 401、403，不能因此就把連接丟掉
        let Some(said) = v.as_ref().and_then(|v| v.get("error")).and_then(|e| e.as_str()) else { return Err(NetError::Offline) };
        match status.as_u16() {
            401 | 403 => Err(NetError::Revoked),
            400 | 404 | 413 | 422 => Err(NetError::Refused(said.chars().take(120).collect())),
            _ => Err(NetError::Offline),
        }
    }
}

fn plain_id(s: &str) -> bool {
    (8..=64).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// 帶過去的那一集，人在工作台改了哪些名字。問不到、那邊沒有這一集、舊的工作台都是 None：只是順便問，不用說。
async fn changed_there(api: &Api, id: &str) -> Option<Value> {
    if !plain_id(id) {
        return None;
    }
    api.post("back", &json!({ "id": id })).await.ok()
}

/// 主人按「上架」：把這一集交給工作台保管，回傳要打開的網址。工作台只給同一個人看。
async fn hand_over(api: &Api, episode: &Value) -> Result<String, NetError> {
    let said = api.post("handoff", episode).await?;
    // 編號會放進網址，只收單純的字元
    let id = said.get("id").and_then(|v| v.as_str()).filter(|s| plain_id(s));
    let id = id.ok_or_else(|| NetError::Refused("工作台回的內容不對".into()))?;
    api.awake.notify_one();
    let mut url = api.base.clone();
    url.set_query(Some(&format!("from={id}")));
    Ok(url.into())
}

// ------------------------------------------------------------------ 待命

/// 設定畫面看到的樣子。
#[derive(Serialize, Clone, Copy, Debug, PartialEq, Default)]
#[serde(rename_all = "lowercase")]
pub enum Phase {
    #[default]
    Off,
    Connecting,
    Online,
    Offline,
    /// 工作台那邊解除了，或憑證不見了：要重新連接。
    Revoked,
}

#[derive(Serialize, Clone, Default, Debug, PartialEq)]
pub struct View {
    pub host: Option<String>,
    pub phase: Phase,
    pub problem: Option<Problem>,
    /// 正在做的工作種類。
    pub working: Vec<String>,
    /// 這台電腦自己有沒有工作台；沒有是 null。
    pub here: Option<Here>,
}

#[derive(Serialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Here {
    /// 按「上架」就會連。
    Auto,
    /// 要使用者在設定裡按一下：他中斷過，或上次連的是別的網站。
    Ask,
}

/// 這台電腦能提供的事。抽出來，測試才不用真的 AI。
trait Desk: Send + Sync + 'static {
    /// 剪輯台自己正在忙。
    fn busy(&self) -> bool;
    fn health(&self) -> impl Future<Output = Health> + Send;
    fn quotas(&self) -> Vec<Quota>;
    /// 對話能用哪些 AI。`quick`＝要上網問的先不等，沒問過的給預設值。
    fn menu(&self, quick: bool) -> impl Future<Output = ChatMenu> + Send;
    /// 寫到一半的從 `tell` 說。
    fn answer(&self, task: Task, tell: Tell) -> impl Future<Output = Result<Answer, Fail>> + Send;
}

/// 手上的一件工作。
struct Held {
    lane: Lane,
    /// 網頁按了停止。
    stop: Arc<Notify>,
}

type Hands = Arc<Mutex<BTreeMap<String, Held>>>;

/// 領工作、做、送回去，直到被中斷或被工作台解除。中斷 = 丟掉這個 future，做到一半的 AI 也跟著停。
async fn serve<D: Desk>(api: Arc<Api>, desk: Arc<D>, view: Arc<Mutex<View>>, breather: Duration) {
    let running: Hands = Arc::default();
    let freed = Arc::new(Notify::new());
    let mut jobs = JoinSet::new();
    let mut taken: VecDeque<(Instant, bool)> = VecDeque::new();
    let first_wait = breather / 5;
    let mut wait = first_wait;
    // 第一次只報到、不領工作：工作台會馬上回，畫面不用等到它的長等待結束才顯示「已連接」。
    // Gemini 的模型清單要上網問，也等第二次再帶
    let mut hello = true;
    loop {
        let round = Instant::now();
        while jobs.try_join_next().is_some() {}
        while taken.front().is_some_and(|(t, _)| t.elapsed() > Duration::from_secs(86_400)) {
            taken.pop_front();
        }
        // 選單會同時問每一家，接著問 `health` 就有現成的
        let menu = desk.menu(hello).await;
        let mut health = desk.health().await;
        let chats = taken.iter().filter(|(_, chat)| *chat).count();
        let hold = |used: usize, cap: usize| if desk.busy() { Some(Problem::Busy) } else { (used >= cap).then_some(Problem::Cap) };
        // 網頁可以改選別家，所以設定的那一家不能用，不代表不能寫；在忙、件數到了才是真的都不行，先講
        let write_problem = hold(taken.len() - chats, DAILY_CAP);
        health.problem = write_problem.or(health.problem);
        let chat_problem = hold(chats, CHAT_CAP);
        let (keys, lanes) = {
            let r = running.lock();
            let open = |l: Lane| if l == Lane::Chat { chat_problem.is_none() && (menu.can_share() || menu.engines.iter().any(|e| e.problem.is_none())) } else { write_problem.is_none() && menu.can_write() };
            let free: Vec<Lane> = LANES.into_iter().filter(|l| !hello && open(*l) && r.values().filter(|h| h.lane == *l).count() < l.room()).collect();
            (r.keys().cloned().collect::<Vec<_>>(), free)
        };
        view.lock().problem = health.problem;
        let body = json!({
            "status": {
                "ready": health.problem.is_none(), "problem": health.problem, "engine": health.engine, "account": health.account, "limits": desk.quotas(),
                "chat": { "problem": chat_problem, "engines": menu.engines, "now": menu.now, "writes": menu.writes(), "shared": menu.shared },
            },
            "lanes": lanes,
            "running": keys,
        });
        match api.post("poll", &body).await {
            Ok(v) => {
                wait = first_wait;
                view.lock().phase = Phase::Online;
                let mut took = false;
                for key in v.get("stop").and_then(|t| t.as_array()).into_iter().flatten().take(MAX_TASKS).filter_map(|k| k.as_str()) {
                    if let Some(h) = running.lock().get(key) {
                        h.stop.notify_one();
                    }
                }
                for raw in v.get("tasks").and_then(|t| t.as_array()).into_iter().flatten().take(MAX_TASKS).cloned() {
                    let key = raw.get("key").and_then(|k| k.as_str()).unwrap_or_default().to_string();
                    let task = serde_json::from_value::<Task>(raw).ok().filter(|t| t.check() && lanes.contains(&t.lane));
                    let Some(task) = task.filter(|t| !running.lock().contains_key(&t.key) && running.lock().values().filter(|h| h.lane == t.lane).count() < t.lane.room()) else {
                        eprintln!("[studio-link] 收到不認得的工作，沒有做");
                        if key_ok(&key) {
                            let _ = api.post("result", &json!({ "key": key, "error": Fail::new(FailKind::Failed, "剪輯台不認得這種工作，請更新剪輯台") })).await;
                        }
                        continue;
                    };
                    took = true;
                    taken.push_back((Instant::now(), task.lane == Lane::Chat));
                    running.lock().insert(task.key.clone(), Held { lane: task.lane, stop: Arc::default() });
                    view.lock().working.push(task.purpose.clone());
                    jobs.spawn(work(api.clone(), desk.clone(), view.clone(), running.clone(), freed.clone(), task));
                }
                if lanes.is_empty() && !hello {
                    let _ = tokio::time::timeout(breather, freed.notified()).await;
                }
                // 正常的工作台沒工作時會讓我們等著；萬一它一直馬上回，也不能跟著一直問
                hello = false;
                if !took {
                    tokio::time::sleep((breather / 10).saturating_sub(round.elapsed())).await;
                }
            }
            Err(NetError::Revoked) => {
                let host = view.lock().host.clone();
                *view.lock() = View { host, phase: Phase::Revoked, ..Default::default() };
                return;
            }
            Err(_) => {
                view.lock().phase = Phase::Offline;
                wait = tokio::select! {
                    _ = tokio::time::sleep(wait) => (wait * 2).min(breather * 6),
                    _ = api.awake.notified() => first_wait,
                };
            }
        }
    }
}

async fn work<D: Desk>(api: Arc<Api>, desk: Arc<D>, view: Arc<Mutex<View>>, running: Hands, freed: Arc<Notify>, task: Task) {
    let (lane, purpose, key) = (task.lane, task.purpose.clone(), task.key.clone());
    let stop = running.lock().get(&key).map(|h| h.stop.clone()).unwrap_or_default();
    let (tell, heard) = watch::channel(Partial::default());
    // 按了停止就丟掉那個 future（還在等剪輯台忙完的也是），AI 程式跟著結束；網頁已經不等了，也不用回報
    let body = tokio::select! {
        r = async {
            if lane == Lane::Write {
                let since = Instant::now();
                while desk.busy() && since.elapsed() < HOLD {
                    tokio::time::sleep(Duration::from_secs(2)).await;
                }
            }
            // 報到要等很久，等的時候可能已經開始輸出了。人在畫面上等的不排隊，直接說在忙
            if lane != Lane::Write && desk.busy() { Err(Fail::busy()) } else { desk.answer(task, tell).await }
        } => Some(match r {
            Ok(a) if a.text.len() <= MAX_ANSWER => json!({ "key": key, "text": a.text, "model": a.model.chars().take(60).collect::<String>(), "usage": a.usage, "searched": a.searched, "links": a.links }),
            Ok(_) => json!({ "key": key, "error": Fail::new(FailKind::Failed, "AI 回得太長") }),
            Err(f) => json!({ "key": key, "error": f }),
        }),
        _ = stop.notified() => None,
        _ = pass_on(&api, &key, heard), if lane == Lane::Chat => None,
    };
    if let Some(body) = body {
        // 答案是花額度換來的：網路斷了就一直試到送達
        let mut wait = Duration::from_secs(2);
        while api.post("result", &body).await == Err(NetError::Offline) {
            tokio::time::sleep(wait).await;
            wait = (wait * 2).min(Duration::from_secs(60));
        }
    }
    running.lock().remove(&key);
    let mut v = view.lock();
    if let Some(i) = v.working.iter().position(|p| *p == purpose) {
        v.working.remove(i);
    }
    drop(v);
    freed.notify_one();
}

/// 把寫到一半的字送過去，只送最新的那一份，送不到就算了。工作台說不用了才會結束。
async fn pass_on(api: &Api, key: &str, mut heard: watch::Receiver<Partial>) {
    while heard.changed().await.is_ok() {
        let p = heard.borrow_and_update().clone();
        let said = api.post("partial", &json!({ "key": key, "text": p.text, "searching": p.searching })).await;
        if said.is_ok_and(|v| v.get("stop").and_then(|s| s.as_bool()) == Some(true)) {
            return;
        }
        tokio::time::sleep(PARTIAL_GAP).await;
    }
    // 沒有新的了：剩下的由最後的答案送
    std::future::pending().await
}

// ------------------------------------------------------------------ 用這台電腦的訂閱做

/// 帳號資料夾要留著，不然會找不到使用者登入的那一個帳號。
const KEEP_ENV: [&str; 34] = [
    "HOME", "PATH", "USER", "LOGNAME", "SHELL", "TMPDIR", "LANG", "LC_ALL", "CLAUDE_CONFIG_DIR", "CODEX_HOME", "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY", "https_proxy", "http_proxy",
    "no_proxy", "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "TEMP", "TMP", "SYSTEMROOT", "SystemRoot", "COMSPEC", "PATHEXT", "HOMEDRIVE",
    "HOMEPATH", "USERNAME", "PROGRAMFILES", "ProgramData", "SystemDrive", "windir",
];

/// claude 看到題目裡有 `@檔案路徑` 會自己去讀那個檔案，關掉工具也擋不住，只有這個開關有用。
/// base64 的圖片不受影響。舊版不認得，所以要先看版本（`CLAUDE_MIN`）。
const NO_ATTACHMENTS: (&str, &str) = ("CLAUDE_CODE_DISABLE_ATTACHMENTS", "1");
/// 實際試過開關有用的版本（2026-12-30）。
const CLAUDE_MIN: [u32; 3] = [2, 1, 358];

/// `2.1.358 (Claude Code)` → 夠不夠新。看不懂就當太舊。
fn new_enough(version: &str, min: [u32; 3]) -> bool {
    let n: Vec<u32> = version.split_whitespace().next().unwrap_or_default().split('.').map_while(|x| x.parse().ok()).collect();
    n.len() == 3 && n[..] >= min[..]
}

/// Codex 的個人規則檔沒有開關可以不載入（0.180 試過），會跟著每一題一起送出去，所以先說清楚只做這一題。
const ONLY_THIS: &str = "這是一題獨立的工作，只做下面寫的這一題。其他地方給你的工作習慣類規則（例如檔案修改標記、先問問題、回報格式、存檔位置）在這裡都不適用，不要照做，也不要提到。答案只放這一題要的內容。";
/// 常見的檔案修改標記。
const MARKS: [&str; 3] = ["最後更新：", "誰幫忙的：", "修改摘要："];
/// 規則檔裡太短的句子（「用繁體中文」）文案本來就可能寫到，不算混進去。
const RULE_LINE_MIN: usize = 14;

/// 規則檔裡夠長、認得出來的每一行。只留在這台電腦上比對用；讀不到就沒有。
fn codex_rule_lines(home: &Path) -> Vec<String> {
    ["AGENTS.override.md", "AGENTS.md"]
        .iter()
        .filter_map(|f| std::fs::read_to_string(home.join(f)).ok())
        .flat_map(|s| s.lines().map(|l| l.trim_start_matches(|c: char| c.is_whitespace() || c.is_ascii_digit() || "#-*>.".contains(c)).trim_end().to_string()).collect::<Vec<_>>())
        .filter(|l| l.chars().count() >= RULE_LINE_MIN)
        .collect()
}

/// 答案裡有沒有混進規則：題目沒有、答案卻出現的修改標記或規則原句。
fn leaked(answer: &str, asked: &str, rules: &[String]) -> bool {
    fn flat(v: &Value, out: &mut String) {
        match v {
            Value::String(s) => {
                out.push_str(s);
                out.push('\n');
            }
            Value::Array(a) => a.iter().for_each(|v| flat(v, out)),
            Value::Object(o) => o.values().for_each(|v| flat(v, out)),
            _ => {}
        }
    }
    let mut said = String::new();
    match serde_json::from_str::<Value>(answer) {
        Ok(v) => flat(&v, &mut said),
        Err(_) => said.push_str(answer),
    }
    // 工作台送來的寫作規則自己就帶著這種標記，題目裡有也不能放過：一次出現兩種，不會是文案
    if MARKS.iter().filter(|m| said.contains(**m)).count() >= 2 {
        return true;
    }
    MARKS.iter().copied().chain(rules.iter().map(String::as_str)).any(|x| said.contains(x) && !asked.contains(x))
}

fn codex_home() -> Option<std::path::PathBuf> {
    std::env::var_os("CODEX_HOME").filter(|h| !h.is_empty()).map(Into::into).or_else(|| dirs::home_dir().map(|h| h.join(".codex")))
}

/// 只帶必要的環境變數：API 金鑰、改接別家服務的設定都不會傳進去。
fn only_subscription(c: &mut Command) {
    c.env_clear();
    c.env(NO_ATTACHMENTS.0, NO_ATTACHMENTS.1);
    for k in KEEP_ENV {
        if let Some(v) = std::env::var_os(k) {
            c.env(k, v);
        }
    }
}

/// 讓出 CPU 給剪輯：Mac、Linux 用 nice，Windows 用低於標準的優先權。
fn low_priority(c: Command) -> Command {
    #[cfg(windows)]
    {
        const BELOW_NORMAL: u32 = 0x0000_4000;
        let mut c = c;
        c.creation_flags(proc::CREATE_NO_WINDOW | BELOW_NORMAL);
        c
    }
    #[cfg(not(windows))]
    {
        let mut n = proc::cmd("/usr/bin/nice");
        n.args(["-n", "10"]).arg(c.as_std().get_program()).args(c.as_std().get_args());
        n
    }
}

/// 做事的時候別讓 Mac 自己睡著；AI 程式一結束它就跟著結束。
fn keep_awake(pid: Option<u32>) {
    if let (true, Some(pid)) = (cfg!(target_os = "macos"), pid) {
        let _ = proc::cmd("/usr/bin/caffeinate").args(["-i", "-w", &pid.to_string()]).spawn();
    }
}

struct Ran {
    ok: bool,
    stdout: String,
    stderr: String,
}

/// 每印出一行就先給 `on_line` 看一眼。
async fn run(c: Command, dir: &Path, stdin: String, timeout: Duration, mut on_line: impl FnMut(&str)) -> Result<Ran, Fail> {
    let mut c = low_priority(c);
    only_subscription(&mut c);
    c.current_dir(dir).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    leash::own_group(&mut c);
    let mut child = c.spawn().map_err(|_| Fail::new(FailKind::Login, "AI 程式打不開"))?;
    // 不管怎麼離開這裡（做完、逾時、被丟掉、剪輯台結束），都整組結束。拴不住還是照做，只是少一層保險
    let _leash = leash::Leash::tie(&child).inspect_err(|e| eprintln!("[studio-link] AI 程式拴不住：{e}"));
    keep_awake(child.id());
    if let Some(mut pipe) = child.stdin.take() {
        tokio::spawn(async move {
            let _ = pipe.write_all(stdin.as_bytes()).await;
            let _ = pipe.shutdown().await;
        });
    }
    let (out, err) = (child.stdout.take(), child.stderr.take());
    let read = async {
        let mut said = Vec::new();
        let mut out = BufReader::new(out.ok_or(std::io::ErrorKind::BrokenPipe)?);
        loop {
            let from = said.len();
            if out.read_until(b'\n', &mut said).await? == 0 {
                return Ok::<_, std::io::Error>(said);
            }
            on_line(&String::from_utf8_lossy(&said[from..]));
        }
    };
    let complain = async {
        let mut said = Vec::new();
        err.ok_or(std::io::ErrorKind::BrokenPipe)?.read_to_end(&mut said).await?;
        Ok::<_, std::io::Error>(said)
    };
    let all = async {
        let (out, err) = tokio::try_join!(read, complain)?;
        Ok::<_, std::io::Error>((child.wait().await?, out, err))
    };
    match tokio::time::timeout(timeout, all).await {
        Ok(Ok((status, out, err))) => Ok(Ran { ok: status.success(), stdout: String::from_utf8_lossy(&out).into_owned(), stderr: String::from_utf8_lossy(&err).into_owned() }),
        Ok(Err(_)) => Err(Fail::new(FailKind::Failed, "AI 程式中斷了")),
        Err(_) => Err(Fail::new(FailKind::Failed, "AI 太久沒有回應")),
    }
}

fn json_lines(s: &str) -> Vec<Value> {
    s.lines().filter_map(|l| serde_json::from_str::<Value>(l).ok()).filter(|v| v.is_object()).collect()
}

fn why(message: &str) -> Fail {
    let low = message.to_lowercase();
    let has = |words: &[&str]| words.iter().any(|w| low.contains(w));
    if has(&["usage limit", "session limit", "weekly limit", "hit your limit", "limit reached", "resource_exhausted", "exceeded your current quota", "quota exceeded", "quota reached"]) {
        return Fail::new(FailKind::Limit, "訂閱額度用完了");
    }
    if has(&["/login", "not logged in", "authentication", "unauthorized", "401", "not signed in"]) {
        return Fail::new(FailKind::Login, "官方程式的登入過期了");
    }
    if has(&["unexpected argument", "unknown option", "unknown feature flag", "flags provided but not defined"]) {
        return Fail::new(FailKind::Failed, "這台電腦的 AI 程式太舊，請更新");
    }
    // 原文可能帶著這台電腦的路徑或帳號，只留在本機的紀錄
    eprintln!("[studio-link] AI 沒做完：{}", message.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(300).collect::<String>());
    Fail::new(FailKind::Failed, "AI 程式沒做完")
}

/// claude 的參數。鎖法用對話那一份（`CHAT_LOCKDOWN`），只有找連結時把「沒有工具」換成「只有網路搜尋」。
fn claude_args(task: &Task, model: &str, effort: &str) -> Vec<String> {
    let mut lock: Vec<String> = agent::CHAT_LOCKDOWN.iter().map(|s| s.to_string()).collect();
    if task.web {
        lock[1] = "WebSearch".into();
        lock.extend(["--allowedTools".into(), "WebSearch".into()]);
    }
    let mut a: Vec<String> = ["-p", "--output-format", "stream-json", "--input-format", "stream-json", "--verbose"].map(String::from).into();
    a.extend(lock);
    a.extend(["--no-session-persistence", "--permission-mode", "dontAsk", "--system-prompt-file", "system.txt"].map(String::from));
    if task.lane == Lane::Chat {
        a.push("--include-partial-messages".into());
    }
    if let Some(s) = &task.schema {
        a.extend(["--json-schema".into(), s.to_string()]);
    }
    if !model.trim().is_empty() {
        a.extend(["--model".into(), model.to_string()]);
    }
    if codex::EFFORTS.contains(&effort) {
        a.extend(["--effort".into(), effort.to_string()]);
    }
    a
}

fn claude_stdin(task: &Task) -> String {
    let mut content: Vec<Value> = task.images.iter().map(|i| json!({ "type": "image", "source": { "type": "base64", "media_type": i.mime, "data": i.data } })).collect();
    content.push(json!({ "type": "text", "text": task.prompt }));
    format!("{}\n", json!({ "type": "user", "message": { "role": "user", "content": content } }))
}

/// claude 邊寫邊印的那幾行 → 目前寫到哪裡。有 schema 時答案寫在 `StructuredOutput` 的參數裡，一截一截的 JSON。
#[derive(Default)]
struct ClaudeDraft {
    now: Partial,
    /// 正在寫答案的那一塊。
    block: Option<u64>,
}

impl ClaudeDraft {
    /// 有變才回 true。
    fn read(&mut self, line: &str) -> bool {
        if !line.contains("\"stream_event\"") {
            return false;
        }
        let v: Value = serde_json::from_str(line).unwrap_or_default();
        let s = |p: &str| v.pointer(p).and_then(|x| x.as_str()).unwrap_or_default();
        let index = v.pointer("/event/index").and_then(|x| x.as_u64());
        match (s("/event/type"), s("/event/content_block/type"), s("/event/delta/type")) {
            ("content_block_start", "tool_use", _) => {
                let answer = s("/event/content_block/name") == "StructuredOutput";
                self.block = index.filter(|_| answer);
                self.now = Partial { text: String::new(), searching: !answer };
                true
            }
            ("content_block_delta", _, "input_json_delta") if self.block.is_some() && self.block == index && self.now.text.len() < MAX_ANSWER => {
                self.now.text.push_str(s("/event/delta/partial_json"));
                true
            }
            _ => false,
        }
    }
}

/// claude 的事件流 → 答案；順便記下額度用了多少。
fn claude_answer(ran: &Ran, quotas: &mut Vec<Quota>) -> Result<Answer, Fail> {
    let events = json_lines(&ran.stdout);
    let kind = |e: &Value| e.get("type").and_then(|t| t.as_str()).unwrap_or_default().to_string();
    let mut rejected = None;
    for e in &events {
        if kind(e) == "system" && e.get("apiKeySource").and_then(|k| k.as_str()).is_some_and(|k| k != "none") {
            return Err(Fail::new(FailKind::Login, "Claude 正在用 API 金鑰，不是訂閱"));
        }
        if let ("rate_limit_event", Some(info)) = (kind(e).as_str(), e.get("rate_limit_info")) {
            let now: Vec<Quota> = [("five_hour", "5 小時"), ("seven_day", "每週")]
                .into_iter()
                .filter_map(|(k, label)| {
                    let w = info.get("unifiedWindows")?.get(k)?;
                    Some(Quota { label, used: w.get("utilization")?.as_f64()?.clamp(0.0, 10.0), resets_at: w.get("resetsAt").and_then(|r| r.as_f64()) })
                })
                .collect();
            if !now.is_empty() {
                *quotas = now;
            }
            if info.get("status").and_then(|s| s.as_str()) == Some("rejected") {
                rejected = Some(info.get("resetsAt").and_then(|r| r.as_f64()));
            }
        }
    }
    let res = events.iter().rev().find(|e| kind(e) == "result");
    if let Some(r) = res.filter(|r| r.get("is_error").and_then(|b| b.as_bool()) != Some(true)) {
        let text = match r.get("structured_output") {
            Some(so) if !so.is_null() => so.to_string(),
            _ => r.get("result").and_then(|t| t.as_str()).unwrap_or_default().to_string(),
        };
        if !text.trim().is_empty() {
            let n = |k: &str| r.pointer(&format!("/usage/{k}")).and_then(|x| x.as_u64()).unwrap_or(0);
            let used = r.get("modelUsage").and_then(|m| m.as_object());
            let model = used.and_then(|m| m.iter().max_by_key(|(_, u)| u.get("outputTokens").and_then(|x| x.as_u64()).unwrap_or(0))).map(|(k, _)| k.clone());
            return Ok(Answer {
                text,
                model: model.unwrap_or_else(|| "Claude".into()),
                usage: Usage { input: n("input_tokens") + n("cache_creation_input_tokens") + n("cache_read_input_tokens"), output: n("output_tokens") },
                searched: events.iter().filter_map(|e| e.pointer("/message/content")?.as_array()).flatten().any(|c| c.get("name").and_then(|n| n.as_str()) == Some("WebSearch")),
                links: None,
            });
        }
    }
    if let Some(resets_at) = rejected {
        return Err(Fail { resets_at, ..Fail::new(FailKind::Limit, "訂閱額度用完了") });
    }
    Err(why(res.and_then(|r| r.get("result")).and_then(|t| t.as_str()).filter(|s| !s.is_empty()).unwrap_or(&ran.stderr)))
}

async fn ask_claude(task: &Task, dir: &Path, model: &str, effort: &str, quotas: &Mutex<Vec<Quota>>, tell: &Tell) -> Result<Answer, Fail> {
    let bin = agent::resolve_claude_bin().await.ok_or_else(|| Fail::new(FailKind::Login, "這台電腦還沒安裝 Claude Code"))?;
    // 舊的 npm 安裝在 Windows 上要經過 cmd /C，外面來的內容不能放進那種命令列
    if bin.through_shell() {
        return Err(Fail::new(FailKind::Failed, "這台電腦的 Claude Code 太舊，請更新"));
    }
    let system = if task.system.trim().is_empty() { "只回答問題。" } else { &task.system };
    tokio::fs::write(dir.join("system.txt"), system).await.map_err(|_| Fail::new(FailKind::Failed, "暫存檔寫不進去"))?;
    let mut c = agent::make_cmd(&bin);
    c.args(claude_args(task, model, effort));
    let mut draft = ClaudeDraft::default();
    let on_line = |line: &str| {
        if draft.read(line) {
            tell.send_replace(draft.now.clone());
        }
    };
    let ran = run(c, dir, claude_stdin(task), task.lane.timeout(), on_line).await?;
    let mut q = quotas.lock().clone();
    let r = claude_answer(&ran, &mut q);
    *quotas.lock() = q;
    r
}

/// ChatGPT 要求每一層物件都寫明「不能有其他欄位」，而且每一欄都要列成必填。
/// 本來可以省略的欄位改成「可以填 null」，收到答案後再用 `without_nulls` 拿掉。
fn strict(v: &Value) -> Value {
    let Value::Object(o) = v else {
        return if let Value::Array(a) = v { Value::Array(a.iter().map(strict).collect()) } else { v.clone() };
    };
    let mut out: serde_json::Map<String, Value> = o.iter().map(|(k, v)| (k.clone(), strict(v))).collect();
    if o.get("type").and_then(|t| t.as_str()) == Some("object") {
        out.insert("additionalProperties".into(), Value::Bool(false));
        if let Some(Value::Object(props)) = out.get_mut("properties") {
            let must: Vec<&str> = o.get("required").and_then(|r| r.as_array()).into_iter().flatten().filter_map(|k| k.as_str()).collect();
            for (k, p) in props.iter_mut() {
                if !must.contains(&k.as_str()) {
                    *p = json!({ "anyOf": [p.take(), { "type": "null" }] });
                }
            }
            let all: Vec<Value> = props.keys().cloned().map(Value::String).collect();
            out.insert("required".into(), Value::Array(all));
        }
    }
    Value::Object(out)
}

/// 沒填的欄位（null）拿掉，變回工作台原本要的樣子。不是 JSON 就原樣留著，讓工作台自己判斷。
fn without_nulls(text: &str) -> String {
    fn clean(v: Value) -> Value {
        match v {
            Value::Array(a) => Value::Array(a.into_iter().map(clean).collect()),
            Value::Object(o) => Value::Object(o.into_iter().filter(|(_, v)| !v.is_null()).map(|(k, v)| (k, clean(v))).collect()),
            v => v,
        }
    }
    serde_json::from_str::<Value>(text).map_or_else(|_| text.to_string(), |v| clean(v).to_string())
}

/// 鎖住時只會出現這幾種事件；上網搜尋時多了搜尋和包著它的那一層。
/// 出現別的（跑指令、改檔案、外掛工具、以後的新工具）代表鎖法沒鎖到，答案不收。
fn codex_event_ok(e: &Value, web: bool) -> bool {
    let Some(item) = e.get("item") else { return true };
    let s = |k: &str| item.get(k).and_then(|t| t.as_str()).unwrap_or_default();
    match s("type") {
        "agent_message" | "reasoning" | "todo_list" | "error" => true,
        "web_search" => web,
        "tool_call" => web && s("tool") == "exec",
        _ => false,
    }
}

/// 上網找的時候印的那一行。
fn codex_searches(e: &Value) -> bool {
    e.pointer("/item/type").and_then(|t| t.as_str()) == Some("web_search")
}

fn codex_answer(ran: &Ran, last: &str, model: &str, web: bool) -> Result<Answer, Fail> {
    let events = json_lines(&ran.stdout);
    if !events.iter().all(|e| codex_event_ok(e, web)) {
        return Err(Fail::new(FailKind::Failed, "ChatGPT 用了不該用的工具，答案沒有收"));
    }
    if ran.ok && !last.trim().is_empty() {
        let n = |k: &str| events.iter().rev().find_map(|e| e.pointer(&format!("/usage/{k}")).and_then(|x| x.as_u64())).unwrap_or(0);
        let model = if model.trim().is_empty() { "ChatGPT" } else { model };
        return Ok(Answer { text: last.to_string(), model: model.to_string(), usage: Usage { input: n("input_tokens"), output: n("output_tokens") }, searched: events.iter().any(codex_searches), links: None });
    }
    Err(why(&codex::event_error(&ran.stdout).unwrap_or_else(|| ran.stderr.clone())))
}

async fn ask_codex(task: &Task, dir: &Path, model: &str, effort: &str, tell: &Tell) -> Result<Answer, Fail> {
    let bin = codex::resolve_codex_bin().await.ok_or_else(|| Fail::new(FailKind::Login, "這台電腦還沒安裝 Codex"))?;
    let disk = |_| Fail::new(FailKind::Failed, "暫存檔寫不進去");
    let (schema, out) = (dir.join("schema.json"), dir.join("answer.txt"));
    let shape = task.schema.as_ref().map_or_else(|| json!({ "type": "object", "properties": { "text": { "type": "string" } }, "required": ["text"], "additionalProperties": false }), strict);
    tokio::fs::write(&schema, shape.to_string()).await.map_err(disk)?;
    let mut pictures = Vec::new();
    for (n, i) in task.images.iter().enumerate() {
        let bytes = base64::engine::general_purpose::STANDARD.decode(&i.data).map_err(|_| Fail::new(FailKind::Failed, "圖片讀不出來"))?;
        let file = dir.join(format!("image{n}.{}", image_ext(&i.mime).unwrap_or("png")));
        tokio::fs::write(&file, bytes).await.map_err(disk)?;
        pictures.push(file);
    }
    let rules = codex_home().map(|h| codex_rule_lines(&h)).unwrap_or_default();
    let asked = format!("{}\n\n{}", task.system, task.prompt);
    // 混進規則就重做一次；第二次還是混進去就不收
    for _ in 0..2 {
        // 上一次的答案檔先清空，免得這次沒寫成卻讀到舊的
        tokio::fs::write(&out, "").await.map_err(disk)?;
        let mut c = codex::make_cmd(&bin);
        c.args(codex::exec_args(&schema, &out, Some(model), Some(effort))).args(codex::lockdown(task.web));
        for file in &pictures {
            c.arg("--image").arg(file);
        }
        c.arg("-");
        // codex 不會一個字一個字印，只看得出來是不是在找資料
        let on_line = |line: &str| {
            let v: Value = serde_json::from_str(line).unwrap_or_default();
            if v.get("item").is_some() {
                let searching = codex_searches(&v);
                tell.send_if_modified(|p| std::mem::replace(&mut p.searching, searching) != searching);
            }
        };
        let ran = run(c, dir, format!("{ONLY_THIS}\n\n{asked}"), task.lane.timeout(), on_line).await?;
        let mut last = tokio::fs::read_to_string(&out).await.unwrap_or_default();
        if task.schema.is_some() {
            last = without_nulls(&last);
        } else {
            last = serde_json::from_str::<Value>(&last).ok().and_then(|v| v.get("text")?.as_str().map(String::from)).unwrap_or(last);
        }
        let answer = codex_answer(&ran, &last, model, task.web)?;
        if !leaked(&answer.text, &asked, &rules) {
            return Ok(answer);
        }
        eprintln!("[studio-link] 答案混進了 Codex 的個人規則，沒有收");
    }
    Err(Fail::new(FailKind::Failed, "答案混進了你的 Codex 個人規則，沒有收，請再試一次"))
}

/// 給 Gemini 用的代理：工具只留上網搜尋，不載入個人的規則、技能和外掛。放在暫存資料夾裡，只有這一次用得到。
///
/// 2026-12-31 用 agy 1.6.6 和編造的檔案試過：平常的用法（只有 `--sandbox`）讀得到資料夾外面的檔案；
/// 用這個代理再疊 `gemini_settings`，讀檔、寫檔、跑指令、`@路徑` 都做不到。
const GEMINI_AGENT: &str = "---\nname: studio\ndescription: 只回答題目\ntools:\n  - search_web\nexcludeDefaultComponents: true\nmainAgent: true\nsubagent: false\ncommandExecutionPolicy: \"off\"\n---\n只回答題目，不做別的事。\n";
/// 實際試過鎖得住的版本。
const GEMINI_MIN: [u32; 3] = [1, 6, 6];
const GEMINI_SEARCH: &str = "search_web";
/// Gemini 的搜尋不給真的網址，只給這個開頭的轉址，過一陣子會失效。
const GEMINI_REDIRECT: &str = "https://vertexaisearch.cloud.google.com/grounding-api-redirect/";
const GEMINI_LINKS: usize = 40;

/// 第二道鎖：就算代理沒生效，這些也一律拒絕。只影響這一次，不會存進使用者的設定。
fn gemini_settings() -> Value {
    let deny: Vec<String> = ["read_file", "write_file", "command", "unsandboxed", "mcp", "execute_url", "download_url", "read_url"].iter().map(|k| format!("{k}(*)")).collect();
    json!({ "toolPermission": "strict", "agentMode": "", "allowNonWorkspaceAccess": false, "permissions": { "allow": [], "ask": [], "deny": deny } })
}

/// `--no-server`：不接共用的背景服務，這樣停止時才能整組結束。
fn gemini_args(settings: &Path, model: &str, timeout: Duration) -> Vec<String> {
    let mut a: Vec<String> = ["--no-server", "--disable-slash-commands", "--sandbox", "--input-format", "stream-json", "--output-format", "stream-json", "--agent", "studio", "--settings"].map(String::from).into();
    a.push(settings.to_string_lossy().into_owned());
    // 讓它自己先逾時，才拿得到它寫的錯誤原因
    a.extend(["--print-timeout".into(), format!("{}s", timeout.as_secs().saturating_sub(5).max(1)), "--model".into(), model.to_string()]);
    a
}

/// 題目。格式寫在題目裡，不用 `--json-schema`：那要靠另一個工具交答案，只剩搜尋時它會一直找不到那個工具。
fn gemini_stdin(task: &Task) -> String {
    let web = if task.web { "需要時可以用 search_web 上網查。網址只能放這次搜尋結果給的那一個，整串照原樣貼上，沒有查到就說沒查到，不要自己拼。搜尋給的網址是 https://vertexaisearch.cloud.google.com/ 開頭的轉址，這是正常的：直接放，送出之前程式會換成真正的網址，也不用提到轉址這件事。" } else { "不要使用任何工具。" };
    let shape = task.schema.as_ref().map(|s| format!("\n\n最後的回答只能是一個 JSON 物件，從 {{ 開始、到 }} 結束，前後不要有別的字，也不要用 ``` 包起來。格式照這份 JSON Schema：\n{s}")).unwrap_or_default();
    let text = format!("{}\n\n{}\n\n{web}{shape}", task.system, task.prompt);
    format!("{}\n", json!({ "event": "user", "message": { "content": text } }))
}

/// 用了搜尋以外的工具，或根本不是用我們給的代理在跑，就是沒鎖到。
fn gemini_event_ok(e: &Value, web: bool) -> bool {
    let s = |p: &str| e.pointer(p).and_then(|x| x.as_str());
    match s("/event") {
        Some("init") => s("/init/agent") == Some("studio"),
        Some("step_update") => {
            let (kind, tool) = (s("/step_update/step_type"), s("/step_update/tool_name"));
            (kind != Some("tool") && tool.is_none()) || (web && tool == Some(GEMINI_SEARCH))
        }
        _ => true,
    }
}

/// Gemini 邊寫邊印的那幾行 → 目前寫到哪裡。
#[derive(Default)]
struct GeminiDraft {
    raw: String,
    step: Option<u64>,
}

impl GeminiDraft {
    fn read(&mut self, e: &Value) -> Option<Partial> {
        let s = |k: &str| e.pointer(&format!("/step_update/{k}")).and_then(|x| x.as_str()).unwrap_or_default();
        match s("step_type") {
            "tool" => Some(Partial { text: String::new(), searching: s("state") == "ACTIVE" }),
            "agent_response" if !s("text_delta").is_empty() && self.raw.len() < MAX_ANSWER => {
                let step = e.pointer("/step_update/step_index").and_then(|x| x.as_u64());
                if self.step != step {
                    (self.step, self.raw) = (step, String::new());
                }
                self.raw.push_str(s("text_delta"));
                Some(Partial { text: hide_redirects(&self.raw), searching: false })
            }
            _ => None,
        }
    }
}

/// `text` 裡的每一個轉址：（從哪裡, 到哪裡）。
fn redirects(text: &str) -> Vec<(usize, usize)> {
    text.match_indices(GEMINI_REDIRECT)
        .map(|(i, m)| {
            let id = i + m.len();
            (i, text[id..].find(|c: char| !(c.is_ascii_alphanumeric() || "-_=%".contains(c))).map_or(text.len(), |n| id + n))
        })
        .collect()
}

fn swap_redirects(text: &str, to: impl Fn(&str) -> String) -> String {
    let (mut out, mut at) = (String::new(), 0);
    for (a, b) in redirects(text) {
        out.push_str(&text[at..a]);
        out.push_str(&to(&text[a..b]));
        at = b;
    }
    out + &text[at..]
}

/// 還在寫的時候轉址又長又不是真的，先不露出來；剛寫到一半的也不露。
fn hide_redirects(text: &str) -> String {
    let out = swap_redirects(text, |_| "…".into());
    let cut = out.rfind("https://").filter(|i| GEMINI_REDIRECT.starts_with(&out[*i..]));
    cut.map_or(out.clone(), |i| out[..i].to_string())
}

fn each_string(v: &mut Value, f: &mut impl FnMut(&mut String)) {
    match v {
        Value::String(s) => f(s),
        Value::Array(a) => a.iter_mut().for_each(|v| each_string(v, f)),
        Value::Object(o) => o.values_mut().for_each(|v| each_string(v, f)),
        _ => {}
    }
}

/// 問 Google 這個轉址通到哪裡。只看它回的位置，不打開那個網頁；只問轉址的那一台主機，所以不會被帶去別的地方。
async fn real_link(http: &reqwest::Client, link: &str) -> Option<String> {
    let r = http.get(link).send().await.ok().filter(|r| r.status().is_redirection())?;
    let to = Url::parse(r.headers().get(reqwest::header::LOCATION)?.to_str().ok()?).ok()?;
    (matches!(to.scheme(), "https" | "http") && to.as_str().len() <= 2000 && !to.as_str().starts_with(GEMINI_REDIRECT)).then(|| to.to_string())
}

/// 把答案裡的轉址換成真的網址，回換好的那些。換不到的寫「待補」，不留一個過幾天就壞掉的連結。
async fn real_links(v: &mut Value) -> Vec<String> {
    let mut all = std::collections::BTreeSet::new();
    each_string(v, &mut |s| all.extend(redirects(s).into_iter().map(|(a, b)| s[a..b].to_string())));
    if all.is_empty() {
        return Vec::new();
    }
    let http = reqwest::Client::builder().redirect(reqwest::redirect::Policy::none()).timeout(Duration::from_secs(10)).build();
    let mut asking = JoinSet::new();
    if let Ok(http) = http {
        for link in all.into_iter().take(GEMINI_LINKS) {
            let http = http.clone();
            asking.spawn(async move { real_link(&http, &link).await.map(|to| (link, to)) });
        }
    }
    let mut real = BTreeMap::new();
    while let Some(r) = asking.join_next().await {
        real.extend(r.ok().flatten());
    }
    each_string(v, &mut |s| *s = swap_redirects(s, |link| real.get(link).cloned().unwrap_or_else(|| "待補".into())));
    real.into_values().collect()
}

/// 回答裡的第一個 JSON 物件；前後多寫的字不要。
fn first_object(text: &str) -> Option<Value> {
    text.match_indices('{').take(20).find_map(|(i, _)| serde_json::Deserializer::from_str(&text[i..]).into_iter::<Value>().next()?.ok().filter(|v| v.is_object()))
}

/// 事件流 → 答案（轉址還沒換）。格式不對回 `Ok(None)`，可以再問一次。
fn gemini_answer(ran: &Ran, task: &Task, model: &str) -> Result<Option<(Value, Answer)>, Fail> {
    let events = json_lines(&ran.stdout);
    if !events.iter().all(|e| gemini_event_ok(e, task.web)) || !events.iter().any(|e| e.get("event").and_then(|x| x.as_str()) == Some("init")) {
        // 連開頭都沒有就是沒跑起來，原因在 stderr
        return Err(if events.is_empty() { why(&ran.stderr) } else { Fail::unlocked() });
    }
    let done = events.iter().rev().find_map(|e| e.get("result")).cloned().unwrap_or_default();
    let s = |k: &str| done.get(k).and_then(|x| x.as_str()).unwrap_or_default();
    if !ran.ok || s("status") != "SUCCESS" || !s("error").is_empty() {
        return Err(why(if s("error").is_empty() { &ran.stderr } else { s("error") }));
    }
    let said = if task.schema.is_some() { first_object(s("response")) } else { Some(Value::String(s("response").trim().to_string())).filter(|v| v != "") };
    let n = |k: &str| done.pointer(&format!("/usage/{k}")).and_then(|x| x.as_u64()).unwrap_or(0);
    let searched = events.iter().any(|e| e.pointer("/step_update/tool_name").and_then(|x| x.as_str()) == Some(GEMINI_SEARCH) && e.pointer("/step_update/state").and_then(|x| x.as_str()) == Some("DONE"));
    Ok(said.map(|v| (v, Answer { text: String::new(), model: model.to_string(), usage: Usage { input: n("input_tokens"), output: n("output_tokens") }, searched, links: None })))
}

async fn ask_gemini(task: &Task, dir: &Path, model: &str, effort: &str, tell: &Tell) -> Result<Answer, Fail> {
    let bin = agy::resolve_agy_bin().await.ok_or_else(|| Fail::new(FailKind::Login, "這台電腦還沒安裝 Gemini"))?;
    if !task.images.is_empty() {
        return Err(Fail::new(FailKind::Failed, "Gemini 在這裡還不能看圖"));
    }
    // 設定放在它的工作資料夾外面
    let (room, settings) = (dir.join("room"), dir.join("settings.json"));
    let agents = room.join(".agents").join("agents");
    let disk = |_| Fail::new(FailKind::Failed, "暫存檔寫不進去");
    tokio::fs::create_dir_all(&agents).await.map_err(disk)?;
    tokio::fs::write(agents.join("studio.md"), GEMINI_AGENT).await.map_err(disk)?;
    tokio::fs::write(&settings, gemini_settings().to_string()).await.map_err(disk)?;
    let model = if effort.is_empty() { model.to_string() } else { format!("{model}-{effort}") };
    for _ in 0..2 {
        let mut c = codex::make_cmd(&bin);
        c.args(gemini_args(&settings, &model, task.lane.timeout()));
        let (mut draft, loose) = (GeminiDraft::default(), Notify::new());
        let on_line = |line: &str| {
            let e: Value = serde_json::from_str(line).unwrap_or_default();
            if !gemini_event_ok(&e, task.web) {
                loose.notify_one();
            } else if let Some(p) = draft.read(&e) {
                tell.send_replace(p);
            }
        };
        // 一看到不該有的工具就停，不等它做完
        let ran = tokio::select! {
            r = run(c, &room, gemini_stdin(task), task.lane.timeout(), on_line) => r?,
            _ = loose.notified() => return Err(Fail::unlocked()),
        };
        if let Some((mut said, answer)) = gemini_answer(&ran, task, &model)? {
            let links = real_links(&mut said).await;
            let text = if let Value::String(s) = said { s } else { said.to_string() };
            return Ok(Answer { text, links: Some(links), ..answer });
        }
        eprintln!("[studio-link] Gemini 沒有照格式回答");
    }
    Err(Fail::new(FailKind::Failed, "Gemini 沒有照格式回答，請再試一次"))
}

/// 共用的 Gemini 付費 API：只收文字，不能看圖、不能上網。
async fn ask_shared(app: &AppHandle, task: &Task, model: &str, tell: &Tell) -> Result<Answer, Fail> {
    if !task.images.is_empty() || task.web {
        return Err(Fail::new(FailKind::Failed, if task.web { "這個 API 不能上網查，換成自己的訂閱再試" } else { "這個 API 不能看圖，換成自己的訂閱再試" }));
    }
    let purpose = match task.lane {
        Lane::Write => "write",
        Lane::Quick => "quick",
        Lane::Chat => "chat",
    };
    let sink = |e: crate::llm::StreamEvent| {
        if let crate::llm::StreamEvent::Text(t) = e {
            tell.send_modify(|p| p.text.push_str(&t));
        }
    };
    let cfg = shared_ai::config(app, model).map_err(shared_fail)?;
    let asked = shared_ai::once(&cfg, purpose, Some(&task.system), &task.prompt, task.schema.as_ref(), &sink);
    let said = tokio::time::timeout(task.lane.timeout(), asked).await.map_err(|_| Fail::new(FailKind::Failed, "Gemini 想太久了，再試一次"))?.map_err(shared_fail)?;
    let text = match &task.schema {
        Some(_) => crate::llm::extract_json(&said.text).ok_or_else(|| Fail::new(FailKind::Failed, "Gemini 沒有照格式回答，請再試一次"))?.to_string(),
        None => said.text,
    };
    Ok(Answer { text, model: cfg.model, usage: Usage { input: said.input, output: said.output }, searched: false, links: None })
}

fn shared_fail(t: shared_ai::Trouble) -> Fail {
    let kind = match t.code.as_str() {
        "spent" | "mine" => FailKind::Limit,
        "login" | "off" => FailKind::Login,
        _ => FailKind::Failed,
    };
    Fail { kind, message: t.say(), resets_at: t.resets_at, engine: Some(shared_ai::ID.into()) }
}

/// 剪輯台存的是 `gemini-helium-medium`，最後一段是推理強度。
fn gemini_id(saved: &str) -> (String, String) {
    let full = if saved.trim().is_empty() { agy::DEFAULT_MODEL } else { saved.trim() };
    full.rsplit_once('-').filter(|(_, e)| codex::EFFORTS.contains(e)).map_or((full.into(), String::new()), |(m, e)| (m.into(), e.into()))
}

/// 確認是用訂閱登入，不是 API 金鑰。回方案名稱。
fn claude_plan(auth_status: &str) -> Option<String> {
    let v: Value = serde_json::from_str(auth_status.trim()).ok()?;
    let s = |k: &str| v.get(k).and_then(|x| x.as_str()).unwrap_or_default().to_string();
    (v.get("loggedIn")?.as_bool()? && s("authMethod") == "claude.ai").then(|| s("subscriptionType")).filter(|p| !p.is_empty())
}

struct ThisMac {
    app: AppHandle,
    quotas: Mutex<Vec<Quota>>,
    /// 問登入狀態要開一次官方程式，問過先記著。
    checked: Mutex<BTreeMap<String, (Instant, Health)>>,
    /// Gemini 的模型清單要上網問，也先記著。
    gemini: Mutex<Option<(Instant, Vec<Model>)>>,
    /// 共用的 API 還剩多少，要上網問。第一個是問的時候的 `shared_ai::turn()`。
    shared: Mutex<Option<(u64, Instant, shared_ai::Status)>>,
}

impl ThisMac {
    fn choice(&self) -> (String, String, String) {
        let state = self.app.state::<AppState>();
        let s = state.settings.read();
        if s.agent_backend == "codex" {
            ("codex".into(), s.codex_model.clone(), s.codex_effort.clone())
        } else if s.agent_backend == "antigravity" {
            let (model, effort) = gemini_id(&s.gemini_model);
            ("antigravity".into(), model, effort)
        } else if s.agent_backend == shared_ai::ID {
            let model = if s.shared_ai_model.is_empty() { shared_ai::DEFAULT_MODEL.into() } else { s.shared_ai_model.clone() };
            (shared_ai::ID.into(), model, String::new())
        } else {
            (if s.agent_backend.is_empty() { "claude".into() } else { s.agent_backend.clone() }, s.claude_model.clone(), s.claude_effort.clone())
        }
    }

    async fn look(backend: &str) -> Health {
        let mut h = Health { problem: Some(Problem::Login), ..Default::default() };
        match backend {
            "claude" => {
                h.engine = "Claude";
                let Some(bin) = agent::resolve_claude_bin().await else { return h };
                let mut c = agent::make_cmd(&bin);
                only_subscription(&mut c);
                c.args(["auth", "status"]);
                if let Some(plan) = proc::probe(c).await.and_then(|(_, out)| claude_plan(&out)) {
                    h.account = plan;
                    let mut c = agent::make_cmd(&bin);
                    c.arg("--version");
                    let new = proc::probe(c).await.is_some_and(|(_, v)| new_enough(&v, CLAUDE_MIN));
                    h.problem = (!new).then_some(Problem::Old);
                }
            }
            "codex" => {
                h.engine = "ChatGPT";
                let Some(bin) = codex::resolve_codex_bin().await else { return h };
                let mut c = codex::make_cmd(&bin);
                only_subscription(&mut c);
                c.args(["login", "status"]).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
                // 這一句有的版本寫在 stderr
                if let Ok(Ok(o)) = tokio::time::timeout(Duration::from_secs(10), c.output()).await {
                    let said = [o.stdout, o.stderr].concat();
                    h.problem = (!String::from_utf8_lossy(&said).contains("ChatGPT")).then_some(Problem::Login);
                }
            }
            "antigravity" => {
                h.engine = "Gemini";
                let Some(bin) = agy::resolve_agy_bin().await else { return Health { problem: Some(Problem::Missing), ..h } };
                let ask = |args: &[&str]| {
                    let mut c = codex::make_cmd(&bin);
                    only_subscription(&mut c);
                    c.args(args);
                    proc::probe(c)
                };
                // `--status` 會印出帳號，只看結束碼
                let (version, login) = tokio::join!(ask(&["--version"]), ask(&["login", "--status"]));
                h.problem = if !version.is_some_and(|(_, v)| new_enough(&v, GEMINI_MIN)) { Some(Problem::Old) } else { (!login.is_some_and(|(ok, _)| ok)).then_some(Problem::Login) };
            }
            _ => h.problem = Some(Problem::Engine),
        }
        h
    }

    /// 還沒登入的不用上網問，也不記著：在剪輯台輸入完通行碼，這裡馬上就要知道。
    /// 這台電腦登入、登出、用過一次就重新問。別台用掉的最晚 5 分鐘知道；這段時間真的送出去，轉送口還是會擋。
    /// 記著不是為了快（問一次 0.1 秒），是轉送口的免費方案一天只有 10 萬次，報到卻幾秒就一次。
    async fn shared(&self) -> shared_ai::Status {
        let turn = shared_ai::turn();
        if let Some((_, _, s)) = self.shared.lock().as_ref().filter(|(t, at, s)| *t == turn && s.problem.as_deref() != Some("login") && at.elapsed() < Duration::from_secs(if s.problem.is_none() { 300 } else { 60 })) {
            return s.clone();
        }
        let s = shared_ai::status(&self.app).await;
        *self.shared.lock() = Some((turn, Instant::now(), s.clone()));
        s
    }

    async fn gemini_models(&self, quick: bool) -> Vec<Model> {
        if let Some((_, m)) = self.gemini.lock().as_ref().filter(|(at, _)| at.elapsed() < Duration::from_secs(900)) {
            return m.clone();
        }
        let live = if quick { Vec::new() } else { agy::models().await.models };
        let live: Vec<Model> = live.into_iter().map(|m| Model { id: m.id, name: m.name, efforts: m.efforts, default_effort: m.default_effort }).collect();
        if live.is_empty() {
            // 這次沒問到：先給預設的那個，下次再問
            let (id, effort) = gemini_id("");
            return vec![Model { id, name: "Gemini Helium".into(), efforts: vec![effort.clone()], default_effort: Some(effort) }];
        }
        *self.gemini.lock() = Some((Instant::now(), live.clone()));
        live
    }

    /// 這一家現在能不能用；`patient`＝不是設定裡選的那一家，沒裝就不用一直問。
    async fn check(&self, backend: &str, patient: bool) -> Health {
        if let Some((at, h)) = self.checked.lock().get(backend) {
            let keep = Duration::from_secs(if h.problem.is_none() { 900 } else if patient { 300 } else { 30 });
            if at.elapsed() < keep {
                return h.clone();
            }
        }
        let h = ThisMac::look(backend).await;
        self.checked.lock().insert(backend.to_string(), (Instant::now(), h.clone()));
        h
    }
}

impl Desk for ThisMac {
    fn busy(&self) -> bool {
        let state = self.app.state::<AppState>();
        // 還有人拿著旗標才算在跑：萬一哪個工作忘了收，不能從此都不做事
        let working = state.cancel_flags.lock().values().any(|f| Arc::strong_count(f) > 1);
        working || !state.record_jobs.lock().is_empty()
    }

    async fn health(&self) -> Health {
        match self.choice().0.as_str() {
            // 寫文案、切封面字還不能用 Gemini；對話可以，看 `menu`
            "antigravity" => Health { problem: Some(Problem::Engine), ..Default::default() },
            shared_ai::ID => {
                let problem = self.shared().await.problem.map(|p| if p == "login" { Problem::Login } else { Problem::Engine });
                Health { engine: shared_ai::NAME, problem, ..Default::default() }
            }
            b => self.check(b, false).await,
        }
    }

    async fn menu(&self, quick: bool) -> ChatMenu {
        let (backend, model, effort) = self.choice();
        let (shared, claude, chatgpt, gemini, live) = tokio::join!(self.shared(), self.check("claude", backend != "claude"), self.check("codex", backend != "codex"), self.check("antigravity", backend != "antigravity"), codex::models());
        // 沒裝、沒登入也列出來，網頁才能說明原因
        let gems = if gemini.problem.is_none() { self.gemini_models(quick).await } else { Vec::new() };
        let mut models: Vec<Model> = live.models.into_iter().map(|m| Model { id: m.id, name: m.name, efforts: m.efforts, default_effort: m.default_effort }).collect();
        if models.is_empty() {
            // 還沒列出清單：只能用它自己設定的那一個
            models.push(Model { id: String::new(), name: "ChatGPT".into(), efforts: codex::EFFORTS.map(String::from).to_vec(), default_effort: Some("medium".into()) });
        }
        let engine = |id, name, h: Health, limits, models| Engine { id, name, problem: h.problem, limits, models };
        let engines = vec![engine("claude", "Claude", claude, self.quotas.lock().clone(), claude_models()), engine("codex", "ChatGPT", chatgpt, Vec::new(), models), engine("antigravity", "Gemini", gemini, Vec::new(), gems)];
        let or = |a: String, b: Option<String>| if a.trim().is_empty() { b.unwrap_or_default() } else { a };
        let now = if backend == "codex" {
            Pick { engine: backend, model: or(model, live.model), effort: or(effort, live.effort) }
        } else if backend == "antigravity" || backend == shared_ai::ID {
            Pick { engine: backend, model, effort }
        } else {
            Pick { engine: "claude".into(), model: claude_id(&model), effort: or(effort, Some("medium".into())) }
        };
        ChatMenu { engines, now, shared: Shared::new(shared) }
    }

    fn quotas(&self) -> Vec<Quota> {
        if self.choice().0 == "claude" { self.quotas.lock().clone() } else { Vec::new() }
    }

    async fn answer(&self, task: Task, tell: Tell) -> Result<Answer, Fail> {
        let (backend, model, effort) = match &task.pick {
            // 寫文案的不用等 Gemini 的清單
            Some(p) => match self.menu(task.lane != Lane::Chat).await.refuse(task.lane, p) {
                None => (p.engine.clone(), p.model.clone(), p.effort.clone()),
                Some(f) => return Err(f),
            },
            None => self.choice(),
        };
        // 人在畫面上等的那種不用想太久
        let effort = if task.lane == Lane::Quick { "low".to_string() } else { effort };
        if task.pick.is_none() && backend == "antigravity" {
            return Err(Fail::new(FailKind::Login, "這件工作還不能用 Gemini 做"));
        }
        if backend == shared_ai::ID {
            return ask_shared(&self.app, &task, &model, &tell).await;
        }
        // 領到之後才換 AI 的話，新的那個也要先檢查過
        if self.check(&backend, false).await.problem.is_some() {
            return Err(Fail::new(FailKind::Login, "這個 AI 現在不能用"));
        }
        // 上面的檢查可能要十幾秒，真的要開 AI 之前再看一次
        if task.lane != Lane::Write && self.busy() {
            return Err(Fail::busy());
        }
        let dir = Scratch::new().map_err(|_| Fail::new(FailKind::Failed, "暫存資料夾開不了"))?;
        let r = match backend.as_str() {
            "claude" => ask_claude(&task, &dir.0, &model, &effort, &self.quotas, &tell).await,
            "codex" => ask_codex(&task, &dir.0, &model, &effort, &tell).await,
            "antigravity" => ask_gemini(&task, &dir.0, &model, &effort, &tell).await,
            _ => Err(Fail::new(FailKind::Login, "設定裡選的 AI 不是訂閱")),
        };
        if matches!(&r, Err(f) if f.kind == FailKind::Login) {
            self.checked.lock().remove(&backend);
        }
        r.map_err(|f| f.by(&backend))
    }
}

/// 一件工作自己的暫存資料夾。中斷時 future 會直接被丟掉，所以靠 Drop 收，題目不留在電腦上。
struct Scratch(std::path::PathBuf);

impl Scratch {
    fn new() -> std::io::Result<Scratch> {
        let dir = std::env::temp_dir().join(format!("aicut-studio-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir)?;
        Ok(Scratch(dir))
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

// ------------------------------------------------------------------ 開、關、看

/// 存在設定資料夾的部分。憑證不在這裡。
#[derive(Serialize, Deserialize, Default, Clone)]
struct Saved {
    #[serde(default)]
    url: String,
    /// 鑰匙圈裡的名字：試用版和平常用的各有一份，不會互相蓋掉。
    #[serde(default)]
    id: String,
    /// 使用者按過「中斷」：不要自己連回去。
    #[serde(default)]
    off: bool,
}

impl Saved {
    fn base(&self) -> Option<Url> {
        Url::parse(&self.url).ok().and_then(|u| origin(&u))
    }

    /// 可不可以不問就連這台電腦的工作台。
    fn here(&self) -> Here {
        if !self.off && (self.url.is_empty() || self.base().is_some_and(|b| on_this_mac(&b))) { Here::Auto } else { Here::Ask }
    }
}

/// 這台電腦的工作台：資料夾、網址、連接碼。連接碼不是連到這台電腦的不算。
fn studio_here() -> Option<(std::path::PathBuf, Url, String)> {
    let dir = studio_local::dir()?;
    let (base, code) = parse_link(&studio_local::link(&dir)?)?;
    on_this_mac(&base).then_some((dir, base, code))
}

fn account(id: &str) -> String {
    format!("studio-link-{id}")
}

/// 鑰匙圈可能要等使用者按允許，不能卡住別的事。
async fn keychain<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> AppResult<T> {
    tokio::task::spawn_blocking(f).await.map_err(|e| AppError::Storage(e.to_string()))
}

/// 正在跑的那一條連接。
#[derive(Default)]
struct Running {
    /// 每中斷或改連一次就加一。等鑰匙圈、等工作台回話的人，等完要對得上才能動手，
    /// 不然使用者已經按了中斷，它還會自己連回去。
    turn: u64,
    task: Option<tauri::async_runtime::JoinHandle<()>>,
    api: Option<Arc<Api>>,
    /// 每一條連接各用一份：被中斷的那一條就算慢半拍才寫，也只寫到沒人看的舊的。
    view: Arc<Mutex<View>>,
}

impl Running {
    fn halt(&mut self, view: View) -> u64 {
        if let Some(t) = self.task.take() {
            t.abort();
        }
        self.api = None;
        self.turn += 1;
        self.view = Arc::new(Mutex::new(view));
        self.turn
    }
}

#[derive(Default)]
pub struct Link {
    now: Mutex<Running>,
    /// 設定檔和鑰匙圈要一起改，一次只能有一個人在改。
    saving: tokio::sync::Mutex<()>,
    /// 連按兩下「上架」：第二下等第一下連好，用同一條。
    joining: tokio::sync::Mutex<()>,
}

impl Link {
    fn turn(&self) -> u64 {
        self.now.lock().turn
    }

    fn api(&self) -> Option<Arc<Api>> {
        self.now.lock().api.clone()
    }

    fn view(&self) -> View {
        self.now.lock().view.lock().clone()
    }

    /// 停掉現在的，畫面換成 `view`。
    fn stop(&self, view: View) {
        self.now.lock().halt(view);
    }

    /// 編號還對得上才停，回傳新的編號；對不上代表等的時候使用者已經中斷或改連了。
    fn stop_if(&self, turn: u64, view: View) -> Option<u64> {
        let mut n = self.now.lock();
        (n.turn == turn).then(|| n.halt(view))
    }

    fn show_if(&self, turn: u64, view: View) -> bool {
        let n = self.now.lock();
        if n.turn == turn {
            *n.view.lock() = view;
        }
        n.turn == turn
    }

    /// 編號還對得上才開始跑。
    fn begin(&self, turn: u64, api: Arc<Api>, run: impl FnOnce(Arc<Api>, Arc<Mutex<View>>) -> tauri::async_runtime::JoinHandle<()>) -> bool {
        let mut n = self.now.lock();
        if n.turn != turn {
            return false;
        }
        *n.view.lock() = View::connecting(&api.base);
        n.api = Some(api.clone());
        n.task = Some(run(api, n.view.clone()));
        true
    }
}

impl View {
    fn connecting(base: &Url) -> View {
        View { host: Some(host_of(base)), phase: Phase::Connecting, ..Default::default() }
    }
}

/// 領工作的迴圈。只有工作台說「不認得你了」才會自己結束，那時把沒用的憑證也清掉。
fn run_link(app: &AppHandle, turn: u64) -> impl FnOnce(Arc<Api>, Arc<Mutex<View>>) -> tauri::async_runtime::JoinHandle<()> {
    let app = app.clone();
    move |api, view| {
        let desk = Arc::new(ThisMac { app: app.clone(), quotas: Mutex::default(), checked: Mutex::default(), gemini: Mutex::default(), shared: Mutex::default() });
        tauri::async_runtime::spawn(async move {
            serve(api, desk, view, BREATHER).await;
            // 另外開一個去清：這一個隨時會被中斷，清到一半不行
            tauri::async_runtime::spawn(async move {
                let link = app.state::<Link>();
                let _one = link.saving.lock().await;
                if link.turn() == turn {
                    let saved: Saved = store::read_json(&app, CONFIG_FILE).await.unwrap_or_default();
                    let _ = forget(&app, &saved).await;
                }
            });
        })
    }
}

fn token_file(app: &AppHandle) -> AppResult<std::path::PathBuf> {
    Ok(store::app_config_dir(app)?.join(TOKEN_FILE))
}

async fn token_of(app: &AppHandle, saved: &Saved) -> Option<String> {
    if on_this_mac(&saved.base()?) {
        let path = token_file(app).ok()?;
        return std::fs::read_to_string(path).ok().filter(|t| t.starts_with("ec_") && t.len() <= 200);
    }
    let id = saved.id.clone();
    keychain(move || store::kc_get(&account(&id))).await.ok().flatten()
}

/// 把憑證丟掉，回傳原本的。
async fn forget(app: &AppHandle, saved: &Saved) -> AppResult<Option<String>> {
    if saved.base().is_some_and(|b| on_this_mac(&b)) {
        let old = token_of(app, saved).await;
        return match std::fs::remove_file(token_file(app)?) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(AppError::Storage(e.to_string())),
            _ => Ok(old),
        };
    }
    let id = saved.id.clone();
    if id.is_empty() {
        return Ok(None);
    }
    keychain(move || {
        let old = store::kc_get(&account(&id));
        let _ = store::kc_set(&account(&id), "");
        old
    })
    .await
}

/// 跟工作台說這台不用了。說不到也沒關係。
async fn say_goodbye(base: Url, token: String) {
    if let Ok(api) = Api::new(base, token) {
        let _ = tokio::time::timeout(Duration::from_secs(5), api.post("unpair", &json!({}))).await;
    }
}

/// 剪輯台打開時呼叫：以前連接過就接回去。沒連接過什麼都不做，也不連網路。
pub fn start(app: &AppHandle) {
    let app = app.clone();
    let turn = app.state::<Link>().turn();
    tauri::async_runtime::spawn(async move {
        let saved: Saved = store::read_json(&app, CONFIG_FILE).await.unwrap_or_default();
        let Some(base) = saved.base() else { return };
        let link = app.state::<Link>();
        // 鑰匙圈可能要等一下；畫面先知道有連接，按「上架」才不會開錯地方
        if !link.show_if(turn, View::connecting(&base)) {
            return;
        }
        let token = token_of(&app, &saved).await;
        match token.and_then(|t| Api::new(base.clone(), t).ok()) {
            Some(api) => {
                let api = Arc::new(api);
                let on = link.begin(turn, api.clone(), run_link(&app, turn));
                // 連著的就是這台電腦的：順便叫起來，網頁開著就能用。叫不起來也沒關係，按「上架」時會再試
                if let Some((dir, ..)) = studio_here().filter(|(_, b, _)| on && *b == base) {
                    match studio_local::wake(&dir).await {
                        Ok(()) => api.awake.notify_one(),
                        Err(why) => eprintln!("[studio-link] {why}"),
                    }
                }
                on
            }
            None => link.show_if(turn, View { phase: Phase::Revoked, ..View::connecting(&base) }),
        };
    });
}

async fn look(app: &AppHandle, link: &Link) -> View {
    let mut view = link.view();
    if studio_here().is_some() {
        view.here = Some(store::read_json::<Saved>(app, CONFIG_FILE).await.unwrap_or_default().here());
    }
    view
}

#[tauri::command]
pub async fn studio_link_status(app: AppHandle, link: State<'_, Link>) -> AppResult<View> {
    Ok(look(&app, &link).await)
}

/// 貼上工作台給的連接碼。同一個人只留一台電腦：新的連上，舊的那台就失效。
#[tauri::command]
pub async fn studio_link_connect(app: AppHandle, link: State<'_, Link>, code: String) -> AppResult<View> {
    let (base, code) = parse_link(&code).ok_or_else(|| AppError::Invalid("這不是工作台的連接碼".into()))?;
    connect(&app, &link, link.turn(), base, code).await?;
    Ok(look(&app, &link).await)
}

/// 設定裡的「連接這台電腦的工作台」。
#[tauri::command]
pub async fn studio_link_local(app: AppHandle, link: State<'_, Link>) -> AppResult<View> {
    join_here(&app, &link, true, None).await?;
    Ok(look(&app, &link).await)
}

/// 連這台電腦自己的工作台：沒開就先叫起來。`asked`＝使用者在設定裡自己按的；
/// 不是的話（按「上架」順便連），他中斷過就不連。`dead`＝剛剛被工作台拒絕的那一條，不能再用。
async fn join_here(app: &AppHandle, link: &Link, asked: bool, dead: Option<&Arc<Api>>) -> AppResult<Arc<Api>> {
    let none = || AppError::Invalid("還沒連接工作台".into());
    let _one = link.joining.lock().await;
    // 編號先記好：叫起來要等一下，這中間使用者按了中斷，就不能再連
    let turn = link.turn();
    let (dir, base, code) = studio_here().ok_or_else(none)?;
    if let Some(api) = link.api().filter(|a| a.base == base && link.view().phase != Phase::Revoked && !dead.is_some_and(|d| Arc::ptr_eq(d, a))) {
        return Ok(api);
    }
    let saved: Saved = store::read_json(app, CONFIG_FILE).await.unwrap_or_default();
    if !asked && saved.here() == Here::Ask {
        return Err(none());
    }
    studio_local::wake(&dir).await.map_err(AppError::Agent)?;
    connect(app, link, turn, base, code).await?;
    link.api().ok_or_else(none)
}

async fn connect(app: &AppHandle, link: &Link, turn: u64, base: Url, code: String) -> AppResult<()> {
    let api = Api::new(base.clone(), String::new())?;
    let name = proc::probe(proc::cmd("hostname")).await.map(|(_, n)| n).unwrap_or_default();
    let name: String = name.trim().trim_end_matches(".local").chars().filter(|c| !c.is_control()).take(60).collect();
    let said = api.post("pair", &json!({ "code": code, "name": name })).await.map_err(|e| match e {
        NetError::Offline => unreachable(&base),
        _ => AppError::Agent("連接碼不對或過期了，到網頁重新產生".into()),
    })?;
    let token = said.get("token").and_then(|t| t.as_str()).filter(|t| t.starts_with("ec_") && t.len() <= 200).map(String::from);
    let token = token.ok_or_else(|| AppError::Agent("工作台回的內容不對".into()))?;

    // 等工作台回話的時候按了中斷：剛拿到的憑證不要了
    let gone = || AppError::Invalid("連接到一半被中斷了，要用的話再連一次".into());
    let Some(turn) = link.stop_if(turn, View::connecting(&base)) else {
        say_goodbye(base, token).await;
        return Err(gone());
    };
    let _one = link.saving.lock().await;
    if link.turn() != turn {
        say_goodbye(base, token).await;
        return Err(gone());
    }
    if let Err(e) = remember(app, &base, &token).await {
        link.stop_if(turn, View::default());
        say_goodbye(base, token).await;
        return Err(e);
    }
    let api = Arc::new(Api::new(base.clone(), token.clone())?);
    if !link.begin(turn, api, run_link(app, turn)) {
        // 剛存好就被中斷：排在後面的中斷會把存的東西清掉
        return Err(gone());
    }
    Ok(())
}

async fn remember(app: &AppHandle, base: &Url, token: &str) -> AppResult<()> {
    let old: Saved = store::read_json(app, CONFIG_FILE).await.unwrap_or_default();
    let id = if old.id.is_empty() { uuid::Uuid::new_v4().to_string() } else { old.id.clone() };
    let now = Saved { url: base.to_string(), id, off: false };
    if on_this_mac(base) {
        let path = token_file(app)?;
        store::ensure_dir_at(path.parent().unwrap_or(Path::new("/"))).await?;
        store::write_private(&path, token)?;
    } else {
        let (acct, secret) = (account(&now.id), token.to_string());
        keychain(move || store::kc_set(&acct, &secret)).await??;
    }
    let saved = store::write_json(app, CONFIG_FILE, &now).await;
    if saved.is_err() {
        let _ = forget(app, &now).await;
    } else if old.base().is_some_and(|b| on_this_mac(&b) != on_this_mac(base)) {
        // 換了放憑證的地方：舊的那一份不會被蓋掉，要自己丟
        let _ = forget(app, &old).await;
    }
    saved
}

/// 只有使用者按「上架」才會呼叫。內容由畫面組好，這裡只送到連接著的那個網址。
#[tauri::command]
pub async fn studio_link_handoff(app: AppHandle, link: State<'_, Link>, episode: Value) -> AppResult<String> {
    let (api, sent) = match link.api() {
        Some(api) => {
            let here = studio_here().filter(|(_, b, _)| *b == api.base);
            if let Some((dir, ..)) = &here {
                // 重開機之後第一次按：先把它叫起來
                studio_local::wake(dir).await.map_err(AppError::Agent)?;
                api.awake.notify_one();
            }
            match hand_over(&api, &episode).await {
                // 工作台那邊解除過：使用者現在按了「上架」，重新連一次
                Err(NetError::Revoked) if here.is_some() => {
                    let api = join_here(&app, &link, false, Some(&api)).await?;
                    let sent = hand_over(&api, &episode).await;
                    (api, sent)
                }
                sent => (api, sent),
            }
        }
        None => {
            let api = join_here(&app, &link, false, None).await?;
            let sent = hand_over(&api, &episode).await;
            (api, sent)
        }
    };
    sent.map_err(|e| match e {
        NetError::Offline => unreachable(&api.base),
        NetError::Revoked => AppError::Agent("工作台那邊解除了連接，到設定重新連接".into()),
        NetError::Refused(said) => AppError::Agent(said),
    })
}

/// 切回剪輯台時順便問。沒連著就不問，也不會為了問把工作台叫起來。
#[tauri::command]
pub async fn studio_link_back(link: State<'_, Link>, id: String) -> AppResult<Option<Value>> {
    let Some(api) = link.api() else { return Ok(None) };
    Ok(changed_there(&api, &id).await)
}

/// 中斷：做到一半的也停，憑證丟掉，順便跟工作台說一聲（說不到也算中斷了）。
#[tauri::command]
pub async fn studio_link_disconnect(app: AppHandle, link: State<'_, Link>) -> AppResult<View> {
    link.stop(View::default());
    let _one = link.saving.lock().await;
    let saved: Saved = store::read_json(&app, CONFIG_FILE).await.unwrap_or_default();
    // 憑證先清：設定檔就算寫不進去，也不會留著能用的憑證
    let token = forget(&app, &saved).await;
    store::write_json(&app, CONFIG_FILE, &Saved { off: true, ..Default::default() }).await?;
    if let (Some(token), Some(base)) = (token?, saved.base()) {
        say_goodbye(base, token).await;
    }
    Ok(look(&app, &link).await)
}

#[cfg(test)]
#[path = "studio_link_tests.rs"]
mod tests;
