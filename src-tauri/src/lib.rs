// 最後更新：2027-01-02 14:58（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：對著麥克風說話變成文字
mod agent;
mod agy;
mod ai_setup;
mod align;
mod clips;
mod codex;
mod convert;
mod dictate;
mod disk;
mod asr_models;
mod local_asr;
mod local_separate;
mod commands;
mod error;
mod ffmpeg;
mod formats;
mod interchange;
mod fx;
mod hear;
mod leash;
mod llm;
mod mcp;
mod made;
mod merge;
mod media;
mod pcm;
mod proc;
mod project;
mod record;
mod render;
mod sound;
mod spectrum;
mod stems;
mod store;
mod studio_link;
mod studio_local;
mod notes;
mod shared_ai;
mod team;
mod update;
mod timeline;
mod versions;
mod web;
mod web_dialog;
mod web_focus;

use tauri::Manager;

use commands::AppState;

/// 從 Dock / Finder 開的 App 只有系統預設的 PATH，找不到 Homebrew 的 ffmpeg、python 與 claude。
/// Windows 上各家 AI 的官方安裝程式也把東西放在使用者資料夾的 `.local\bin`，不一定有加進 PATH。
fn extend_path() {
    let cur = std::env::var_os("PATH").unwrap_or_default();
    let mut dirs: Vec<std::path::PathBuf> = std::env::split_paths(&cur).collect();
    let mut extra: Vec<std::path::PathBuf> = if cfg!(target_os = "macos") { vec!["/opt/homebrew/bin".into(), "/usr/local/bin".into()] } else { Vec::new() };
    if let Some(h) = proc::home_dir() {
        extra.push(h.join(".local/bin"));
    }
    // 放在最前面：系統的 /usr/bin/python3 是 3.9，不該贏過使用者自己裝的
    let missing: Vec<_> = extra.into_iter().filter(|d| !dirs.contains(d)).collect();
    dirs.splice(0..0, missing);
    if let Ok(p) = std::env::join_paths(dirs) {
        std::env::set_var("PATH", p);
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    extend_path();
    let web_mode = web::enabled();
    if web_mode && web::handoff() {
        return;
    }
    let mut ctx = tauri::generate_context!();
    if web_mode {
        web::prepare(&mut ctx);
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(AppState::new())
        .manage(studio_link::Link::default())
        .setup(move |app| {
            let handle = app.handle().clone();
            // 測試時常常同時開好幾份，Dock 會排滿沒有名字的圖示；平常打開不會有這個變數
            #[cfg(target_os = "macos")]
            if std::env::var_os("AICUT_NO_DOCK").is_some() {
                app.set_activation_policy(tauri::ActivationPolicy::Accessory);
            }
            let loaded: store::AppSettings =
                tauri::async_runtime::block_on(store::read_json(&handle, store::SETTINGS_FILE))
                    .unwrap_or_default();
            *handle.state::<AppState>().settings.write() = loaded;
            {
                let app = handle.clone();
                std::thread::spawn(move || shared_ai::tell_studio(&app));
            }
            // 安裝檔內建的 ffmpeg（bundle.resources）。dev 時 resource_dir 是 src-tauri，
            // 那裡也剛好有 resources/ffmpeg（fetch-ffmpeg.mjs 放的），所以本機也能測到同一條路徑。
            {
                let dir = app.path().resource_dir().ok().map(|r| ffmpeg::bundled_candidate(&r));
                if let Some(d) = dir.filter(|d| d.is_dir()) {
                    eprintln!("[ffmpeg] bundled dir: {}", d.display());
                    *handle.state::<AppState>().bundled_ffmpeg.write() = Some(d);
                }
            }
            // 內建 MCP server（loopback + 隨機 token）；綁不到 port 只影響 AI 助手，不擋 App 啟動。
            {
                let bridge = handle.state::<AppState>().mcp.clone();
                match tauri::async_runtime::block_on(mcp::start(handle.clone(), bridge)) {
                    Ok(port) => eprintln!("[mcp] listening on 127.0.0.1:{port}"),
                    Err(e) => eprintln!("[mcp] failed to start: {e}"),
                }
            }
            studio_link::start(&handle);
            if web_mode {
                let port = web::start(&handle)?;
                eprintln!("[web] http://localhost:{port}/");
                #[cfg(target_os = "macos")]
                web_focus::watch();
                // 那一頁還開著就回到它，瀏覽器裡沒有才開新的。更新完重開的那一次不用：原本那一頁會自己接回來
                if std::env::var_os("AICUT_UPDATE").is_none() {
                    web::focus(web_focus::Trigger::Startup);
                }
                return Ok(());
            }
            // 保險絲：視窗以 visible:false 啟動，正常由前端骨架屏呼叫 show_main_window；
            // 若前端 4 秒內沒呼叫（bundle 載入失敗 / JS 錯誤），強制顯示以免看起來像沒啟動。
            if let Some(w) = app.get_webview_window("main") {
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_secs(4));
                    if !w.is_visible().unwrap_or(true) {
                        let _ = w.show();
                    }
                });
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::show_main_window,
            commands::client_log,
            commands::dev_env,
            commands::paths_exist,
            commands::team_read,
            commands::team_sync,
            commands::notes_on,
            commands::show_music,
            commands::notes_send,
            commands::notes_guide,
            commands::update_check,
            commands::update_apply,
            commands::report_send,
            commands::report_state,
            commands::settings_get,
            commands::settings_set,
            commands::app_paths,
            commands::ffmpeg_detect,
            commands::media_probe,
            commands::media_fingerprint,
            commands::media_cache_status,
            commands::media_prepare,
            commands::media_analyze_local,
            commands::media_cancel,
            commands::media_cache_write_transcript,
            commands::media_cache_read_transcript,
            commands::media_cache_clear,
            commands::practice_audio,
            commands::media_clip,
            commands::media_combine,
            commands::pcm_prepare,
            commands::pcm_read,
            commands::render_start,
            commands::sound_noise,
            commands::clip_scan,
            commands::sound_measure,
            commands::sound_listen,
            commands::render_cancel,
            commands::fx_preview,
            commands::media_spectrogram,
            commands::media_spectrum,
            commands::convert_file,
            commands::merge_files,
            commands::job_settle,
            commands::stems_scan,
            commands::stems_extract,
            commands::align_render,
            commands::align_preview,
            commands::record_start,
            commands::record_write,
            commands::record_stop,
            commands::record_cancel,
            commands::project_save,
            commands::project_versions,
            commands::project_version_restore,
            commands::write_text_file,
            commands::timeline_file_read,
            commands::project_load,
            commands::open_path,
            commands::open_external,
            agent::claude_detect,
            agent::codex_detect,
            agent::agy_detect,
            agent::ai_models,
            ai_setup::ai_install,
            ai_setup::ai_login,
            ai_setup::ai_setup_cancel,
            commands::local_asr_ready,
            commands::local_asr_models,
            commands::local_asr_find,
            commands::local_separate_detect,
            commands::local_separate_install_command,
            commands::local_separate_install,
            commands::local_separate_run,
            commands::local_asr_transcribe,
            commands::local_asr_align,
            commands::dictate_open,
            commands::dictate_finish,
            commands::dictate_cancel,
            commands::dictate_setup,
            agent::claude_send,
            agent::claude_cancel,
            agent::claude_structured,
            hear::ai_hear,
            agent::llm_key_set,
            agent::llm_key_status,
            agent::llm_list_models,
            agent::llm_status,
            shared_ai::shared_ai_status,
            shared_ai::shared_ai_login,
            shared_ai::shared_ai_logout,
            mcp::mcp_set_tools,
            mcp::mcp_tool_result,
            mcp::mcp_info,
            studio_link::studio_link_status,
            studio_link::studio_link_connect,
            studio_link::studio_link_local,
            studio_link::studio_link_disconnect,
            studio_link::studio_link_handoff,
            studio_link::studio_link_back,
        ])
        .build(ctx)
        .expect("error while running tauri application")
        .run(move |_app, _event| {
            // 點 Dock 圖示：回到瀏覽器裡那一頁（桌面版沒有開始服務，這裡什麼都不做）
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = &_event {
                web::focus(web_focus::Trigger::Reopen);
            }
        });
}
