use std::sync::Mutex;

use tauri::Manager;
#[cfg(desktop)]
use tauri_plugin_shell::{
  process::{CommandChild, CommandEvent},
  ShellExt,
};

/// The bundled home node (`karm-home-node` sidecar), kept so it can be stopped
/// when the app quits.
#[cfg(desktop)]
struct HomeNode(Mutex<Option<CommandChild>>);

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  let builder = tauri::Builder::default()
    .plugin(tauri_plugin_shell::init())
    .plugin(
      tauri_plugin_log::Builder::default()
        .level(log::LevelFilter::Info)
        .build(),
    );

  #[cfg(desktop)]
  let builder = builder.manage(HomeNode(Mutex::new(None)));

  builder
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
        let state = _app.state::<HomeNode>();
        let child = state.0.lock().unwrap().take();
        if let Some(child) = child {
          let _ = child.kill();
        }
      }
    });
}

/// Start the home node with its config in the app's data folder. On first run
/// the home node creates that config itself (new key, default relays, no
/// paired devices).
#[cfg(desktop)]
fn start_home_node(app: &tauri::AppHandle) -> Result<(), Box<dyn std::error::Error>> {
  let config = app.path().app_data_dir()?.join("home-node.json");
  let (mut events, child) = app
    .shell()
    .sidecar("karm-home-node")?
    .arg(config.to_string_lossy().to_string())
    .spawn()?;
  *app.state::<HomeNode>().0.lock().unwrap() = Some(child);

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
