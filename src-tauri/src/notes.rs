// 最後更新：2027-01-02 14:33（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：是誰傳的：共用 Gemini 登入時也用同一份
//! 剪輯經驗上傳。交給團隊的收件口（`scripts/notes-inbox`），由它存進團隊的私人 repo；
//! 金鑰只在收件口，這台電腦上沒有，所以不用填，也改不了、看不到別人傳的。
//!
//! 收件口的網址寫在 `team/source.json` 的 `notes`，或是編譯時就寫好的 `AICUT_TEAM_NOTES`
//! （發給夥伴的版本用）；都沒有就沒有這個功能。
//!
//! 大家走同一個收件口，GitHub 上看到的都是同一個帳號，所以是誰、哪台電腦傳的要自己寫進去。
//! 裡面有被剪掉的話：只走 https、不跟轉址。repo 是不是私人的由收件口在存之前確認。

use std::path::Path;
use std::time::Duration;

use reqwest::Url;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::error::{AppError, AppResult};

const SOURCE_FILE: &str = "source.json";
const GUIDE_FILE: &str = "guide.md";
const BUILT_IN: Option<&str> = option_env!("AICUT_TEAM_NOTES");
/// 一集幾百刀大約幾百 KB。跟收件口的上限一樣。
const MAX_NOTES: usize = 4 * 1024 * 1024;
const MAX_GUIDE: usize = 64 * 1024;
const MAX_REPORT: usize = 48 * 1024;

#[derive(Deserialize, Default)]
struct Source {
    #[serde(default)]
    notes: String,
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "snake_case")]
pub enum Outcome {
    Ok,
    /// 這台電腦沒有設定要傳去哪。
    Off,
    /// 一分鐘內傳太多次。
    Busy,
    /// 收件口的金鑰過期或被撤掉：要管理的人去換。
    Closed,
    /// repo 是公開的：不存。
    Public,
    Offline,
    /// 今天的回報太多了。
    Full,
    #[serde(other)]
    Failed,
}

/// 收件口回的話。number = 開成第幾號 issue（只有回報問題才有）。
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Debug)]
pub struct Reply {
    pub result: Outcome,
    #[serde(default)]
    pub number: Option<u64>,
}

impl From<Outcome> for Reply {
    fn from(result: Outcome) -> Reply {
        Reply { result, number: None }
    }
}

/// 收件口的網址：只收 https，沒有帳號密碼和參數。開發版可以連自己電腦上的假收件口。
fn inbox_url(s: &str) -> Option<Url> {
    let u = Url::parse(s.trim()).ok()?;
    let local = cfg!(debug_assertions) && u.scheme() == "http" && u.host_str() == Some("127.0.0.1");
    let ok = (u.scheme() == "https" || local) && u.username().is_empty() && u.password().is_none() && u.query().is_none() && u.fragment().is_none();
    ok.then_some(u)
}

struct Inbox {
    http: reqwest::Client,
    base: Url,
}

impl Inbox {
    fn new(base: &str) -> Option<Inbox> {
        let http = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(8))
            .timeout(Duration::from_secs(60))
            .redirect(reqwest::redirect::Policy::none())
            .user_agent(concat!("ai-podcast-cut/", env!("CARGO_PKG_VERSION")))
            .build()
            .ok()?;
        Some(Inbox { http, base: inbox_url(base)? })
    }

    async fn open(dir: &Path) -> Option<Inbox> {
        let own = tokio::fs::read(dir.join(SOURCE_FILE)).await.ok().and_then(|b| serde_json::from_slice::<Source>(&b).ok()).unwrap_or_default().notes;
        Inbox::new(if own.trim().is_empty() { BUILT_IN.unwrap_or("") } else { &own })
    }

    fn at(&self, what: &str) -> Url {
        let mut u = self.base.clone();
        if let Ok(mut p) = u.path_segments_mut() {
            p.pop_if_empty().push(what);
        }
        u
    }

    async fn put(&self, what: &str, text: String) -> Reply {
        let Ok(res) = self.http.post(self.at(what)).header("content-type", "application/json").body(text).send().await else { return Outcome::Offline.into() };
        let ok = res.status().is_success();
        match res.json::<Reply>().await {
            // 說收下了但狀態不是成功：不是我們的收件口在說話
            Ok(r) if ok == (r.result == Outcome::Ok) => r,
            _ => Outcome::Failed.into(),
        }
    }

    async fn guide(&self) -> Option<String> {
        let mut res = self.http.get(self.at("guide")).send().await.ok()?;
        if !res.status().is_success() {
            return None;
        }
        let mut out = Vec::new();
        while let Some(b) = res.chunk().await.ok()? {
            if out.len() + b.len() > MAX_GUIDE {
                return None;
            }
            out.extend_from_slice(&b);
        }
        String::from_utf8(out).ok().filter(|s| !s.trim().is_empty())
    }

    async fn pull_guide(&self, dir: &Path) {
        let Some(text) = self.guide().await else { return };
        let part = dir.join(format!("{GUIDE_FILE}.part"));
        if tokio::fs::write(&part, text.as_bytes()).await.is_ok() {
            let _ = tokio::fs::rename(&part, dir.join(GUIDE_FILE)).await;
        }
    }
}

/// 是誰、哪台電腦傳的。自己報的，不是驗過的身分。
#[derive(Serialize, Clone, Debug, PartialEq)]
pub(crate) struct Sender {
    /// 電腦帳號的全名；問不到就用登入名稱。
    pub(crate) user: String,
    login: String,
    pub(crate) computer: String,
    os: &'static str,
}

impl Sender {
    fn new(full: Option<String>, login: Option<String>, computer: Option<String>) -> Sender {
        let tidy = |s: Option<String>| {
            let s = s.unwrap_or_default();
            let s: String = s.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
            s.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(60).collect::<String>()
        };
        let or = |s: String, other: &str| if s.is_empty() { other.to_string() } else { s };
        let login = or(tidy(login), "不明");
        Sender { user: or(tidy(full), &login), computer: or(tidy(computer), "不明"), login, os: std::env::consts::OS }
    }

    /// 問不到不擋上傳。
    pub(crate) async fn here() -> Sender {
        let env = |k: &str| std::env::var(k).ok();
        if cfg!(windows) {
            return Sender::new(None, env("USERNAME"), env("COMPUTERNAME"));
        }
        let ask = |prog: &'static str, args: &'static [&'static str]| async move {
            let mut c = crate::proc::cmd(prog);
            c.args(args);
            crate::proc::probe(c).await.filter(|(ok, _)| *ok).map(|(_, s)| s).filter(|s| !s.trim().is_empty())
        };
        let mac = cfg!(target_os = "macos");
        let (full, login, name, host) = tokio::join!(
            async { if mac { ask("/usr/bin/id", &["-F"]).await } else { None } },
            ask("id", &["-un"]),
            async { if mac { ask("/usr/sbin/scutil", &["--get", "ComputerName"]).await } else { None } },
            ask("hostname", &[]),
        );
        Sender::new(full, login.or_else(|| env("USER")), name.or(host))
    }
}

/// 放在最前面，打開檔案第一眼就看得到。頁面自己帶的 `from` 不算數。
fn signed(text: &str, from: &Sender) -> Option<String> {
    let Value::Object(notes) = serde_json::from_str(text).ok()? else { return None };
    let mut out = serde_json::Map::new();
    out.insert("from".into(), serde_json::to_value(from).ok()?);
    out.extend(notes.into_iter().filter(|(k, _)| k != "from"));
    serde_json::to_string_pretty(&out).ok()
}

/// 這台電腦能不能傳。
pub async fn on(dir: &Path) -> bool {
    Inbox::open(dir).await.is_some()
}

/// 傳一集。`text` 是整理好的 JSON。
pub async fn send(dir: &Path, text: &str) -> AppResult<Outcome> {
    let signed = signed(text, &Sender::here().await).filter(|s| s.len() <= MAX_NOTES);
    let Some(text) = signed else { return Err(AppError::Invalid("剪輯經驗的內容不對".into())) };
    let Some(inbox) = Inbox::open(dir).await else { return Ok(Outcome::Off) };
    let r = inbox.put("notes", text).await.result;
    if r == Outcome::Ok {
        inbox.pull_guide(dir).await;
    }
    Ok(r)
}

/// 回報問題。會公開，所以跟剪輯經驗不同：不自動附上是誰、哪台電腦，使用者看到什麼就送什麼。
pub async fn report(dir: &Path, kind: &str, title: &str, body: &str) -> AppResult<Reply> {
    if title.trim().is_empty() || body.trim().is_empty() || title.len() + body.len() > MAX_REPORT {
        return Err(AppError::Invalid("回報的內容不對".into()));
    }
    let Some(inbox) = Inbox::open(dir).await else { return Ok(Outcome::Off.into()) };
    Ok(inbox.put("report", serde_json::json!({ "kind": kind, "title": title, "body": body }).to_string()).await)
}

/// 回報開在這個公開的 repo（跟收件口的 ISSUES_REPO 是同一個）。
const ISSUES: &str = "https://api.github.com/repos/allen365apple/new-era-boysss-cut/issues";

/// 回報的那一則處理到哪了。
#[derive(Serialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "snake_case")]
pub enum Progress {
    Open,
    /// 併到別人先回報的那一則。
    Known,
    Done,
}

/// 公開的 repo，不用金鑰就看得到。
pub async fn report_state(number: u64) -> Option<Progress> {
    state_at(ISSUES, number).await
}

async fn state_at(issues: &str, number: u64) -> Option<Progress> {
    #[derive(Deserialize)]
    struct Issue {
        state: String,
        state_reason: Option<String>,
    }
    let res = Inbox::new(issues)?.http.get(format!("{issues}/{number}")).header("accept", "application/vnd.github+json").send().await.ok()?;
    if !res.status().is_success() {
        return None;
    }
    let i: Issue = res.json().await.ok()?;
    // 「不處理」不改卡片：對回報的人來說就是送到了
    Some(match (i.state.as_str(), i.state_reason.as_deref()) {
        ("closed", Some("completed")) => Progress::Done,
        ("closed", Some("duplicate")) => Progress::Known,
        _ => Progress::Open,
    })
}

/// 剪輯守則：手上那一份。
pub async fn guide(dir: &Path) -> Option<String> {
    let path = dir.join(GUIDE_FILE);
    if tokio::fs::metadata(&path).await.ok()?.len() > MAX_GUIDE as u64 {
        return None;
    }
    tokio::fs::read_to_string(path).await.ok()
}

/// 打開頁面時去抓最新的守則，抓不到就用手上那一份。
pub async fn sync_guide(dir: &Path) -> Option<String> {
    if let Some(inbox) = Inbox::open(dir).await {
        // 夥伴剛裝好時還沒有這個資料夾
        let _ = crate::store::ensure_dir_at(dir).await;
        inbox.pull_guide(dir).await;
    }
    guide(dir).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::extract::State;
    use axum::http::{HeaderMap, Method as M, Uri};
    use std::sync::{Arc, Mutex};

    type Seen = Arc<Mutex<Vec<(String, String, HeaderMap, String)>>>;
    /// 照順序回的（狀態碼、內容）；用完就一直回最後一個。
    #[derive(Clone)]
    struct Fake {
        seen: Seen,
        says: Arc<Mutex<Vec<(u16, String)>>>,
    }

    async fn answer(State(f): State<Fake>, m: M, uri: Uri, h: HeaderMap, body: String) -> (axum::http::StatusCode, String) {
        f.seen.lock().unwrap().push((m.to_string(), uri.path().to_string(), h, body));
        let mut says = f.says.lock().unwrap();
        let (code, text) = if says.len() > 1 { says.remove(0) } else { says[0].clone() };
        (axum::http::StatusCode::from_u16(code).unwrap(), text)
    }

    async fn fake(says: &[(u16, &str)]) -> (String, Seen) {
        let seen: Seen = Default::default();
        let f = Fake { seen: seen.clone(), says: Arc::new(Mutex::new(says.iter().map(|(c, t)| (*c, t.to_string())).collect())) };
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", l.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(l, axum::Router::new().fallback(answer).with_state(f)).await.unwrap() });
        (base, seen)
    }

    fn who() -> Sender {
        Sender::new(Some("測試 小明\n".into()), Some("ming".into()), Some("小明的/筆電".into()))
    }

    async fn temp(notes: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("aicut-notes-{}", uuid::Uuid::new_v4()));
        tokio::fs::create_dir_all(&dir).await.unwrap();
        tokio::fs::write(dir.join(SOURCE_FILE), serde_json::json!({ "notes": notes }).to_string()).await.unwrap();
        dir
    }

    #[tokio::test]
    async fn 交給收件口_附上是誰傳的_傳成就更新守則() {
        let (base, seen) = fake(&[(200, r#"{"result":"ok"}"#), (200, "# 剪輯守則\n")]).await;
        let dir = temp(&format!(" {base}/ ")).await;
        assert!(on(&dir).await);
        assert_eq!(send(&dir, r#"{"cuts":[],"episode":{"name":"字"}}"#).await.unwrap(), Outcome::Ok);
        assert_eq!(guide(&dir).await.as_deref(), Some("# 剪輯守則\n"));
        let seen = seen.lock().unwrap();
        assert_eq!((seen[0].0.as_str(), seen[0].1.as_str()), ("POST", "/notes"));
        assert!(seen[0].2.get("authorization").is_none());
        let v: Value = serde_json::from_str(&seen[0].3).unwrap();
        assert_eq!(v["episode"]["name"], "字");
        assert!(v["from"]["login"].is_string() && v["from"]["computer"].is_string());
        assert_eq!((seen[1].0.as_str(), seen[1].1.as_str()), ("GET", "/guide"));
    }

    #[tokio::test]
    async fn 各種不行分得出來() {
        for (code, body, want) in [
            (429, r#"{"result":"busy"}"#, Outcome::Busy),
            (503, r#"{"result":"closed"}"#, Outcome::Closed),
            (503, r#"{"result":"public"}"#, Outcome::Public),
            (502, r#"{"result":"failed"}"#, Outcome::Failed),
            (400, r#"{"result":"以後才有的"}"#, Outcome::Failed),
            // 不是收件口在說話
            (200, "<html>", Outcome::Failed),
            (302, r#"{"result":"ok"}"#, Outcome::Failed),
            (500, r#"{"result":"ok"}"#, Outcome::Failed),
        ] {
            let (base, seen) = fake(&[(code, body)]).await;
            assert_eq!(send(&temp(&base).await, "{}").await.unwrap(), want, "{code} {body}");
            assert_eq!(seen.lock().unwrap().len(), 1);
        }
        assert_eq!(send(&temp("http://127.0.0.1:1").await, "{}").await.unwrap(), Outcome::Offline);
        assert!(send(&temp("http://127.0.0.1:1").await, "[]").await.is_err());
    }

    #[tokio::test]
    async fn 回報問題_看到什麼就送什麼_不附上是誰() {
        let (base, seen) = fake(&[(200, r#"{"result":"ok","number":12}"#), (429, r#"{"result":"full"}"#)]).await;
        let dir = temp(&base).await;
        assert_eq!(report(&dir, "bug", "沒反應", "按了分割").await.unwrap(), Reply { result: Outcome::Ok, number: Some(12) });
        assert_eq!(report(&dir, "bug", "沒反應", "按了分割").await.unwrap(), Outcome::Full.into());
        {
            let seen = seen.lock().unwrap();
            assert_eq!((seen[0].0.as_str(), seen[0].1.as_str()), ("POST", "/report"));
            assert_eq!(serde_json::from_str::<Value>(&seen[0].3).unwrap(), serde_json::json!({ "kind": "bug", "title": "沒反應", "body": "按了分割" }));
        }
        assert!(report(&dir, "bug", " ", "x").await.is_err());
        assert!(report(&dir, "bug", "x", &"字".repeat(MAX_REPORT)).await.is_err());
        assert_eq!(seen.lock().unwrap().len(), 2);
    }

    #[tokio::test]
    async fn 回報處理到哪了() {
        for (code, body, want) in [
            (200, r#"{"state":"open","state_reason":null}"#, Some(Progress::Open)),
            (200, r#"{"state":"closed","state_reason":"completed"}"#, Some(Progress::Done)),
            (200, r#"{"state":"closed","state_reason":"duplicate"}"#, Some(Progress::Known)),
            (200, r#"{"state":"closed","state_reason":"not_planned"}"#, Some(Progress::Open)),
            (404, r#"{}"#, None),
        ] {
            let (base, seen) = fake(&[(code, body)]).await;
            assert_eq!(state_at(&base, 12).await, want, "{body}");
            assert_eq!(seen.lock().unwrap()[0].1, "/12");
        }
        assert_eq!(state_at("http://127.0.0.1:1", 12).await, None);
    }

    #[tokio::test]
    async fn 是誰傳的_問不到也有東西() {
        let s = Sender::new(None, Some("ming".into()), None);
        assert_eq!((s.user.as_str(), s.computer.as_str()), ("ming", "不明"));
        let s = Sender::new(Some("  ".into()), None, Some("字".repeat(200)));
        assert_eq!((s.user.as_str(), s.computer.chars().count()), ("不明", 60));
        // 頁面自己帶的不算數，而且放在最前面
        let t = signed(r#"{"a":1,"from":{"user":"別人"}}"#, &who()).unwrap();
        assert!(!t.contains("別人") && t.find("from") < t.find("\"a\""));
        assert!(signed("[]", &who()).is_none());
        // 這台電腦真的問得到（不寫死是誰）
        let here = Sender::here().await;
        assert!(here.login != "不明" && here.computer != "不明", "{here:?}");
    }

    #[tokio::test]
    async fn 守則抓不到不動原本的_沒有資料夾也行() {
        let (base, _) = fake(&[(200, "# 剪輯守則\n"), (404, "{}")]).await;
        let dir = temp(&base).await;
        assert!(guide(&dir).await.is_none());
        assert_eq!(sync_guide(&dir).await.as_deref(), Some("# 剪輯守則\n"));
        assert_eq!(sync_guide(&dir).await.as_deref(), Some("# 剪輯守則\n"));
    }

    #[tokio::test]
    async fn 沒設定或網址不對就沒有這個功能() {
        if BUILT_IN.is_none() {
            let dir = temp("").await;
            assert!(!on(&dir).await);
            assert_eq!(send(&dir, "{}").await.unwrap(), Outcome::Off);
        }
        // 舊的寫法（帳號/repo）也不算
        for bad in ["someone/show-notes", "http://inbox.test", "https://a:b@inbox.test", "https://inbox.test/?a=1", "ftp://inbox.test"] {
            assert!(!on(&temp(bad).await).await, "{bad}");
        }
        assert!(on(&temp("https://inbox.test").await).await);
    }
}
