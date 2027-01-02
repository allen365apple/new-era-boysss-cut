// 最後更新：2027-01-02 13:43（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：程式包裡放了「不更新」標記的那一份，不檢查更新、也不讓更新蓋掉
//! 發給夥伴的版本怎麼更新：打開時問 GitHub「最新一版是哪一個」，比手上的新就告訴介面；
//! 使用者按了更新，就跑跟第一次安裝同一支安裝程式，它會換掉程式再打開。
//!
//! 版本編號與下載來源都在編譯時寫好（`AICUT_BUILD`、`AICUT_UPDATE_REPO`），介面不能指定。
//! 沒寫這兩樣的（自己編的、開發中的）不檢查也不能更新。
//!
//! 有人裝的是同一份程式、但自己改過設定，更新會整份蓋掉。那一份在程式包裡放一個 `no-update` 檔
//! （Mac 在 `….app/Contents/Resources/`，其他系統跟主程式同一層），就不檢查也不能更新。

use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::Serialize;

use crate::error::{AppError, AppResult};

const REPO: Option<&str> = option_env!("AICUT_UPDATE_REPO");
const BUILD: Option<&str> = option_env!("AICUT_BUILD");
/// 測試用：編譯時可以把「問最新版」和「下載安裝程式」的網址換成自己的伺服器。正式版不寫，走 GitHub。
/// 只能在編譯時換，執行時換不了。
const TEST_API: Option<&str> = option_env!("AICUT_UPDATE_API");
const TEST_BASE: Option<&str> = option_env!("AICUT_UPDATE_BASE");
/// 放了這個檔的那一份不更新。內容不看，有就算。
const PIN: &str = "no-update";
/// GitHub 回的那一筆 JSON 幾 KB；超過就不是我們要的。
const MAX_BYTES: usize = 1024 * 1024;

#[derive(Serialize, Default)]
pub struct Status {
    /// 手上這一版。沒有 = 這一版不檢查更新。
    pub current: Option<String>,
    pub latest: Option<String>,
    pub newer: bool,
}

/// `owner/name`，只有英數字與 `. _ -`。
fn valid_repo(repo: &str) -> bool {
    let ok = |s: &str| !s.is_empty() && s.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'));
    matches!(repo.split_once('/'), Some((a, b)) if ok(a) && ok(b))
}

/// 從哪裡更新、手上是哪一版。`at` = 正在跑的這一份裝在哪裡。
fn source_of<'a>(repo: Option<&'a str>, build: Option<&'a str>, at: Option<&Path>) -> Option<(&'a str, &'a str)> {
    if at.is_some_and(pinned) {
        return None;
    }
    Some((repo.filter(|r| valid_repo(r))?, build.filter(|b| !b.trim().is_empty())?))
}

fn source() -> Option<(&'static str, &'static str)> {
    source_of(REPO, BUILD, here().as_deref())
}

/// 看不到標記才算沒有；讀不到（權限之類）也當成有，寧可不更新，不要蓋掉。
fn pinned(at: &Path) -> bool {
    let dir = if cfg!(target_os = "macos") { at.join("Contents/Resources") } else { at.to_path_buf() };
    dir.join(PIN).try_exists().unwrap_or(true)
}

fn here() -> Option<PathBuf> {
    std::env::current_exe().ok().and_then(|e| installed_at(&e))
}

/// 版本編號最後那個數字（`cut-12` → 12）。
fn number(tag: &str) -> Option<u64> {
    let digits: String = tag.chars().rev().take_while(char::is_ascii_digit).collect::<Vec<_>>().into_iter().rev().collect();
    digits.parse().ok()
}

/// 兩邊都看得出號碼就比大小（先拿到測試版的人不會被叫去「更新」成舊的）；看不出來就看一不一樣。
fn is_newer(latest: &str, current: &str) -> bool {
    match (number(latest), number(current)) {
        (Some(l), Some(c)) => l > c,
        _ => latest != current,
    }
}

async fn latest_tag(repo: &str) -> Option<String> {
    let http = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(10))
        .redirect(reqwest::redirect::Policy::none())
        .user_agent("ai-podcast-cut")
        .build()
        .ok()?;
    let url = TEST_API.map(str::to_string).unwrap_or_else(|| format!("https://api.github.com/repos/{repo}/releases/latest"));
    let mut res = http.get(url).header("Accept", "application/vnd.github+json").send().await.ok()?;
    if !res.status().is_success() {
        return None;
    }
    let mut body = Vec::new();
    while let Some(b) = res.chunk().await.ok()? {
        if body.len() + b.len() > MAX_BYTES {
            return None;
        }
        body.extend_from_slice(&b);
    }
    let v: serde_json::Value = serde_json::from_slice(&body).ok()?;
    v.get("tag_name")?.as_str().map(str::to_string)
}

pub async fn check() -> Status {
    let Some((repo, build)) = source() else { return Status::default() };
    let latest = latest_tag(repo).await;
    Status { current: Some(build.to_string()), newer: latest.as_deref().is_some_and(|l| is_newer(l, build)), latest }
}

/// 正在跑的這一份裝在哪裡。更新要換的是它，不是安裝程式預設的位置
/// （不是管理員的人裝在自己的「應用程式」，也有人會自己搬位置）。
/// Mac 回 `….app`，其他系統回主程式所在的資料夾。不是裝好的版本（開發中直接跑的）回 None。
fn installed_at(exe: &Path) -> Option<PathBuf> {
    if cfg!(target_os = "macos") {
        // ….app/Contents/MacOS/主程式
        let app = exe.parent()?.parent()?.parent()?;
        let inside = exe.parent()?.ends_with("Contents/MacOS") && app.extension().is_some_and(|e| e == "app");
        inside.then(|| app.to_path_buf())
    } else {
        exe.parent().map(Path::to_path_buf)
    }
}

/// 跑安裝程式（跟第一次安裝是同一支）。它會自己關掉這個程式、換上新的、再打開，
/// 所以要放它自己跑：不接輸出、不跟著這個程式一起結束。過程寫在 `log_dir/update.log`。
pub fn apply(log_dir: &Path) -> AppResult<()> {
    let (repo, _) = source().ok_or_else(|| AppError::Invalid("這一版不能自動更新".into()))?;
    let at = here().ok_or_else(|| AppError::Invalid("這一版不能自動更新".into()))?;
    let base = TEST_BASE.map(str::to_string).unwrap_or_else(|| format!("https://github.com/{repo}/releases/latest/download"));
    let _ = std::fs::create_dir_all(log_dir);
    let log = std::fs::File::create(log_dir.join("update.log")).map_err(|e| AppError::Storage(format!("寫不了更新紀錄：{e}")))?;
    let err = log.try_clone().map_err(|e| AppError::Storage(format!("寫不了更新紀錄：{e}")))?;
    let mut c;
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        c = std::process::Command::new("powershell");
        c.args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", &format!("irm {base}/install.ps1 | iex")]);
        c.creation_flags(CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW);
    }
    #[cfg(not(windows))]
    {
        use std::os::unix::process::CommandExt;
        c = std::process::Command::new("bash");
        c.args(["-c", &format!("set -o pipefail; curl -fsSL {base}/install.sh | bash")]);
        c.process_group(0);
    }
    // 換好之後原本那一頁會自己接回來，不用再開一個分頁
    if let Some(b) = TEST_BASE {
        // 安裝程式自己也要從同一個地方下載
        c.env("AICUT_BASE", b);
    }
    // 換掉正在跑的這一份（install.sh 認 AICUT_APP_PATH，install.ps1 認 AICUT_INSTALL_DIR），
    // 並告訴它要關的是哪一個程序：從 Finder 開的程式沒有語系設定，安裝程式用路徑找不到中文名字的那一份
    c.env(if cfg!(target_os = "macos") { "AICUT_APP_PATH" } else { "AICUT_INSTALL_DIR" }, &at);
    c.env("AICUT_APP_PID", std::process::id().to_string());
    // 不能站在安裝資料夾裡跑：Windows 不讓人搬走「有程式正站在裡面」的資料夾
    c.current_dir(std::env::temp_dir());
    c.env("AICUT_UPDATE", "1").stdin(std::process::Stdio::null()).stdout(log).stderr(err);
    c.spawn().map(|_| ()).map_err(|e| AppError::Agent(format!("啟動更新失敗：{e}")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn repo_must_look_like_owner_slash_name() {
        assert!(valid_repo("someone/some-tool_1.x"));
        for bad in ["", "someone", "a/b/c", "a/", "/b", "a/b c", "a/b?x", "a/b;rm"] {
            assert!(!valid_repo(bad), "{bad}");
        }
    }

    #[test]
    fn newer_means_a_bigger_number() {
        assert!(is_newer("cut-12", "cut-9"));
        assert!(!is_newer("cut-9", "cut-12") && !is_newer("cut-9", "cut-9"));
        // 看不出號碼的，不一樣就算有新的
        assert!(is_newer("spring", "winter") && !is_newer("spring", "spring"));
        assert_eq!(number("cut-2026-7"), Some(7));
        assert_eq!(number("cut"), None);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn updates_the_copy_that_is_running() {
        let at = |p: &str| installed_at(Path::new(p));
        assert_eq!(at("/Users/me/Applications/剪輯台.app/Contents/MacOS/ai-podcast-cut"), Some(PathBuf::from("/Users/me/Applications/剪輯台.app")));
        // 開發中直接跑的不是裝好的版本
        assert_eq!(at("/work/src-tauri/target/release/ai-podcast-cut"), None);
        assert_eq!(at("/a/b.app/x/y/ai-podcast-cut"), None);
    }

    #[test]
    fn a_marked_copy_never_updates_and_others_still_do() {
        let app = std::env::temp_dir().join(format!("aicut-pin-{}.app", uuid::Uuid::new_v4()));
        let dir = if cfg!(target_os = "macos") { app.join("Contents/Resources") } else { app.clone() };
        std::fs::create_dir_all(&dir).unwrap();
        let from = |at: Option<&Path>| source_of(Some("someone/tool"), Some("cut-1"), at);
        // 夥伴裝的：沒有標記，照常更新
        assert_eq!(from(Some(&app)), Some(("someone/tool", "cut-1")));
        assert_eq!(from(None), Some(("someone/tool", "cut-1")));
        std::fs::write(dir.join(PIN), "").unwrap();
        assert_eq!(from(Some(&app)), None);
        let _ = std::fs::remove_dir_all(&app);
    }

    #[test]
    fn a_build_without_a_source_never_checks() {
        assert_eq!(source_of(Some("someone/tool"), None, None), None);
        assert_eq!(source_of(None, Some("cut-1"), None), None);
        assert_eq!(source_of(Some("someone/tool"), Some(" "), None), None);
        // 測試是沒帶那兩個變數編的
        if source().is_none() {
            assert!(apply(Path::new("/nonexistent")).is_err());
        }
    }
}
