// 最後更新：2027-01-02 21:32（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：登入、登出、用過一次，記著舊狀態的地方馬上知道
//! 共用的 Gemini 付費 API。金鑰只在轉送口（`scripts/shared-ai`），這台電腦上沒有；這裡只跟轉送口講話。
//!
//! 轉送口的網址跟收件口一樣：寫在 `team/source.json` 的 `ai`，或編譯時寫好的 `AICUT_SHARED_AI`；都沒有就沒有這個選項。
//!
//! 通行碼不存檔、不送出去：在這裡算成驗證值，換回一張權杖，之後只用權杖。
//! 它不進錯誤訊息，也不 `Debug`，別的地方印不到。
//!
//! 權杖放在自己的資料夾（只有本人能進、不進備份），跟設定檔分開。這台電腦的上架工作台讀寫同一份，
//! 所以輸入一次兩邊都能用：
//!
//! - `relay.json`：`{"v":1,"url":"https://…"}`，只有剪輯台寫。
//! - `login.json`：`{"v":1,"url":…,"device":32 個十六進位字,"token":"sg_…"|null}`，兩邊都會寫。
//! - `lock`：改 `login.json` 的整段時間（含跟轉送口講話）都要拿著它的 flock，才不會互相蓋掉。
//!
//! 權杖只送給 `login.json` 裡記的那個網址。

use std::fs::File;
use std::path::{Path, PathBuf};
use std::time::Duration;

use reqwest::{Response, StatusCode, Url};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use tauri::AppHandle;

use crate::error::{AppError, AppResult};
use crate::llm::{self, LlmConfig, LlmResult, Message, Sink, StopReason, StreamEvent, ToolCall, TurnOutput, TurnRequest};
use crate::store;

pub const ID: &str = "shared-gemini";
pub const DEFAULT_MODEL: &str = "gemini-helium";
// 畫面上（`src/llm/shared.ts`）是同一份，測試會核對
pub const NAME: &str = "柏文的 Gemini 付費 API";
pub const HINT: &str = "這是柏文自己的 Gemini 付費 API，每個月會有一定額度。能不用就不用，能用自己的訂閱就盡量用自己的訂閱。";
pub const PRIVACY: &str = "逐字稿和你打的字會經過柏文的轉送口送到 Google。轉送口只記用量，不記內容。";
const BUILT_IN: Option<&str> = option_env!("AICUT_SHARED_AI");
/// 大家都認識的字打不長；超過的一定不是。
const MAX_PASS: usize = 200;
/// 一個壞掉的轉送口不能叫這台電腦算很久。
const MAX_ROUNDS: u32 = 1_000_000;
const MAX_ANSWER: usize = 4 * 1024 * 1024;

// ------------------------------------------------------------------ 不能用的原因

/// 轉送口說的原因，或連不上。
#[derive(Clone, Debug, PartialEq, Default)]
pub struct Trouble {
    pub code: String,
    /// `locked`：還要等幾分鐘。
    pub minutes: u64,
    /// `spent`、`mine`：什麼時候重算。
    pub resets_at: Option<f64>,
}

impl Trouble {
    fn new(code: &str) -> Trouble {
        Trouble { code: code.into(), ..Default::default() }
    }

    /// 給人看的：為什麼、接下來怎麼做。`{n}` 是要等幾分鐘。畫面上會拿這一句去翻譯。
    pub fn note(&self) -> &'static str {
        match self.code.as_str() {
            "login" => "要先輸入通行碼才能用。也可以改用自己的訂閱。",
            "wrong" => "通行碼不對，再試一次。也可以改用自己的訂閱。",
            "locked" => "試錯太多次，{n} 分鐘後才能再試。先改用自己的訂閱。",
            "off" => "這台電腦被停用了。請改用自己的訂閱，或問管理的人。",
            "spent" => "大家這個月的額度用完了，下個月 1 日重算。請改用自己的訂閱。",
            "mine" => "你這個月的額度用完了，下個月 1 日重算。請改用自己的訂閱。",
            "short" => "剩下的額度不夠做這一件。請改用自己的訂閱。",
            "busy" => "現在用的人太多，等一分鐘再試，或改用自己的訂閱。",
            "big" => "內容太長，這裡做不了。請改用自己的訂閱。",
            "bad" => "這件工作這裡做不了。請改用自己的訂閱。",
            "closed" => "這個 API 暫時停用了。請改用自己的訂閱。",
            "offline" => "連不上轉送口。檢查網路再試一次，或改用自己的訂閱。",
            "cut" => "Gemini 寫到一半就停了，沒有寫完。再試一次，或改用自己的訂閱。",
            _ => "Gemini 沒有回答。等一下再試，或改用自己的訂閱。",
        }
    }

    pub fn say(&self) -> String {
        self.note().replace("{n}", &self.minutes.to_string())
    }
}

async fn trouble(res: Response) -> Trouble {
    #[derive(Deserialize, Default)]
    struct Said {
        #[serde(default)]
        code: String,
        #[serde(default)]
        minutes: u64,
        resets_at: Option<f64>,
    }
    #[derive(Deserialize)]
    struct Body {
        error: Said,
    }
    let known = res.status() != StatusCode::NOT_FOUND;
    match res.json::<Body>().await {
        Ok(Body { error: e }) if known && !e.code.is_empty() => Trouble { code: e.code, minutes: e.minutes, resets_at: e.resets_at },
        _ => Trouble::new("failed"),
    }
}

// ------------------------------------------------------------------ 狀態變了

static TURN: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// 登入、登出、問過一次就往上加。記著狀態的地方（`studio_link.rs`）看到數字不一樣就重新問。
pub fn turn() -> u64 {
    TURN.load(std::sync::atomic::Ordering::SeqCst)
}

/// 做完（成功、失敗、中途取消都算）才加。
struct Moved;
impl Drop for Moved {
    fn drop(&mut self) {
        TURN.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    }
}

// ------------------------------------------------------------------ 放權杖的資料夾

#[derive(Serialize, Deserialize, Default, Clone, PartialEq)]
struct Login {
    v: u32,
    url: String,
    /// 這台電腦的代號，亂數，不含任何電腦資訊。登出也留著：同一台再登入還是同一個人。
    device: String,
    token: Option<String>,
}

struct Home(PathBuf);

impl Home {
    fn here() -> AppResult<Home> {
        store::shared_ai_dir().map(Home).ok_or_else(|| AppError::Storage("找不到家目錄".into()))
    }

    /// 只有本人能進的資料夾。做不到就不存。
    fn ready(&self) -> AppResult<()> {
        let fail = |e: std::io::Error| AppError::Storage(format!("放登入資料的資料夾開不了：{e}"));
        let new = !self.0.is_dir();
        std::fs::create_dir_all(&self.0).map_err(fail)?;
        only_me(&self.0).map_err(fail)?;
        if new {
            keep_out_of_backups(&self.0);
        }
        Ok(())
    }

    fn login(&self) -> Login {
        let l: Login = std::fs::read(self.0.join("login.json")).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        let id = l.device.len() == 32 && l.device.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'));
        if id { l } else { Login { v: 1, device: uuid::Uuid::new_v4().simple().to_string(), ..Default::default() } }
    }

    /// 這個網址的權杖。別的網址換來的不算。
    fn token(&self, base: &Url) -> Option<String> {
        let l = self.login();
        l.token.filter(|_| l.url == base.as_str())
    }

    fn save(&self, l: &Login) -> AppResult<()> {
        store::write_private(&self.0.join("login.json"), &serde_json::to_string(l).unwrap_or_default())
    }

    /// 要改 `login.json` 之前先拿到；放掉就是放開。
    async fn lock(&self) -> AppResult<File> {
        self.ready()?;
        let path = self.0.join("lock");
        let f = tokio::task::spawn_blocking(move || {
            let f = File::options().create(true).truncate(false).write(true).open(path)?;
            f.lock()?;
            std::io::Result::Ok(f)
        });
        f.await.map_err(|e| AppError::Storage(e.to_string()))?.map_err(|e| AppError::Storage(format!("登入資料鎖不住：{e}")))
    }
}

#[cfg(unix)]
fn only_me(dir: &Path) -> std::io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))
}

/// Windows 沒有 0700：拿掉從上層繼承的權限，只留自己。裡面新的檔案會跟著這一份。
#[cfg(windows)]
fn only_me(dir: &Path) -> std::io::Result<()> {
    let var = |k: &str| std::env::var(k).map_err(std::io::Error::other);
    let who = format!("{}\\{}:(OI)(CI)F", var("USERDOMAIN")?, var("USERNAME")?);
    let mut c = std::process::Command::new("icacls");
    std::os::windows::process::CommandExt::creation_flags(&mut c, 0x0800_0000);
    let ok = c.arg(dir).args(["/inheritance:r", "/grant:r", &who, "/q"]).output()?.status.success();
    if ok { Ok(()) } else { Err(std::io::Error::other("權限設不起來")) }
}

/// 不進 Time Machine。沒成功也能用。有的電腦要跑十幾秒，所以在背景做，不讓人等。
fn keep_out_of_backups(dir: &Path) {
    if cfg!(target_os = "macos") {
        let dir = dir.to_owned();
        std::thread::spawn(move || std::process::Command::new("/usr/bin/tmutil").arg("addexclusion").arg(dir).output());
    }
}

// ------------------------------------------------------------------ 跟轉送口講話

/// 只收 https，沒有帳號密碼和參數。開發版可以連自己電腦上的假轉送口。
fn relay_url(s: &str) -> Option<Url> {
    let mut u = Url::parse(s.trim()).ok()?;
    let local = cfg!(debug_assertions) && u.scheme() == "http" && u.host_str() == Some("127.0.0.1");
    let ok = (u.scheme() == "https" || local) && u.username().is_empty() && u.password().is_none() && u.query().is_none() && u.fragment().is_none();
    if !u.path().ends_with('/') {
        u.set_path(&format!("{}/", u.path()));
    }
    ok.then_some(u)
}

fn relay(app: &AppHandle) -> Option<Url> {
    #[derive(Deserialize, Default)]
    struct Source {
        #[serde(default)]
        ai: String,
    }
    let own = crate::team::dir(app).ok().and_then(|d| std::fs::read(d.join("source.json")).ok()).and_then(|b| serde_json::from_slice::<Source>(&b).ok()).unwrap_or_default().ai;
    relay_url(if own.trim().is_empty() { BUILT_IN.unwrap_or("") } else { &own })
}

/// 不跟轉址：權杖只能到那一個網址。
fn http() -> &'static reqwest::Client {
    static HTTP: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
    HTTP.get_or_init(|| {
        reqwest::Client::builder()
            .user_agent(concat!("ai-podcast-cut/", env!("CARGO_PKG_VERSION")))
            .connect_timeout(Duration::from_secs(10))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .expect("http client")
    })
}

const SHORT: Duration = Duration::from_secs(20);

async fn ask<T: serde::de::DeserializeOwned>(r: reqwest::RequestBuilder) -> Result<T, Trouble> {
    let res = r.timeout(SHORT).send().await.map_err(|_| Trouble::new("offline"))?;
    if !res.status().is_success() {
        return Err(trouble(res).await);
    }
    res.json().await.map_err(|_| Trouble::new("failed"))
}

/// 轉送口的路徑都接在網址後面。
fn at(base: &Url, what: &str) -> Url {
    base.join(what).unwrap_or_else(|_| base.clone())
}

/// 算之前先去掉所有空白，大家打的才會一樣。（NFC 由頁面做。）
fn proof(word: &str, salt: &[u8], rounds: std::num::NonZeroU32) -> Option<[u8; 32]> {
    let word: String = word.chars().filter(|c| !c.is_whitespace()).collect();
    let mut out = [0; 32];
    ring::pbkdf2::derive(ring::pbkdf2::PBKDF2_HMAC_SHA256, rounds, salt, word.as_bytes(), &mut out);
    (!word.is_empty() && word.len() <= MAX_PASS).then_some(out)
}

fn unhex(s: &str) -> Option<Vec<u8>> {
    (s.is_ascii() && s.len() % 2 == 0).then(|| (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).ok()).collect())?
}

/// 用通行碼換一張權杖，存起來。
async fn sign_in(home: &Home, base: &Url, word: &str, name: &str) -> AppResult<Result<(), Trouble>> {
    use base64::Engine;
    #[derive(Deserialize)]
    struct How {
        salt: String,
        rounds: u32,
    }
    #[derive(Deserialize)]
    struct Got {
        token: String,
    }
    let _moved = Moved;
    let _lock = home.lock().await?;
    let how: How = match ask(http().get(at(base, "login"))).await {
        Ok(h) => h,
        Err(t) => return Ok(Err(t)),
    };
    let (Some(salt), Some(rounds)) = (unhex(&how.salt), std::num::NonZeroU32::new(how.rounds).filter(|r| r.get() <= MAX_ROUNDS)) else { return Ok(Err(Trouble::new("failed"))) };
    let Some(proof) = proof(word, &salt, rounds) else { return Ok(Err(Trouble::new("wrong"))) };
    let mut mine = home.login();
    let body = json!({ "proof": base64::engine::general_purpose::STANDARD.encode(proof), "device": mine.device, "name": name });
    let got: Got = match ask(http().post(at(base, "login")).json(&body)).await {
        Ok(g) => g,
        Err(t) => return Ok(Err(t)),
    };
    mine = Login { v: 1, url: base.to_string(), token: Some(got.token), ..mine };
    home.save(&mine)?;
    Ok(Ok(()))
}

async fn sign_out(home: &Home) -> AppResult<()> {
    let _moved = Moved;
    let _lock = home.lock().await?;
    let mine = home.login();
    // 轉送口那邊也要失效。連不上也照樣登出，那張權杖放著也會過期
    if let (Some(t), Some(base)) = (&mine.token, relay_url(&mine.url)) {
        let _ = ask::<Value>(http().post(at(&base, "logout")).bearer_auth(t)).await;
    }
    home.save(&Login { token: None, ..mine })
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Model {
    pub id: String,
    pub name: String,
}

/// 現在能不能用、還剩多少。
#[derive(Serialize, Clone, Debug, Default, PartialEq)]
pub struct Status {
    /// 這個版本有沒有接轉送口；沒有就不顯示這個選項。
    pub on: bool,
    pub problem: Option<String>,
    pub note: Option<&'static str>,
    pub minutes: u64,
    pub resets_at: Option<f64>,
    pub room: Option<Room>,
}

/// 這個月的額度（台幣）。
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Room {
    pub limit_twd: u32,
    pub person_twd: u32,
    /// 自己現在還能用多少（大家剩的和自己剩的，取少的那個）。
    pub left_twd: u32,
    pub near: bool,
    pub spent: bool,
    pub resets_at: f64,
    pub models: Vec<Model>,
}

impl Status {
    fn stuck(t: Trouble) -> Status {
        Status { on: true, note: Some(t.note()), minutes: t.minutes, resets_at: t.resets_at, problem: Some(t.code), room: None }
    }
}

async fn look(home: &Home, base: &Url) -> Status {
    let Some(token) = home.token(base) else { return Status::stuck(Trouble::new("login")) };
    match ask::<Room>(http().get(at(base, "status")).bearer_auth(token)).await {
        Ok(r) if r.spent => Status { room: Some(r.clone()), resets_at: Some(r.resets_at), ..Status::stuck(Trouble::new("spent")) },
        Ok(r) => Status { on: true, room: Some(r), ..Default::default() },
        Err(t) => Status::stuck(t),
    }
}

pub async fn status(app: &AppHandle) -> Status {
    match (relay(app), Home::here()) {
        (Some(base), Ok(home)) => look(&home, &base).await,
        _ => Status::default(),
    }
}

/// 開起來的時候把網址寫給這台電腦的上架工作台：它自己開的時候才知道要找誰。
pub fn tell_studio(app: &AppHandle) {
    let (Some(base), Ok(home)) = (relay(app), Home::here()) else { return };
    let text = json!({ "v": 1, "url": base.as_str() }).to_string();
    let path = home.0.join("relay.json");
    if home.ready().is_ok() && std::fs::read_to_string(&path).ok().as_deref() != Some(&text) {
        let _ = store::write_private(&path, &text);
    }
}

// ------------------------------------------------------------------ 送題目

/// 要打哪裡、用哪個模型。還沒登入、不能用都在這裡擋下來。
pub fn config(app: &AppHandle, model: &str) -> Result<LlmConfig, Trouble> {
    let base = relay(app).ok_or_else(|| Trouble::new("closed"))?;
    let token = Home::here().ok().and_then(|h| h.token(&base)).ok_or_else(|| Trouble::new("login"))?;
    Ok(LlmConfig { kind: llm::LlmKind::Shared, base: base.to_string(), api_key: Some(token), model: if model.trim().is_empty() { DEFAULT_MODEL } else { model }.into() })
}

/// 對話紀錄 → Gemini 的格式。模型自己帶的記號只有這一輪（最後一句問話之後）要還給它；
/// 更早的不帶，換了模型也不會因為認不得別人的記號而拒收。
fn contents(msgs: &[Message]) -> Vec<Value> {
    let now = msgs.iter().rposition(|m| matches!(m, Message::User(_))).unwrap_or(0);
    let turn = |(i, m): (usize, &Message)| {
        let (role, parts) = match m {
            Message::User(t) => ("user", vec![json!({ "text": t })]),
            Message::Assistant { text, tool_calls } => {
                let mut parts: Vec<Value> = Vec::new();
                if !text.is_empty() {
                    parts.push(json!({ "text": text }));
                }
                for c in tool_calls {
                    let mut p = json!({ "functionCall": { "id": c.id, "name": c.name, "args": if c.args.is_object() { c.args.clone() } else { json!({}) } } });
                    if let Some(s) = c.sign.as_ref().filter(|_| i > now) {
                        p["thoughtSignature"] = json!(s);
                    }
                    parts.push(p);
                }
                ("model", parts)
            }
            Message::ToolResults(rs) => ("user", rs.iter().map(|r| json!({ "functionResponse": { "id": r.id, "name": r.name, "response": { "result": r.content } } })).collect()),
        };
        (!parts.is_empty()).then(|| json!({ "role": role, "parts": parts }))
    };
    msgs.iter().enumerate().filter_map(turn).collect()
}

#[derive(Default)]
struct Heard {
    text: String,
    calls: Vec<ToolCall>,
    finish: Option<String>,
    usage: (u64, u64),
}

impl Heard {
    /// 一小段回答。回這一段新多出來的字和工具。
    fn take(&mut self, v: &Value) -> Vec<StreamEvent> {
        let mut out = Vec::new();
        for p in v.pointer("/candidates/0/content/parts").and_then(|p| p.as_array()).into_iter().flatten() {
            if let Some(c) = p.get("functionCall") {
                let s = |k: &str| c.get(k).and_then(|x| x.as_str()).map(String::from);
                let name = s("name").unwrap_or_default();
                out.push(StreamEvent::ToolStart(name.clone()));
                let id = s("id").filter(|i| !i.is_empty()).unwrap_or_else(|| format!("call_{}", uuid::Uuid::new_v4().simple()));
                let sign = p.get("thoughtSignature").and_then(|x| x.as_str()).map(String::from);
                self.calls.push(ToolCall { id, name, args: c.get("args").cloned().unwrap_or_else(|| json!({})), sign });
            } else if let Some(t) = p.get("text").and_then(|t| t.as_str()).filter(|t| !t.is_empty() && p.get("thought") != Some(&json!(true))) {
                self.text.push_str(t);
                out.push(StreamEvent::Text(t.into()));
            }
        }
        if let Some(f) = v.pointer("/candidates/0/finishReason").and_then(|f| f.as_str()) {
            self.finish = Some(f.into());
        }
        if let Some(u) = v.get("usageMetadata") {
            let n = |k: &str| u.get(k).and_then(|x| x.as_u64()).unwrap_or(0);
            self.usage = (n("promptTokenCount"), n("totalTokenCount").saturating_sub(n("promptTokenCount")));
        }
        out
    }
}

/// 送一題，邊收邊交出去。`purpose`：write（長的）、chat（能用工具）、quick（人在畫面上等的）。
async fn send(cfg: &LlmConfig, purpose: &str, mut body: Map<String, Value>, sink: Sink<'_>) -> Result<Heard, Trouble> {
    let _moved = Moved;
    body.insert("purpose".into(), json!(purpose));
    body.insert("model".into(), json!(cfg.model));
    let url = Url::parse(&cfg.base).map(|b| at(&b, "chat")).map_err(|_| Trouble::new("closed"))?;
    let mut res = http().post(url).bearer_auth(cfg.api_key.as_deref().unwrap_or_default()).json(&body).send().await.map_err(|_| Trouble::new("offline"))?;
    if !res.status().is_success() {
        return Err(trouble(res).await);
    }
    let (mut sse, mut heard, mut size) = (llm::sse::SseBuf::new(), Heard::default(), 0);
    while let Some(b) = res.chunk().await.map_err(|_| Trouble::new("cut"))? {
        size += b.len();
        if size > MAX_ANSWER {
            return Err(Trouble::new("failed"));
        }
        for item in sse.feed(&b).0 {
            let Ok(v) = serde_json::from_str::<Value>(&item) else { continue };
            heard.take(&v).into_iter().for_each(sink);
        }
    }
    // 沒有說完就斷了，不能當成寫好了
    if heard.finish.is_none() { Err(Trouble::new("cut")) } else { Ok(heard) }
}

fn body(system: Option<&str>, contents: Vec<Value>) -> Map<String, Value> {
    let mut m = Map::new();
    m.insert("contents".into(), json!(contents));
    if let Some(s) = system.filter(|s| !s.trim().is_empty()) {
        m.insert("system".into(), json!(s));
    }
    m
}

/// 對話的一輪（`llm::agent_loop` 用）。
pub async fn stream_turn(cfg: &LlmConfig, req: &TurnRequest<'_>, sink: Sink<'_>) -> LlmResult<TurnOutput> {
    let mut b = body(req.system, contents(req.messages));
    if !req.tools.is_empty() {
        b.insert("tools".into(), req.tools.iter().map(|t| json!({ "name": t.name, "description": t.description, "parameters": t.schema })).collect());
    }
    let h = send(cfg, "chat", b, sink).await.map_err(|t| t.say())?;
    let stop = match h.finish.as_deref() {
        _ if !h.calls.is_empty() => StopReason::ToolUse,
        Some("STOP") => StopReason::End,
        Some("MAX_TOKENS") => StopReason::Other("max_tokens".into()),
        _ if h.text.is_empty() => return Err(Trouble::new("failed").say()),
        f => StopReason::Other(f.unwrap_or_default().into()),
    };
    Ok(TurnOutput { text: h.text, tool_calls: h.calls, stop })
}

pub struct Said {
    pub text: String,
    pub input: u64,
    pub output: u64,
}

/// 問一題、拿完整的回答。沒寫完的不算數。
pub async fn once(cfg: &LlmConfig, purpose: &str, system: Option<&str>, prompt: &str, schema: Option<&Value>, sink: Sink<'_>) -> Result<Said, Trouble> {
    let mut b = body(system, vec![json!({ "role": "user", "parts": [{ "text": prompt }] })]);
    if let Some(s) = schema {
        b.insert("schema".into(), s.clone());
    }
    let h = send(cfg, purpose, b, sink).await?;
    match h.finish.as_deref() {
        Some("STOP") if !h.text.trim().is_empty() => Ok(Said { text: h.text, input: h.usage.0, output: h.usage.1 }),
        Some("MAX_TOKENS") => Err(Trouble::new("cut")),
        _ => Err(Trouble::new("failed")),
    }
}

/// 照格式回答的（分章節、校對、上架文案）。只問一次：再問一次就是再花一次錢。
pub async fn structured(cfg: &LlmConfig, system: Option<&str>, prompt: &str, schema: &Value) -> LlmResult<Value> {
    let said = once(cfg, "write", system, prompt, Some(schema), &|_| {}).await.map_err(|t| t.say())?;
    llm::extract_json(&said.text).ok_or_else(|| Trouble::new("failed").say())
}

// ------------------------------------------------------------------ 畫面用的

#[tauri::command]
pub async fn shared_ai_status(app: AppHandle) -> Status {
    status(&app).await
}

/// 回 `null` 就是登入了；不然是為什麼不行。
#[tauri::command]
pub async fn shared_ai_login(app: AppHandle, word: String) -> AppResult<Status> {
    let Some(base) = relay(&app) else { return Ok(Status::default()) };
    let home = Home::here()?;
    let name = crate::notes::Sender::here().await;
    match sign_in(&home, &base, &word, &format!("{}（{}）", name.user, name.computer)).await? {
        Ok(()) => Ok(look(&home, &base).await),
        Err(t) => Ok(Status::stuck(t)),
    }
}

#[tauri::command]
pub async fn shared_ai_logout() -> AppResult<()> {
    sign_out(&Home::here()?).await
}

#[cfg(test)]
#[path = "shared_ai_tests.rs"]
mod tests;
