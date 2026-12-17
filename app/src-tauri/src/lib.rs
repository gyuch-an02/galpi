//! Galpi's window. It starts the local engine (a Python program bundled next to the app),
//! hands its address and session token to the web view, and stops it on exit.
//! It can also keep running in the tray after its window is closed, so reading reminders arrive.

use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Emitter, Manager, RunEvent, WindowEvent};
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
    quitting: Mutex<bool>,
    restarts: Mutex<Vec<std::time::Instant>>,
}

#[tauri::command]
fn engine_info(state: tauri::State<'_, Engine>) -> Option<EngineInfo> {
    state.info.lock().unwrap().clone()
}

#[tauri::command]
fn engine_error(state: tauri::State<'_, Engine>) -> Option<String> {
    state.error.lock().unwrap().clone()
}

/// Whether closing the window keeps Galpi running in the tray (so reminders can arrive).
#[derive(Default)]
struct Background(Mutex<bool>);

#[tauri::command]
fn set_background(on: bool, state: tauri::State<'_, Background>) {
    *state.0.lock().unwrap() = on;
}

/// Started by Windows at sign-in: stay in the tray until the user opens the window.
fn started_hidden() -> bool {
    std::env::args().any(|a| a == "--hidden")
}

fn show_main(app: &tauri::AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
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
                    let was_running = st.info.lock().unwrap().take().is_some();
                    *st.child.lock().unwrap() = None;
                    if *st.quitting.lock().unwrap() {
                        break;
                    }
                    // The engine stopped while the app is open: start it again, at most three times a minute.
                    let now = std::time::Instant::now();
                    let allowed = {
                        let mut r = st.restarts.lock().unwrap();
                        r.retain(|t| now.duration_since(*t).as_secs() < 60);
                        r.push(now);
                        r.len() <= 3
                    };
                    if was_running && allowed {
                        eprintln!("[engine] stopped (code {:?}); starting it again", p.code);
                        let h = handle.clone();
                        tauri::async_runtime::spawn(async move {
                            tokio_sleep().await;
                            start_engine(&h);
                        });
                    } else {
                        *st.error.lock().unwrap() = Some(format!("엔진이 멈췄어요 (code {:?})", p.code));
                    }
                    break;
                }
                _ => {}
            }
        }
    });
}

async fn tokio_sleep() {
    std::thread::sleep(std::time::Duration::from_millis(600));
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        // a second launch (from the Start menu, say) brings up the running Galpi instead
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show_main(app)))
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_notification::init())
        // "start at sign-in" adds Galpi to the user's Run list; it starts in the tray
        .plugin(tauri_plugin_autostart::Builder::new().app_name("Galpi").arg("--hidden").build())
        .manage(Engine::default())
        .manage(Background::default())
        .invoke_handler(tauri::generate_handler![engine_info, engine_error, set_background])
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                let keep = *window.app_handle().state::<Background>().0.lock().unwrap();
                if keep {
                    api.prevent_close();
                    let _ = window.hide();
                    // the page tells the user once where Galpi went
                    let _ = window.emit("galpi://to-tray", ());
                }
            }
        })
        .setup(|app| {
            start_engine(app.handle());
            let open = MenuItem::with_id(app, "open", "갈피 열기", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "갈피 종료", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&open, &quit])?;
            let mut tray = TrayIconBuilder::with_id("galpi").tooltip("갈피").menu(&menu).show_menu_on_left_click(false);
            if let Some(icon) = app.default_window_icon() {
                tray = tray.icon(icon.clone());
            }
            tray.on_menu_event(|app, event| match event.id.as_ref() {
                "open" => show_main(app),
                "quit" => app.exit(0),
                _ => {}
            })
            .on_tray_icon_event(|tray, event| {
                if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                    show_main(tray.app_handle());
                }
            })
            .build(app)?;
            // the window starts hidden; it is shown unless Windows started Galpi quietly at sign-in
            if !started_hidden() {
                show_main(app.handle());
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building Galpi");

    app.run(|handle, event| {
        if let RunEvent::ExitRequested { .. } | RunEvent::Exit = event {
            let st = handle.state::<Engine>();
            *st.quitting.lock().unwrap() = true;
            let child = st.child.lock().unwrap().take();
            if let Some(child) = child {
                let _ = child.kill();
            }
        }
    });
}
