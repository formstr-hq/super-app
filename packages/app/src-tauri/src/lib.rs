use std::sync::Mutex;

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
}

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
/// Claude Code (`karm-claude`, next to the app's executable).
#[cfg(desktop)]
fn start_home_node(app: &tauri::AppHandle) -> Result<(), Box<dyn std::error::Error>> {
  let config = app.path().app_data_dir()?.join("home-node.json");
  let token = new_token();
  let claude = std::env::current_exe()?
    .parent()
    .map(|dir| dir.join(if cfg!(windows) { "karm-claude.exe" } else { "karm-claude" }))
    .filter(|p| p.exists());

  let mut command = app
    .shell()
    .sidecar("karm-home-node")?
    .arg(config.to_string_lossy().to_string())
    .env("HOME_NODE_ADMIN_TOKEN", &token);
  if let Some(claude) = &claude {
    command = command.env("KARM_CLAUDE_BIN", claude.to_string_lossy().to_string());
  } else {
    log::warn!("bundled Claude Code (karm-claude) not found next to the app");
  }
  let (mut events, child) = command.spawn()?;

  app.manage(HomeNode {
    child: Mutex::new(Some(child)),
    info: HomeNodeInfo {
      admin_url: format!("http://127.0.0.1:{ADMIN_PORT}"),
      admin_token: token,
      local_relay: format!("ws://127.0.0.1:{RELAY_PORT}"),
    },
  });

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
          break;
        }
        _ => {}
      }
    }
  });
  Ok(())
}
