//! 最後更新：2027-01-02 14:57（台北時間）
//! 誰幫忙的：Claude Code（Claude Opus 5.6）
//! 修改摘要：新增：對著麥克風說話變成文字，在這台電腦上辨識
//!
//! 說話變成文字：給輸入框的麥克風用。辨識程式和模型跟逐字稿是同一套（`local_asr`），不上傳。
//!
//! 載入模型要將近一秒，所以一按下去就先開（`open`），說完再把聲音送進去（`finish`），人不用等載入。
//! 聲音走管線給辨識程式，從頭到尾都不寫檔。一次只有一份：又按了一次，前一份就結束。

use std::path::PathBuf;
use std::process::Stdio;
use std::sync::atomic::AtomicBool;
use std::time::Duration;

use parking_lot::Mutex;
use serde::Serialize;
use tauri::AppHandle;
use tokio::io::{AsyncWriteExt, BufReader};
use tokio::process::Command;
use tokio::sync::oneshot;

use crate::asr_models::{self as models, Want};
use crate::error::{AppError, AppResult};
use crate::local_asr::{self as asr, Job, Loadable};
use crate::store::AppSettings;
use crate::{leash, proc};

const SCRIPT: &str = include_str!("dictate.py");
/// 句子短，要的是快：實測 small 就聽得懂，再大的只在沒有它的時候用。
const ORDER: [&str; 4] = ["small", "large-v3-turbo", "medium", "large-v3"];
/// 按下去之後多久沒把聲音送來就結束（畫面上最長錄兩分鐘）。
const WAIT_SOUND: Duration = Duration::from_secs(180);
/// 送來之後最多算多久。
const WAIT_TEXT: Duration = Duration::from_secs(120);
/// 兩分鐘的 16k 單聲道 16-bit，再留一點。
const MAX_BYTES: usize = 16_000 * 2 * 130;

/// 還缺什麼要先下載。
#[derive(Serialize, Debug, PartialEq)]
pub struct Need {
    /// 辨識的程式也還沒裝。
    pub engine: bool,
    /// 模型還要下載多少（MB）；0 = 已經有了。
    pub model_mb: u64,
}

#[derive(Debug)]
struct Live {
    id: String,
    sound: Option<oneshot::Sender<Vec<u8>>>,
    text: Option<oneshot::Receiver<AppResult<String>>>,
    /// 丟掉它，辨識程式就結束。
    _stop: oneshot::Sender<()>,
}

static LIVE: Mutex<Option<Live>> = Mutex::new(None);

fn choose(have: &[models::Found]) -> Want {
    ORDER
        .iter()
        .find_map(|n| have.iter().find(|f| f.name == *n))
        .or_else(|| have.first())
        .map_or(Want::Download(ORDER[0]), |f| Want::Ready(f.clone()))
}

/// 開始載入模型。缺東西就不開，回還缺什麼。
pub async fn open(app: AppHandle, s: AppSettings, id: String, hint: String) -> AppResult<Option<Need>> {
    let (py, found) = tokio::join!(asr::python(&app), asr::scan(&app, &s));
    let (places, have) = found?;
    let want = choose(&have);
    let model_mb = match &want {
        Want::Ready(_) => 0,
        Want::Download(n) => models::spec(n).map_or(0, |m| m.bytes() / 1_000_000),
    };
    let py = match py {
        Some(py) if model_mb == 0 => py,
        other => return Ok(Some(Need { engine: other.is_none(), model_mb })),
    };
    let no = AtomicBool::new(false);
    let job = Job { app, id: id.clone(), settings: s, cancel: &no };
    let m = asr::prepare(&job, &places, want).await?;
    let script = asr::write_scripts(&job.app, "dictate.py", SCRIPT).await?;
    begin(id, command(&py, script, &m, &job.settings, &hint));
    Ok(None)
}

fn command(py: &str, script: PathBuf, m: &Loadable, s: &AppSettings, hint: &str) -> Command {
    let args = serde_json::json!({ "model": m.path, "language": s.asr_language, "terms": asr::terms(&s.hotwords), "hint": hint });
    let mut c = proc::cmd(py);
    c.arg("-B").arg(script).arg(args.to_string());
    if let Some(dir) = &m.parts {
        c.env("AICUT_MODEL_PARTS", dir);
    }
    c
}

fn begin(id: String, cmd: Command) {
    let (sound, got_sound) = oneshot::channel();
    let (say, text) = oneshot::channel();
    let (_stop, stopped) = oneshot::channel::<()>();
    tauri::async_runtime::spawn(async move {
        let r = tokio::select! {
            r = listen(cmd, got_sound) => r,
            _ = stopped => Err(AppError::Canceled),
        };
        let _ = say.send(r);
    });
    *LIVE.lock() = Some(Live { id, sound: Some(sound), text: Some(text), _stop });
}

/// 開著等聲音，聲音來了就送進去，等它把字講出來。
async fn listen(mut cmd: Command, sound: oneshot::Receiver<Vec<u8>>) -> AppResult<String> {
    let fail = |e: std::io::Error| AppError::Agent(format!("啟動語音辨識失敗：{e}"));
    cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    leash::own_group(&mut cmd);
    let mut child = cmd.spawn().map_err(fail)?;
    let _leash = leash::Leash::tie(&child).inspect_err(|e| eprintln!("[dictate] 拴不住：{e}"));
    let (mut stdin, stdout, stderr) = (child.stdin.take().expect("stdin"), child.stdout.take().expect("stdout"), child.stderr.take().expect("stderr"));
    let feed = async {
        let Ok(Ok(pcm)) = tokio::time::timeout(WAIT_SOUND, sound).await else { return Err(AppError::Canceled) };
        // 載入失敗時它已經不在了，寫不進去：原因在 stderr
        let _ = stdin.write_all(&pcm).await;
        drop(stdin);
        tokio::time::sleep(WAIT_TEXT).await;
        Err::<std::convert::Infallible, _>(AppError::Timeout(WAIT_TEXT.as_millis() as u64))
    };
    let read = async {
        let (mut text, mut why): (Option<String>, Option<String>) = (None, None);
        tokio::join!(
            asr::each_line(BufReader::new(stdout), |l| {
                let Ok(v) = serde_json::from_str::<serde_json::Value>(&l) else { return };
                if v["event"] == "done" {
                    text = v["text"].as_str().map(str::to_string);
                }
            }),
            asr::each_line(BufReader::new(stderr), |l| {
                if asr::is_exception_line(&l) {
                    why = Some(l.trim().to_string());
                }
            })
        );
        (text, why)
    };
    let (text, why) = tokio::select! {
        r = feed => match r? {},
        r = read => r,
    };
    let status = child.wait().await.map_err(fail)?;
    text.ok_or_else(|| AppError::Agent(asr::error_message(status.code(), why.as_deref())))
}

/// 說完了：把聲音送進去，回文字。沒聽到人說話回空字串。
pub async fn finish(id: &str, pcm: Vec<u8>) -> AppResult<String> {
    if pcm.is_empty() || pcm.len() % 2 != 0 || pcm.len() > MAX_BYTES {
        return Err(AppError::Invalid(format!("聲音的長度不對：{}", pcm.len())));
    }
    let gone = || AppError::Canceled;
    let text = {
        let mut live = LIVE.lock();
        let l = live.as_mut().filter(|l| l.id == id).ok_or_else(gone)?;
        // 送不出去是它已經結束了，原因在 text 那一頭
        let _ = l.sound.take().ok_or_else(gone)?.send(pcm);
        l.text.take().ok_or_else(gone)?
    };
    let r = text.await.unwrap_or(Err(AppError::Canceled));
    cancel(id);
    r
}

/// 不要了。別人的那一份不動。
pub fn cancel(id: &str) {
    let mut live = LIVE.lock();
    if live.as_ref().is_some_and(|l| l.id == id) {
        *live = None;
    }
}

/// 把缺的裝好；進度走 `local-asr`。
pub async fn setup(job: Job<'_>) -> AppResult<()> {
    asr::engine(&job).await?;
    asr::model(&job, choose).await.map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 大家共用一個 `LIVE`，測試要一個一個來。
    static ONE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

    fn found(name: &str) -> models::Found {
        models::Found { name: name.into(), path: PathBuf::from(name), bytes: 1 }
    }

    #[test]
    fn the_quickest_model_that_is_already_here() {
        assert_eq!(choose(&[found("large-v3"), found("small")]), Want::Ready(found("small")));
        assert_eq!(choose(&[found("large-v3"), found("large-v3-turbo")]), Want::Ready(found("large-v3-turbo")));
        // 自己的模型也可以
        assert_eq!(choose(&[found("mine")]), Want::Ready(found("mine")));
        assert_eq!(choose(&[]), Want::Download("small"));
    }

    #[test]
    fn the_script_never_writes_the_voice_down() {
        assert!(SCRIPT.contains("sys.stdin.buffer.read()"));
        assert!(!SCRIPT.contains("open("), "聲音只能在記憶體裡");
    }

    #[cfg(unix)]
    fn sh(script: &str) -> Command {
        let mut c = proc::cmd("/bin/sh");
        c.args(["-c", script]);
        c
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn the_voice_goes_in_and_the_words_come_out() {
        let _one = ONE.lock().await;
        begin("a".into(), sh(r#"echo '{"event":"ready"}'; n=$(wc -c | tr -d ' '); echo "{\"event\":\"done\",\"text\":\"$n\"}""#));
        // 比管線放得下的還大
        assert_eq!(finish("a", vec![0; 200_000]).await.unwrap(), "200000");
        assert!(LIVE.lock().is_none());
        // 已經用掉了
        assert!(matches!(finish("a", vec![0; 2]).await, Err(AppError::Canceled)));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_model_that_will_not_load_says_why() {
        let _one = ONE.lock().await;
        begin("b".into(), sh("echo 'RuntimeError: 檔案壞了' >&2; exit 1"));
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert!(finish("b", vec![0; 200_000]).await.unwrap_err().message().contains("檔案壞了"));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn stopping_or_pressing_again_ends_the_one_before() {
        let _one = ONE.lock().await;
        let pids = std::env::temp_dir().join(format!("aicut-dictate-{}", uuid::Uuid::new_v4()));
        let slow = || sh(&format!("echo $$ >> {}; sleep 30 & wait", pids.display()));
        let started = |n: usize| {
            let pids = pids.clone();
            async move {
                loop {
                    let all: Vec<String> = std::fs::read_to_string(&pids).unwrap_or_default().lines().map(str::to_string).collect();
                    if all.len() >= n {
                        return all;
                    }
                    tokio::time::sleep(Duration::from_millis(20)).await;
                }
            }
        };
        let gone = |pid: String| async move {
            for _ in 0..100 {
                if !std::process::Command::new("kill").args(["-0", &pid]).stderr(Stdio::null()).status().unwrap().success() {
                    return true;
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
            false
        };
        begin("c".into(), slow());
        let first = started(1).await[0].clone();
        begin("d".into(), slow());
        assert!(gone(first).await, "又按了一次，前一份還在跑");
        let second = started(2).await[1].clone();
        // 別人的不動
        cancel("c");
        assert!(LIVE.lock().is_some());
        // 正在算的時候按取消
        let waiting = tokio::spawn(finish("d", vec![0; 2]));
        tokio::time::sleep(Duration::from_millis(50)).await;
        cancel("d");
        assert!(matches!(waiting.await.unwrap(), Err(AppError::Canceled)));
        assert!(gone(second).await, "取消之後還在跑");
        let _ = std::fs::remove_file(&pids);
    }

    #[tokio::test]
    async fn strange_sound_is_refused() {
        for n in [0, 3, MAX_BYTES + 2] {
            assert!(matches!(finish("x", vec![0; n]).await, Err(AppError::Invalid(_))));
        }
    }
}
