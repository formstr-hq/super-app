#[cfg(desktop)]
mod notifications;
#[cfg(desktop)]
mod playing;
#[cfg(desktop)]
mod saving;
#[cfg(desktop)]
mod updates;

use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use serde::Serialize;
use tauri::Manager;
#[cfg(desktop)]
use tauri_plugin_shell::{
  process::{CommandChild, CommandEvent},
  ShellExt,
};

/// Where the app's own home node listens, and the token its API needs. The
/// token is made fresh at every launch and only handed to the app's window.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct HomeNodeInfo {
  admin_url: String,
  admin_token: String,
  local_relay: String,
}

/// The bundled home node (`karm-home-node` sidecar), kept so it can be stopped
/// when the app quits.
#[cfg(desktop)]
struct HomeNode {
  child: Mutex<Option<CommandChild>>,
  info: HomeNodeInfo,
  /** Set when the app is quitting, so the node isn't restarted. */
  exiting: AtomicBool,
  restarts: AtomicU32,
  /** Whether the node's process is alive right now. */
  running: AtomicBool,
}

/// Give up restarting a home node that keeps dying, rather than spin.
#[cfg(desktop)]
const MAX_RESTARTS: u32 = 20;

const ADMIN_PORT: u16 = 4577;
const RELAY_PORT: u16 = 4578;

fn new_token() -> String {
  let mut bytes = [0u8; 24];
  getrandom::fill(&mut bytes).expect("no system randomness");
  bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Called by the app's window to find and talk to its home node.
#[tauri::command]
fn home_node_info(app: tauri::AppHandle) -> Option<HomeNodeInfo> {
  #[cfg(desktop)]
  {
    return app.try_state::<HomeNode>().map(|s| s.info.clone());
  }
  #[cfg(not(desktop))]
  {
    let _ = app;
    None
  }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  let builder = tauri::Builder::default();
  // Conversation mode. The window only shows Karm itself, which opens the microphone
  // when the person taps its button; macOS and Windows still ask them first.
  #[cfg(desktop)]
  let builder = builder.on_permission_request(|_, kind| match kind {
    tauri::webview::PermissionKind::Microphone => tauri::webview::PermissionResponse::Allow,
    _ => tauri::webview::PermissionResponse::Default,
  });
  #[cfg(desktop)]
  let builder = builder
    .plugin(tauri_plugin_updater::Builder::new().build())
    .plugin(tauri_plugin_notification::init())
    .manage(updates::Updates::default())
    .manage(saving::Saving::default())
    .manage(playing::Playing::default())
    .invoke_handler(tauri::generate_handler![
      home_node_info,
      updates::update_info,
      updates::update_check,
      updates::update_prepare,
      updates::update_apply,
      notifications::notification_permission,
      notifications::notification_request_permission,
      notifications::notify_user,
      notifications::dismiss_notification,
      saving::save_begin,
      saving::save_write,
      saving::save_finish,
      saving::save_cancel,
      playing::play_begin,
      playing::play_answer,
      playing::play_at,
      playing::play_end
    ]);
  #[cfg(not(desktop))]
  let builder = builder.invoke_handler(tauri::generate_handler![home_node_info]);
  builder
    .plugin(tauri_plugin_shell::init())
    .plugin(
      tauri_plugin_log::Builder::default()
        .level(log::LevelFilter::Info)
        .build(),
    )
    .setup(|app| {
      #[cfg(desktop)]
      notifications::setup(app.handle());
      #[cfg(target_os = "linux")]
      allow_microphone(app.handle());
      #[cfg(desktop)]
      if let Err(err) = start_home_node(app.handle()) {
        // The app is still useful without it; the setup screen will say so.
        log::error!("could not start the home node: {err}");
      }
      Ok(())
    })
    .build(tauri::generate_context!())
    .expect("error while building Karm")
    .run(|_app, _event| {
      #[cfg(desktop)]
      if let tauri::RunEvent::Exit = _event {
        if let Some(state) = _app.try_state::<HomeNode>() {
          state.exiting.store(true, Ordering::SeqCst);
          if let Some(child) = state.child.lock().unwrap().take() {
            let _ = child.kill();
          }
        }
      }
    });
}

/// WebKitGTK has no microphone for web pages unless it's turned on.
#[cfg(target_os = "linux")]
fn allow_microphone(app: &tauri::AppHandle) {
  let Some(window) = app.get_webview_window("main") else { return };
  let done = window.with_webview(|webview| {
    use webkit2gtk::{SettingsExt, WebViewExt};
    if let Some(settings) = webview.inner().settings() {
      settings.set_enable_media_stream(true);
    }
  });
  if let Err(err) = done {
    log::warn!("conversation mode won't work: {err}");
  }
}

/// Start the home node with its config in the app's data folder. On first run
/// the home node creates that config itself (new key, default relays, no
/// paired devices). It gets a fresh admin token and the path of the bundled
/// Claude Code (`karm-claude`, next to the app's executable). If it ever exits
/// while the app is running, it's restarted.
#[cfg(desktop)]
fn start_home_node(app: &tauri::AppHandle) -> Result<(), Box<dyn std::error::Error>> {
  app.manage(HomeNode {
    child: Mutex::new(None),
    info: HomeNodeInfo {
      admin_url: format!("http://127.0.0.1:{ADMIN_PORT}"),
      admin_token: new_token(),
      local_relay: format!("ws://127.0.0.1:{RELAY_PORT}"),
    },
    exiting: AtomicBool::new(false),
    restarts: AtomicU32::new(0),
    running: AtomicBool::new(false),
  });
  spawn_home_node(app.clone())
}

#[cfg(desktop)]
fn spawn_home_node(app: tauri::AppHandle) -> Result<(), Box<dyn std::error::Error>> {
  let state = app.state::<HomeNode>();
  let config = app.path().app_data_dir()?.join("home-node.json");
  let claude = std::env::current_exe()?
    .parent()
    .map(|dir| dir.join(if cfg!(windows) { "karm-claude.exe" } else { "karm-claude" }))
    .filter(|p| p.exists());

  let mut command = app
    .shell()
    .sidecar("karm-home-node")?
    .arg(config.to_string_lossy().to_string())
    .env("HOME_NODE_ADMIN_TOKEN", &state.info.admin_token)
    // Tells the node it's inside the app: it stops when the app goes away.
    .env("KARM_DESKTOP", "1");
  if let Some(claude) = &claude {
    command = command.env("KARM_CLAUDE_BIN", claude.to_string_lossy().to_string());
  } else {
    log::warn!("bundled Claude Code (karm-claude) not found next to the app");
  }
  let (mut events, child) = command.spawn()?;
  state.running.store(true, Ordering::SeqCst);
  *state.child.lock().unwrap() = Some(child);

  tauri::async_runtime::spawn(async move {
    while let Some(event) = events.recv().await {
      match event {
        CommandEvent::Stdout(line) => {
          log::info!("home-node: {}", String::from_utf8_lossy(&line).trim_end())
        }
        CommandEvent::Stderr(line) => {
          log::warn!("home-node: {}", String::from_utf8_lossy(&line).trim_end())
        }
        CommandEvent::Terminated(status) => {
          log::warn!("home-node exited with {:?}", status.code);
          let state = app.state::<HomeNode>();
          state.running.store(false, Ordering::SeqCst);
          if state.exiting.load(Ordering::SeqCst) {
            break;
          }
          let n = state.restarts.fetch_add(1, Ordering::SeqCst) + 1;
          if n > MAX_RESTARTS {
            log::error!("home-node keeps exiting; not restarting again");
            break;
          }
          tokio::time::sleep(Duration::from_secs(2)).await;
          if let Err(err) = spawn_home_node(app.clone()) {
            log::error!("could not restart the home node: {err}");
          }
          break;
        }
        _ => {}
      }
    }
  });
  Ok(())
}

/// Stop the home node and its agents and wait for them to go, so an installer can
/// replace their files. Closing the node's input asks it to stop by itself,
/// which also stops the agents it started; it's killed if that takes too long.
#[cfg(desktop)]
async fn stop_home_node(app: &tauri::AppHandle) {
  let Some(state) = app.try_state::<HomeNode>() else { return };
  state.exiting.store(true, Ordering::SeqCst);
  let Some(child) = state.child.lock().unwrap().take() else { return };
  let pid = child.pid().to_string();
  drop(child);
  for _ in 0..50 {
    if !state.running.load(Ordering::SeqCst) {
      return;
    }
    tokio::time::sleep(Duration::from_millis(100)).await;
  }
  log::warn!("home-node did not stop by itself; killing it");
  let _ = if cfg!(windows) {
    std::process::Command::new("taskkill").args(["/PID", &pid, "/T", "/F"]).status()
  } else {
    std::process::Command::new("kill").args(["-9", &pid]).status()
  };
}

/// Bring the home node back after `stop_home_node`, when the update wasn't installed.
#[cfg(desktop)]
fn resume_home_node(app: &tauri::AppHandle) {
  let Some(state) = app.try_state::<HomeNode>() else { return };
  state.exiting.store(false, Ordering::SeqCst);
  if let Err(err) = spawn_home_node(app.clone()) {
    log::error!("could not restart the home node: {err}");
  }
}
