//! Saving downloaded files in the person's Downloads folder, piece by piece.
//! Only new files are made: nothing that's there is ever written over.

use std::collections::HashMap;
use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use base64::{engine::general_purpose::STANDARD, Engine};
use tauri::{Manager, State};

struct Open {
  file: File,
  part: PathBuf,
  folder: PathBuf,
  name: String,
}

#[derive(Default)]
pub struct Saving(Mutex<HashMap<String, Open>>);

/// The name comes from another computer: only ever a plain file name here.
fn safe_name(name: &str) -> String {
  let clean: String = name
    .chars()
    .map(|c| if c.is_control() || "/\\:*?\"<>|".contains(c) { '_' } else { c })
    .collect();
  let clean = clean.trim_matches(|c: char| c == '.' || c.is_whitespace());
  let mut short = String::new();
  let (stem, ext) = split(clean);
  for c in stem.chars() {
    if short.len() + ext.len() + c.len_utf8() > 180 {
      break;
    }
    short.push(c);
  }
  let reserved = ["con", "prn", "aux", "nul"].contains(&stem.to_lowercase().as_str())
    || (stem.len() == 4
      && (stem.to_lowercase().starts_with("com") || stem.to_lowercase().starts_with("lpt")));
  match (short.is_empty(), reserved) {
    (true, _) => "download".into(),
    (_, true) => format!("_{short}{ext}"),
    _ => format!("{short}{ext}"),
  }
}

/// "photo.jpg" → ("photo", ".jpg")
fn split(name: &str) -> (&str, &str) {
  match name.rfind('.') {
    Some(at) if at > 0 && name.len() - at <= 16 => name.split_at(at),
    _ => (name, ""),
  }
}

/// Take the first free name: "photo.jpg", "photo (1).jpg", …
fn claim(folder: &Path, name: &str) -> Result<PathBuf, String> {
  let (stem, ext) = split(name);
  for n in 0..1000 {
    let path = folder.join(if n == 0 { name.into() } else { format!("{stem} ({n}){ext}") });
    match OpenOptions::new().write(true).create_new(true).open(&path) {
      Ok(_) => return Ok(path),
      Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
      Err(e) => return Err(format!("Can't save in {}: {e}", folder.display())),
    }
  }
  Err("There are too many files with this name in Downloads.".into())
}

#[tauri::command]
pub fn save_begin(
  app: tauri::AppHandle,
  saving: State<'_, Saving>,
  name: String,
) -> Result<String, String> {
  let folder = app
    .path()
    .download_dir()
    .or_else(|_| app.path().home_dir())
    .map_err(|e| e.to_string())?;
  fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
  let id = crate::new_token();
  let part = folder.join(format!(".karm-{}.part", &id[..12]));
  let file = OpenOptions::new()
    .write(true)
    .create_new(true)
    .open(&part)
    .map_err(|e| format!("Can't save in {}: {e}", folder.display()))?;
  let open = Open { file, part, folder, name: safe_name(&name) };
  saving.0.lock().unwrap().insert(id.clone(), open);
  Ok(id)
}

#[tauri::command(async)]
pub fn save_write(saving: State<'_, Saving>, id: String, data: String) -> Result<(), String> {
  let bytes = STANDARD.decode(data).map_err(|e| e.to_string())?;
  let mut all = saving.0.lock().unwrap();
  let open = all.get_mut(&id).ok_or("This download was stopped.")?;
  open.file.write_all(&bytes).map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn save_finish(saving: State<'_, Saving>, id: String) -> Result<String, String> {
  let open = saving.0.lock().unwrap().remove(&id).ok_or("This download was stopped.")?;
  let done = open.file.sync_all().map_err(|e| e.to_string()).and_then(|_| {
    drop(open.file);
    let path = claim(&open.folder, &open.name)?;
    fs::rename(&open.part, &path).map_err(|e| {
      let _ = fs::remove_file(&path);
      e.to_string()
    })?;
    Ok(path.to_string_lossy().to_string())
  });
  if done.is_err() {
    let _ = fs::remove_file(&open.part);
  }
  done
}

#[tauri::command(async)]
pub fn save_cancel(saving: State<'_, Saving>, id: String) {
  if let Some(open) = saving.0.lock().unwrap().remove(&id) {
    drop(open.file);
    let _ = fs::remove_file(&open.part);
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn names_stay_in_the_folder() {
    assert_eq!(safe_name("cv.pdf"), "cv.pdf");
    assert_eq!(safe_name("../../.bashrc"), "_.._.bashrc");
    assert_eq!(safe_name(".bashrc"), "bashrc");
    assert_eq!(safe_name("a\\b:c.txt"), "a_b_c.txt");
    assert_eq!(safe_name(".."), "download");
    assert_eq!(safe_name("NUL.txt"), "_NUL.txt");
    assert!(safe_name(&format!("{}.jpg", "é".repeat(300))).len() <= 180);
  }

  #[test]
  fn never_takes_a_name_in_use() {
    let dir = std::env::temp_dir().join(format!("karm-saving-{}", std::process::id()));
    fs::create_dir_all(&dir).unwrap();
    fs::write(dir.join("a.txt"), "mine").unwrap();
    assert_eq!(claim(&dir, "a.txt").unwrap(), dir.join("a (1).txt"));
    assert_eq!(claim(&dir, "a.txt").unwrap(), dir.join("a (2).txt"));
    assert_eq!(fs::read_to_string(dir.join("a.txt")).unwrap(), "mine");
    fs::remove_dir_all(&dir).unwrap();
  }
}
