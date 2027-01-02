// 最後更新：2027-01-02 21:32（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：登入、登出、問過一次，記著舊狀態的地方要知道
use super::*;
use crate::llm::{LlmKind, ToolOutput, ToolSpec};
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::response::IntoResponse;
use axum::routing::{get, post};
use axum::{Json, Router};
use parking_lot::Mutex;
use std::sync::Arc;

const SALT: &str = "00112233445566778899aabbccddeeff";

/// 照順序回答，記下收到什麼。
#[derive(Default)]
struct Relay {
    says: Mutex<Vec<(u16, String)>>,
    seen: Mutex<Vec<(String, String, Value)>>,
}

type Site = State<Arc<Relay>>;

fn reply(s: &Relay, what: &str, h: &HeaderMap, v: Value) -> axum::response::Response {
    let auth = h.get("authorization").and_then(|x| x.to_str().ok()).unwrap_or_default().to_string();
    s.seen.lock().push((what.into(), auth, v));
    let mut says = s.says.lock();
    let (code, text) = if says.is_empty() { (200, "{}".into()) } else { says.remove(0) };
    (StatusCode::from_u16(code).unwrap(), text).into_response()
}

async fn relay(says: &[(u16, &str)]) -> (Arc<Relay>, Url) {
    let site = Arc::new(Relay { says: Mutex::new(says.iter().map(|(c, t)| (*c, t.to_string())).collect()), ..Default::default() });
    let app = Router::new()
        .route("/login", get(|| async { Json(json!({ "salt": SALT, "rounds": 1000 })) }).post(|State(s): Site, h: HeaderMap, Json(v): Json<Value>| async move { reply(&s, "login", &h, v) }))
        .route("/logout", post(|State(s): Site, h: HeaderMap| async move { reply(&s, "logout", &h, Value::Null) }))
        .route("/status", get(|State(s): Site, h: HeaderMap| async move { reply(&s, "status", &h, Value::Null) }))
        .route("/chat", post(|State(s): Site, h: HeaderMap, Json(v): Json<Value>| async move { reply(&s, "chat", &h, v) }))
        .with_state(site.clone());
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = relay_url(&format!("http://{}", l.local_addr().unwrap())).unwrap();
    tokio::spawn(async move { axum::serve(l, app).await });
    (site, base)
}

struct Tmp(PathBuf);
impl Drop for Tmp {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}
fn home() -> (Tmp, Home) {
    let d = std::env::temp_dir().join(format!("aicut-shared-{}", uuid::Uuid::new_v4()));
    (Tmp(d.clone()), Home(d.join("shared-ai")))
}

fn cfg(base: &Url) -> LlmConfig {
    LlmConfig { kind: LlmKind::Shared, base: base.to_string(), api_key: Some("sg_x".into()), model: "gemini-helium".into() }
}
fn sse(v: &[Value]) -> String {
    v.iter().map(|x| format!("data: {x}\r\n\r\n")).collect()
}
fn says(text: &str, finish: Option<&str>) -> Value {
    json!({ "candidates": [{ "content": { "parts": [{ "text": text }] }, "finishReason": finish }], "usageMetadata": { "promptTokenCount": 10, "totalTokenCount": 17 } })
}

#[test]
fn the_proof_is_plain_pbkdf2() {
    // RFC 7914 的範例
    let one = std::num::NonZeroU32::new(1).unwrap();
    assert_eq!(proof("passwd", b"salt", one).unwrap().map(|b| format!("{b:02x}")).concat(), "55ac046e56e3089fec1691c22544b605f94185216dde0465e68b9d57c20dacbc");
    // 空白（全形的也算）不影響
    assert_eq!(proof(" pa ss\u{3000}wd\n", b"salt", one), proof("passwd", b"salt", one));
    assert_eq!(proof(" \u{3000}", b"salt", one), None);
}

#[tokio::test]
async fn signing_in_keeps_a_token_and_never_the_word() {
    let (site, base) = relay(&[(200, r#"{"token":"sg_abc"}"#), (200, r#"{"token":"sg_def"}"#)]).await;
    let (_tmp, home) = home();
    assert!(home.token(&base).is_none());
    sign_in(&home, &base, " 假的 字 ", "小明（筆電）").await.unwrap().unwrap();
    assert_eq!(home.token(&base).as_deref(), Some("sg_abc"));
    let device = home.login().device;
    sign_in(&home, &base, "假的字", "小明（筆電）").await.unwrap().unwrap();
    assert_eq!((home.token(&base).as_deref(), home.login().device == device), (Some("sg_def"), true));
    // 送出去的、存下來的都沒有那個字
    let sent = format!("{:?}", site.seen.lock());
    let kept: String = std::fs::read_dir(&home.0).unwrap().map(|f| std::fs::read_to_string(f.unwrap().path()).unwrap()).collect();
    assert!(!sent.contains("假的") && !kept.contains("假的") && !kept.contains("proof"));
    let proofs: Vec<Value> = site.seen.lock().iter().map(|s| s.2["proof"].clone()).collect();
    assert_eq!(proofs[0], proofs[1]);
    // 別的網址換來的權杖不拿去用
    assert!(home.token(&relay_url("https://other.test").unwrap()).is_none());
}

#[cfg(unix)]
#[tokio::test]
async fn only_this_user_can_read_it() {
    use std::os::unix::fs::PermissionsExt;
    let (_site, base) = relay(&[(200, r#"{"token":"sg_abc"}"#)]).await;
    let (_tmp, home) = home();
    sign_in(&home, &base, "假的字", "").await.unwrap().unwrap();
    let mode = |p: &Path| std::fs::metadata(p).unwrap().permissions().mode() & 0o777;
    assert_eq!((mode(&home.0), mode(&home.0.join("login.json"))), (0o700, 0o600));
}

#[cfg(windows)]
#[test]
fn only_this_user_can_read_it() {
    let (_tmp, home) = home();
    home.ready().unwrap();
    home.save(&home.login()).unwrap();
    let said = std::process::Command::new("icacls").arg(home.0.join("login.json")).output().unwrap();
    let said = String::from_utf8_lossy(&said.stdout).to_string();
    let me = std::env::var("USERNAME").unwrap();
    // 每一條權限一行，裡面有冒號加括號；只能有自己那一條
    let rules: Vec<&str> = said.lines().filter(|l| l.contains(":(")).collect();
    assert!(rules.len() == 1 && rules[0].to_lowercase().contains(&me.to_lowercase()), "{said}");
}

#[tokio::test]
async fn two_programs_take_turns() {
    let many: Vec<(u16, String)> = (0..8).map(|i| (200, format!(r#"{{"token":"sg_{i}"}}"#))).collect();
    let (site, base) = relay(&many.iter().map(|(c, t)| (*c, t.as_str())).collect::<Vec<_>>()).await;
    let (_tmp, home) = home();
    let jobs: Vec<_> = (0..8).map(|_| sign_in(&home, &base, "假的字", "")).collect();
    for r in futures_util::future::join_all(jobs).await {
        r.unwrap().unwrap();
    }
    // 最後存的就是轉送口最後給的那一張，而且從頭到尾是同一台
    assert_eq!(home.token(&base).as_deref(), Some("sg_7"));
    let seen = site.seen.lock();
    assert!(seen.iter().skip(1).all(|s| s.2["device"] == seen[0].2["device"]));
}

#[tokio::test]
async fn signing_out_ends_it_on_both_sides() {
    let (site, base) = relay(&[(200, r#"{"token":"sg_abc"}"#)]).await;
    let (_tmp, home) = home();
    let t0 = turn();
    sign_in(&home, &base, "假的字", "").await.unwrap().unwrap();
    let t1 = turn();
    sign_out(&home).await.unwrap();
    // 上架工作台記著的狀態要跟著作廢
    assert!(t0 < t1 && t1 < turn());
    assert!(home.token(&base).is_none());
    let (what, auth, _) = site.seen.lock().remove(1);
    assert_eq!((what.as_str(), auth.as_str()), ("logout", "Bearer sg_abc"));
}

#[tokio::test]
async fn says_why_in_plain_words() {
    let (_, base) = relay(&[(423, r#"{"error":{"code":"locked","message":"locked","minutes":15}}"#), (500, "<html>亂七八糟</html>")]).await;
    let (_tmp, home) = home();
    let t = sign_in(&home, &base, "假的字", "").await.unwrap().unwrap_err();
    assert_eq!(t.say(), "試錯太多次，15 分鐘後才能再試。先改用自己的訂閱。");
    assert_eq!(sign_in(&home, &base, "假的字", "").await.unwrap().unwrap_err().code, "failed");
    assert!(home.token(&base).is_none());
    // 連不上
    let gone = relay_url("http://127.0.0.1:1").unwrap();
    assert_eq!(sign_in(&home, &gone, "假的字", "").await.unwrap().unwrap_err().code, "offline");
    // 每一種都有講下一步
    for code in ["login", "wrong", "locked", "off", "spent", "mine", "short", "busy", "big", "bad", "closed", "offline", "cut", "沒聽過的"] {
        assert!(Trouble::new(code).note().contains("自己的訂閱"), "{code}");
    }
}

#[tokio::test]
async fn knows_how_much_is_left() {
    let room = |spent: bool| json!({ "limit_twd": 300, "person_twd": 150, "left_twd": 42, "near": true, "spent": spent, "resets_at": 1e9, "models": [{ "id": "m", "name": "M" }] }).to_string();
    let (_, base) = relay(&[(200, r#"{"token":"sg_abc"}"#), (200, &room(false)), (200, &room(true)), (401, r#"{"error":{"code":"login"}}"#)]).await;
    let (_tmp, home) = home();
    assert_eq!(look(&home, &base).await.problem.as_deref(), Some("login"));
    sign_in(&home, &base, "假的字", "").await.unwrap().unwrap();
    let s = look(&home, &base).await;
    assert_eq!((s.problem, s.room.map(|r| (r.left_twd, r.near))), (None, Some((42, true))));
    let s = look(&home, &base).await;
    assert_eq!((s.problem.as_deref(), s.resets_at, s.room.is_some()), (Some("spent"), Some(1e9), true));
    assert_eq!(look(&home, &base).await.problem.as_deref(), Some("login"));
}

#[tokio::test]
async fn a_round_of_talk_with_tools() {
    let call = json!({ "candidates": [{ "content": { "parts": [{ "thought": true, "text": "想一下" }, { "functionCall": { "name": "blade_at", "args": { "ms": 1 }, "id": "c9" }, "thoughtSignature": "新的記號" }] }, "finishReason": "STOP" }] });
    let (site, base) = relay(&[(200, &sse(&[says("我來", None), call]))]).await;
    let tool = |id: &str, sign: &str| Message::Assistant { text: String::new(), tool_calls: vec![ToolCall { id: id.into(), name: "blade_at".into(), args: json!({}), sign: Some(sign.into()) }] };
    let back = |id: &str| Message::ToolResults(vec![ToolOutput { id: id.into(), name: "blade_at".into(), content: "好了".into(), is_error: false }]);
    let msgs = [Message::User("一".into()), tool("a", "舊的記號"), back("a"), Message::User("二".into()), tool("b", "這輪的記號"), back("b")];
    let tools = [ToolSpec { name: "blade_at".into(), description: "切".into(), schema: json!({ "type": "object" }) }];
    let heard = Mutex::new(Vec::new());
    let out = stream_turn(&cfg(&base), &TurnRequest { system: Some("規則"), messages: &msgs, tools: &tools, max_tokens: 1, temperature: None }, &|e| {
        heard.lock().push(match e {
            StreamEvent::Text(t) => t,
            StreamEvent::ToolStart(t) => format!("用 {t}"),
            _ => String::new(),
        })
    })
    .await
    .unwrap();
    assert_eq!((out.text.as_str(), out.stop, out.tool_calls[0].sign.as_deref(), out.tool_calls[0].id.as_str()), ("我來", StopReason::ToolUse, Some("新的記號"), "c9"));
    assert_eq!(*heard.lock(), ["我來", "用 blade_at"]);
    let (_, auth, sent) = site.seen.lock().remove(0);
    assert_eq!((auth.as_str(), &sent["purpose"], &sent["model"], &sent["system"]), ("Bearer sg_x", &json!("chat"), &json!("gemini-helium"), &json!("規則")));
    // 記號只還這一輪的
    let text = sent.to_string();
    assert!(text.contains("這輪的記號") && !text.contains("舊的記號"));
    assert_eq!(sent["contents"].as_array().unwrap().iter().map(|c| c["role"].as_str().unwrap()).collect::<Vec<_>>(), ["user", "model", "user", "user", "model", "user"]);
}

#[tokio::test]
async fn asks_once_and_only_takes_a_finished_answer() {
    let schema = json!({ "type": "object" });
    let (site, base) = relay(&[
        (200, &sse(&[says("{\"a\"", None), says(":1}", Some("STOP"))])),
        (200, &sse(&[says("{\"a\":1", None)])),
        (200, &sse(&[says("{\"a\":1", Some("MAX_TOKENS"))])),
        (200, &sse(&[says("不是 JSON", Some("STOP"))])),
        (402, r#"{"error":{"code":"spent","resets_at":1000000000}}"#),
    ])
    .await;
    let c = cfg(&base);
    let one = || structured(&c, None, "題目", &schema);
    assert_eq!(one().await.unwrap(), json!({ "a": 1 }));
    for want in ["寫到一半", "寫到一半", "沒有回答", "用完了"] {
        let said = one().await.unwrap_err();
        assert!(said.contains(want) && said.contains("自己的訂閱"), "{said}");
    }
    // 沒有偷偷多問
    assert_eq!(site.seen.lock().len(), 5);
}

#[test]
fn the_address_has_to_be_safe() {
    for bad in ["", "http://relay.test", "https://u:p@relay.test", "https://relay.test/?k=1", "ftp://relay.test", "http://127.0.0.1.evil.test"] {
        assert!(relay_url(bad).is_none(), "{bad}");
    }
    assert_eq!(at(&relay_url("https://relay.test").unwrap(), "chat").as_str(), "https://relay.test/chat");
    assert_eq!(at(&relay_url("https://relay.test/a").unwrap(), "chat").as_str(), "https://relay.test/a/chat");
}

#[test]
fn the_words_on_screen_are_the_same() {
    let ts = include_str!("../../src/llm/shared.ts");
    for s in [ID, DEFAULT_MODEL, NAME, HINT, PRIVACY] {
        assert!(ts.contains(s), "{s}");
    }
    let en = include_str!("../../src/locales/en.ts");
    for code in ["login", "wrong", "locked", "off", "spent", "mine", "short", "busy", "big", "bad", "closed", "offline", "cut", ""] {
        assert!(en.contains(Trouble::new(code).note()), "沒有翻譯：{code}");
    }
}
