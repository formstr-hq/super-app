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
  tauri::Builder::default()
    .plugin(tauri_plugin_shell::init())
    .plugin(
      tauri_plugin_log::Builder::default()
        .level(log::LevelFilter::Info)
        .build(),
    )
    .invoke_handler(tauri::generate_handler![home_node_info])
    .setup(|app| {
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
