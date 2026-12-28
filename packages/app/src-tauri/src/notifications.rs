//! System notifications for agent updates. `src/karm/notifications.ts` decides
//! what and when; this uses the notification plugin to show it on the desktop.

use tauri::AppHandle;
use tauri_plugin_notification::{NotificationExt, PermissionState};

fn state_name(state: PermissionState) -> &'static str {
  match state {
    PermissionState::Granted => "granted",
    PermissionState::Denied => "denied",
    PermissionState::Prompt | PermissionState::PromptWithRationale => "default",
  }
}

#[tauri::command]
pub fn notification_permission(app: AppHandle) -> String {
  app
    .notification()
    .permission_state()
    .map(state_name)
    .unwrap_or("default")
    .to_string()
}

#[tauri::command]
pub fn notification_request_permission(app: AppHandle) -> String {
  app
    .notification()
    .request_permission()
    .map(state_name)
    .unwrap_or("denied")
    .to_string()
}

#[tauri::command]
pub fn notify_user(app: AppHandle, title: String, body: Option<String>) -> Result<(), String> {
  let mut builder = app.notification().builder().title(title);
  if let Some(body) = body.filter(|text| !text.is_empty()) {
    builder = builder.body(body);
  }
  builder.show().map_err(|err| err.to_string())
}
