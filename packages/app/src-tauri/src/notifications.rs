//! System notifications for agent updates. `src/karm/notifications.ts` decides
//! what and when; this uses the notification plugin to show, dismiss and
//! handle clicks on it.

use tauri::{AppHandle, Emitter};
use tauri_plugin_notification::{NotificationExt, PermissionState};

fn state_name(state: PermissionState) -> &'static str {
  match state {
    PermissionState::Granted => "granted",
    PermissionState::Denied => "denied",
    PermissionState::Prompt | PermissionState::PromptWithRationale => "default",
  }
}

/// Register the click handler once the notification plugin is ready.
pub fn setup(app: &AppHandle) {
  let handle = app.clone();
  let _ = app.notification().on_action(move |action| {
    if action.action_id() != "tap" {
      return;
    }
    let Some(notification) = action.notification() else {
      return;
    };
    let extra = notification.extra();
    let session_id = extra
      .get("sessionId")
      .and_then(|value| value.as_str())
      .unwrap_or_default();
    let agent = extra.get("agent").and_then(|value| value.as_str());
    let path = extra.get("path").and_then(|value| value.as_str());
    if session_id.is_empty() && agent.is_none() && path.is_none() {
      return;
    }
    let payload = serde_json::json!({
      "sessionId": session_id,
      "agent": agent,
      "path": path,
    });
    let _ = handle.emit("karm:notification-clicked", payload);
  });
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
pub fn notify_user(
  app: AppHandle,
  title: String,
  body: Option<String>,
  id: Option<i32>,
  session_id: Option<String>,
  agent: Option<String>,
  path: Option<String>,
) -> Result<(), String> {
  let mut builder = app.notification().builder().title(title);
  if let Some(body) = body.filter(|text| !text.is_empty()) {
    builder = builder.body(body);
  }
  if let Some(id) = id {
    builder = builder.id(id);
  }
  if let Some(session_id) = session_id.filter(|text| !text.is_empty()) {
    builder = builder.extra("sessionId", session_id);
  }
  if let Some(agent) = agent.filter(|text| !text.is_empty()) {
    builder = builder.extra("agent", agent);
  }
  if let Some(path) = path.filter(|text| !text.is_empty()) {
    builder = builder.extra("path", path);
  }
  builder.show().map_err(|err| err.to_string())
}

#[tauri::command]
pub fn dismiss_notification(app: AppHandle, id: i32) -> Result<(), String> {
  app
    .notification()
    .remove_active(vec![id])
    .map_err(|err| err.to_string())
}
