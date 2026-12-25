//! Keeping the desktop app up to date. The window decides *when* (it knows the
//! person's setting, and whether anyone or any agent is busy); this does the
//! work: check the feed, download, verify the signature, install, restart.
//!
//! Only builds published from main update themselves (`KARM_UPDATES=1` when
//! compiling): a build of a branch, or `tauri dev`, must not replace itself.

use std::sync::Mutex;

use serde::Serialize;
use tauri::{
  utils::{config::BundleType, platform::bundle_type},
  AppHandle, State,
};
use tauri_plugin_updater::{Update, UpdaterExt};

/// How this copy was installed decides how much can happen by itself.
#[derive(Clone, Copy, PartialEq)]
enum Way {
  /// The app's files can be replaced while it runs (AppImage, macOS): done as
  /// soon as the update is downloaded; it takes effect at the next start.
  InPlace,
  /// The installer closes the app and opens it again (Windows setup.exe).
  Installer,
  /// The system asks for a password or permission (.deb, .rpm, .msi), so it
  /// only happens when the person asks for it.
  AsksFirst,
}

fn way() -> Option<Way> {
  if option_env!("KARM_UPDATES") != Some("1") {
    return None;
  }
  match bundle_type()? {
    BundleType::AppImage | BundleType::App | BundleType::Dmg => Some(Way::InPlace),
    BundleType::Nsis => Some(Way::Installer),
    BundleType::Deb | BundleType::Rpm | BundleType::Msi => Some(Way::AsksFirst),
    _ => None,
  }
}

#[derive(Default)]
pub struct Updates(Mutex<Option<Found>>);

#[derive(Clone)]
struct Found {
  update: Update,
  /// Downloaded and verified, waiting for its installer to run.
  bytes: Option<Vec<u8>>,
  /// Already in place; only a restart is missing.
  installed: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
  version: String,
  /// This copy can update itself.
  supported: bool,
  /// Updating asks for a password, so it waits for the person.
  asks_first: bool,
}

#[tauri::command]
pub fn update_info(app: AppHandle) -> UpdateInfo {
  UpdateInfo {
    version: app.package_info().version.to_string(),
    supported: way().is_some(),
    asks_first: way() == Some(Way::AsksFirst),
  }
}

/// Look for a newer version than the one running. Returns its number.
#[tauri::command]
pub async fn update_check(
  app: AppHandle,
  updates: State<'_, Updates>,
) -> Result<Option<String>, String> {
  if way().is_none() {
    return Ok(None);
  }
  let update = app.updater().map_err(text)?.check().await.map_err(text)?;
  let version = update.as_ref().map(|u| u.version.clone());
  let mut found = updates.0.lock().unwrap();
  match update {
    // Keep what's already downloaded if it's still the newest.
    Some(u) if found.as_ref().map(|f| &f.update.version) != Some(&u.version) => {
      *found = Some(Found { update: u, bytes: None, installed: false })
    }
    Some(_) => {}
    None => *found = None,
  }
  Ok(version)
}

/// Download the update that was found and get it as far as it can go without
/// disturbing anyone. Its signature is checked before anything is written.
#[tauri::command]
pub async fn update_prepare(updates: State<'_, Updates>) -> Result<(), String> {
  let Some(found) = updates.0.lock().unwrap().clone() else {
    return Err("There is no update to download".into());
  };
  if found.installed || found.bytes.is_some() {
    return Ok(());
  }
  log::info!("downloading Karm {}", found.update.version);
  let bytes = found.update.download(|_, _| {}, || {}).await.map_err(text)?;
  let done = if way() == Some(Way::InPlace) {
    install(found.update.clone(), bytes).await?;
    log::info!("Karm {} is installed; it starts next time", found.update.version);
    Found { installed: true, ..found }
  } else {
    Found { bytes: Some(bytes), ..found }
  };
  *updates.0.lock().unwrap() = Some(done);
  Ok(())
}

/// Finish the update and start the new version. On success this doesn't return.
#[tauri::command]
pub async fn update_apply(app: AppHandle, updates: State<'_, Updates>) -> Result<(), String> {
  update_prepare(updates.clone()).await?;
  let Some(found) = updates.0.lock().unwrap().clone() else {
    return Err("There is no update to install".into());
  };
  if let Some(bytes) = found.bytes {
    // Windows can't replace programs that are running, and its installer closes
    // this app: the home node has to be gone before it starts.
    if cfg!(windows) {
      crate::stop_home_node(&app).await;
    }
    if let Err(err) = install(found.update, bytes).await {
      if cfg!(windows) {
        crate::resume_home_node(&app);
      }
      return Err(err);
    }
  }
  log::info!("restarting into the new version");
  crate::stop_home_node(&app).await;
  app.restart();
}

/// Installing writes big files and may wait for a password prompt.
async fn install(update: Update, bytes: Vec<u8>) -> Result<(), String> {
  tauri::async_runtime::spawn_blocking(move || update.install(&bytes))
    .await
    .map_err(text)?
    .map_err(text)
}

fn text(err: impl std::fmt::Display) -> String {
  log::warn!("update: {err}");
  err.to_string()
}
