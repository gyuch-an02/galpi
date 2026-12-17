//! Galpi's window. It starts the local engine (a Python program bundled next to the app),
//! hands its address and session token to the web view, and stops it on exit.

use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use tauri::{Manager, RunEvent};
use tauri_plugin_shell::{process::CommandChild, process::CommandEvent, ShellExt};

#[derive(Clone, Serialize, Deserialize)]
struct EngineInfo {
    port: u16,
    token: String,
}

#[derive(Default)]
struct Engine {
    info: Mutex<Option<EngineInfo>>,
    error: Mutex<Option<String>>,
    child: Mutex<Option<CommandChild>>,
}

#[tauri::command]
fn engine_info(state: tauri::State<'_, Engine>) -> Option<EngineInfo> {
    state.info.lock().unwrap().clone()
}

#[tauri::command]
fn engine_error(state: tauri::State<'_, Engine>) -> Option<String> {
    state.error.lock().unwrap().clone()
}

fn start_engine(app: &tauri::AppHandle) {
    let state = app.state::<Engine>();

    // Development: point the window at an engine started by hand.
    if let (Ok(port), Ok(token)) = (std::env::var("GALPI_ENGINE_PORT"), std::env::var("GALPI_ENGINE_TOKEN")) {
        if let Ok(port) = port.parse() {
            *state.info.lock().unwrap() = Some(EngineInfo { port, token });
            return;
        }
    }

    let data_dir = app
        .path()
        .app_data_dir()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_default();
    let cmd = match app.shell().sidecar("galpi-engine") {
        Ok(c) => c.args(["--port", "0", "--data", &data_dir]),
        Err(e) => {
            *state.error.lock().unwrap() = Some(format!("엔진을 찾지 못했어요: {e}"));
            return;
        }
    };
    let (mut rx, child) = match cmd.spawn() {
        Ok(v) => v,
        Err(e) => {
            *state.error.lock().unwrap() = Some(format!("엔진을 시작하지 못했어요: {e}"));
            return;
        }
    };
    *state.child.lock().unwrap() = Some(child);

    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut buf = String::new();
        while let Some(event) = rx.recv().await {
            let st = handle.state::<Engine>();
            match event {
                CommandEvent::Stdout(bytes) => {
                    buf.push_str(&String::from_utf8_lossy(&bytes));
                    while let Some(i) = buf.find('\n') {
                        let line: String = buf.drain(..=i).collect();
                        if let Ok(info) = serde_json::from_str::<EngineInfo>(line.trim()) {
                            *st.info.lock().unwrap() = Some(info);
                        }
                    }
                }
                CommandEvent::Stderr(bytes) => {
                    eprintln!("[engine] {}", String::from_utf8_lossy(&bytes));
                }
                CommandEvent::Terminated(p) => {
                    if st.info.lock().unwrap().is_none() {
                        *st.error.lock().unwrap() = Some(format!("엔진이 시작 중에 멈췄어요 (code {:?})", p.code));
                    }
                    *st.info.lock().unwrap() = None;
                    break;
                }
                _ => {}
            }
        }
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(Engine::default())
        .invoke_handler(tauri::generate_handler![engine_info, engine_error])
        .setup(|app| {
            start_engine(app.handle());
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building Galpi");

    app.run(|handle, event| {
        if let RunEvent::Exit = event {
            if let Some(child) = handle.state::<Engine>().child.lock().unwrap().take() {
                let _ = child.kill();
            }
        }
    });
}
