/**
 * Notifications from the agent on this computer, on this device.
 *
 * The home node sends each notification to every connected device (and keeps
 * recent ones for those that were away). Here they become an in-app toast
 * and, when the device allows it, a system notification: the browser's
 * Notification API, Tauri on the desktop, and a Capacitor plugin on Android.
 * All devices are notified for now; a local switch can turn them off here.
 */
import { registerPlugin } from "@capacitor/core";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

import type { KarmNotification } from "../ai/acp/acpClient";

import { savedHomeNode } from "./homeNodeLink";
import { isDesktopApp, isPhoneApp } from "./platform";

export type { KarmNotification };

export type NotificationPermissionStatus = "granted" | "denied" | "default" | "unsupported";

const ENABLED_KEY = "karm:notifications-enabled";
const BACKGROUND_KEY = "karm:notifications-background-enabled";
const SEEN_PREFIX = "karm:notifications-seen:";
const MAX_SEEN = 200;

interface KarmNotificationsPlugin {
  getPermission(): Promise<{ granted?: boolean; state?: string }>;
  requestPermission(): Promise<{ granted?: boolean; state?: string }>;
  notify(options: {
    title: string;
    body?: string;
    id?: number;
    sessionId?: string;
    agent?: string;
  }): Promise<void>;
  dismiss?(options: { id?: number }): Promise<void>;
  setBackground?(options: { active: boolean }): Promise<{ active?: boolean }>;
  setListening?(options: { active: boolean }): Promise<{ active?: boolean }>;
  addListener?(
    eventName: "notificationTap" | "listeningTurnedOff",
    listener: (data: { sessionId?: string; agent?: string }) => void,
  ): Promise<{ remove(): Promise<void> }>;
}

let phonePlugin: KarmNotificationsPlugin | null = null;
function phoneNotifications(): KarmNotificationsPlugin {
  phonePlugin ??= registerPlugin<KarmNotificationsPlugin>("KarmNotifications");
  return phonePlugin;
}

/** The same 32-bit id Android's String.hashCode() makes, for system notifications. */
function notificationNumber(id: string): number {
  let hash = 0;
  for (let i = 0; i < id.length; i++) hash = (Math.imul(31, hash) + id.charCodeAt(i)) | 0;
  return hash;
}

/** The browser API we can use here; Chrome on Android needs a service worker instead. */
function webNotificationsSupported(): boolean {
  if (typeof Notification === "undefined") return false;
  if (typeof navigator !== "undefined" && /Android/i.test(navigator.userAgent)) return false;
  return true;
}

function nativeStatus(result: { granted?: boolean; state?: string } | undefined) {
  if (result?.granted || result?.state === "granted") return "granted";
  if (result?.state === "denied") return "denied";
  return "default";
}

function desktopStatus(state: unknown): NotificationPermissionStatus {
  if (state === "granted" || state === "denied" || state === "default") return state;
  return "default";
}

// ── settings on this device ────────────────────────────────────────────────

export function readNotificationsEnabled(): boolean {
  try {
    return localStorage.getItem(ENABLED_KEY) !== "false";
  } catch {
    return true;
  }
}

export function setNotificationsEnabled(on: boolean): void {
  try {
    localStorage.setItem(ENABLED_KEY, String(on));
  } catch {
    /* storage unavailable: lasts for this run only */
  }
}

/** The separate background-service switch on Android (on unless turned off). */
export function readBackgroundNotificationsEnabled(): boolean {
  try {
    return localStorage.getItem(BACKGROUND_KEY) !== "false";
  } catch {
    return true;
  }
}

export function setBackgroundNotificationsEnabled(on: boolean): void {
  try {
    localStorage.setItem(BACKGROUND_KEY, String(on));
  } catch {
    /* storage unavailable: lasts for this run only */
  }
}

let backgroundWatching = false;
let backgroundRequest = 0;

/** True while the phone app's foreground service keeps the connection open in the background. */
export function backgroundWatchingActive(): boolean {
  return backgroundWatching;
}

/** Start or stop the Android background connection to match this device's settings. */
export async function setBackgroundWatching(active: boolean): Promise<void> {
  const request = ++backgroundRequest;
  if (!isPhoneApp()) {
    backgroundWatching = false;
    return;
  }
  let wanted = active;
  // Without notification permission nothing could be shown; don't wake the phone for nothing.
  if (wanted && (await notificationPermission()) !== "granted") wanted = false;
  if (request !== backgroundRequest) return;
  backgroundWatching = wanted;
  try {
    const result = await phoneNotifications().setBackground?.({ active: wanted });
    if (request === backgroundRequest && result && typeof result.active === "boolean")
      backgroundWatching = result.active;
  } catch {
    if (request === backgroundRequest) backgroundWatching = false;
  }
}

/** Keep the phone foreground service in step with the saved computer and both switches. */
export function syncBackgroundWatching(): void {
  void setBackgroundWatching(
    !!savedHomeNode() && readNotificationsEnabled() && readBackgroundNotificationsEnabled(),
  );
}

/**
 * Android only lets the microphone work out of sight while a service says so in a
 * notification. It has to start while Karm is on the screen.
 */
export async function keepListening(active: boolean): Promise<void> {
  if (!isPhoneApp()) return;
  try {
    await phoneNotifications().setListening?.({ active });
  } catch {
    /* an older phone build: it only listens while Karm is on the screen */
  }
}

/** "Turn off" in that notification. */
export function watchListeningTurnedOff(listener: () => void): () => void {
  if (!isPhoneApp()) return () => {};
  const handle = phoneNotifications().addListener?.("listeningTurnedOff", listener);
  handle?.catch(() => {});
  return () => void handle?.then((h) => h.remove()).catch(() => {});
}

export async function notificationPermission(): Promise<NotificationPermissionStatus> {
  if (isPhoneApp()) {
    try {
      return nativeStatus(await phoneNotifications().getPermission());
    } catch {
      return "unsupported";
    }
  }
  if (isDesktopApp()) {
    try {
      return desktopStatus(await invoke<unknown>("notification_permission"));
    } catch {
      return "unsupported";
    }
  }
  if (!webNotificationsSupported()) return "unsupported";
  return Notification.permission;
}

export async function requestNotificationPermission(): Promise<NotificationPermissionStatus> {
  if (isPhoneApp()) {
    try {
      return nativeStatus(await phoneNotifications().requestPermission());
    } catch {
      return "denied";
    }
  }
  if (isDesktopApp()) {
    try {
      return desktopStatus(await invoke<unknown>("notification_request_permission"));
    } catch {
      return "denied";
    }
  }
  if (!webNotificationsSupported()) return "unsupported";
  try {
    return await Notification.requestPermission();
  } catch {
    return "denied";
  }
}

/** Browsers only ask from a tap; call this from one (e.g. pressing Send). */
export function askForNotificationsOnGesture(): void {
  if (isPhoneApp() || isDesktopApp() || !readNotificationsEnabled()) return;
  if (!webNotificationsSupported() || Notification.permission !== "default") return;
  try {
    void Notification.requestPermission().catch(() => {});
  } catch {
    /* the Allow button in Settings still works */
  }
}

// ── which notifications this device has already seen ───────────────────────

interface SeenRecord {
  ready: boolean;
  ids: string[];
}

function readSeen(node: string): SeenRecord | null {
  try {
    const raw = JSON.parse(localStorage.getItem(SEEN_PREFIX + node) ?? "null") as unknown;
    if (!raw || typeof raw !== "object") return null;
    const r = raw as { ready?: unknown; ids?: unknown };
    return {
      ready: r.ready === true,
      ids: Array.isArray(r.ids) ? r.ids.filter((x): x is string => typeof x === "string") : [],
    };
  } catch {
    return null;
  }
}

function writeSeen(node: string, record: SeenRecord): void {
  const ids = record.ids.slice(-MAX_SEEN);
  try {
    localStorage.setItem(SEEN_PREFIX + node, JSON.stringify({ ready: record.ready, ids }));
  } catch {
    /* storage unavailable: at worst a missed notification shows again */
  }
}

/** Has this device seen the notification already? */
export function hasSeenNotification(node: string, id: string): boolean {
  return !!readSeen(node)?.ids.includes(id);
}

export function seenNotificationIds(node: string): Set<string> {
  return new Set(readSeen(node)?.ids ?? []);
}

/** Remember one notification (for a live one that arrived on this connection). */
export function rememberNotification(node: string, id: string): void {
  const record = readSeen(node) ?? { ready: false, ids: [] };
  if (!record.ids.includes(id)) record.ids.push(id);
  writeSeen(node, record);
}

/**
 * The first list from a computer marks what was already there as old, so a
 * newly paired device doesn't replay notifications from before it existed.
 */
export function initializeNotificationSeen(node: string, ids: string[]): void {
  const existing = readSeen(node)?.ids ?? [];
  const all = [...new Set([...existing, ...ids])];
  writeSeen(node, { ready: true, ids: all });
}

/** True once this device has taken its first baseline list from this computer. */
export function notificationsReady(node: string): boolean {
  return readSeen(node)?.ready === true;
}

// ── in-app toasts and clicks ───────────────────────────────────────────────

type NotificationListener = (notification: KarmNotification) => void;
const toastListeners = new Set<NotificationListener>();
const openListeners = new Set<NotificationListener>();

export function subscribeNotificationToasts(listener: NotificationListener): () => void {
  toastListeners.add(listener);
  return () => toastListeners.delete(listener);
}

export function subscribeOpenNotification(listener: NotificationListener): () => void {
  openListeners.add(listener);
  return () => openListeners.delete(listener);
}

function emitToast(notification: KarmNotification): void {
  for (const listener of toastListeners) listener(notification);
}

export function openNotification(notification: KarmNotification): void {
  for (const listener of openListeners) listener(notification);
}

/** Opens the conversation when a native system notification is tapped. */
export async function watchNotificationTaps(
  listener: (notification: Partial<KarmNotification>) => void,
): Promise<() => void> {
  const stops: Array<() => void> = [];
  if (isPhoneApp()) {
    try {
      const handle = await phoneNotifications().addListener?.("notificationTap", (data) =>
        listener({ sessionId: data.sessionId, agent: data.agent }),
      );
      if (handle) stops.push(() => void handle.remove());
    } catch {
      /* an older phone build cannot report taps */
    }
  }
  if (isDesktopApp()) {
    try {
      const unlisten = await listen<{ sessionId?: string; agent?: string }>(
        "karm:notification-clicked",
        (event) => listener(event.payload ?? {}),
      );
      stops.push(unlisten);
    } catch {
      /* not in a Tauri window */
    }
  }
  return () => {
    for (const stop of stops) stop();
  };
}

// ── showing them ───────────────────────────────────────────────────────────

const activePopups = new Map<string, Notification>();

/** Close a system notification again, e.g. an approval answered on another device. */
export function dismissNotification(id: string): void {
  if (!id) return;
  if (isPhoneApp()) {
    try {
      void phoneNotifications().dismiss?.({ id: notificationNumber(id) });
    } catch {
      /* older phone build */
    }
    return;
  }
  if (isDesktopApp()) {
    try {
      void invoke("dismiss_notification", { id: notificationNumber(id) });
    } catch {
      /* older desktop build */
    }
    return;
  }
  try {
    activePopups.get(id)?.close();
  } catch {
    /* already gone */
  }
  activePopups.delete(id);
}

async function showSystemNotification(notification: KarmNotification): Promise<void> {
  const title = notification.title.slice(0, 120);
  const body = (notification.body ?? "").slice(0, 1000);
  const id = notificationNumber(notification.id);

  if (isPhoneApp()) {
    try {
      let permission = await notificationPermission();
      if (permission === "default") permission = await requestNotificationPermission();
      if (permission === "granted") {
        syncBackgroundWatching();
        await phoneNotifications().notify({
          title,
          body,
          id,
          ...(notification.sessionId ? { sessionId: notification.sessionId } : {}),
          ...(notification.agent ? { agent: notification.agent } : {}),
        });
      }
    } catch {
      /* the in-app toast still showed */
    }
    return;
  }

  if (isDesktopApp()) {
    try {
      let permission = await notificationPermission();
      if (permission === "default") permission = await requestNotificationPermission();
      if (permission === "granted")
        await invoke("notify_user", {
          title,
          body,
          id,
          ...(notification.sessionId ? { sessionId: notification.sessionId } : {}),
          ...(notification.agent ? { agent: notification.agent } : {}),
        });
    } catch {
      /* the in-app toast still showed */
    }
    return;
  }

  if (!webNotificationsSupported()) return;
  try {
    if (Notification.permission !== "granted") return;
    const popup = new Notification(title, { body, tag: notification.id });
    activePopups.set(notification.id, popup);
    popup.onclick = () => {
      window.focus();
      openNotification(notification);
      popup.close();
    };
    popup.onclose = () => activePopups.delete(notification.id);
  } catch {
    /* some browsers only allow notifications from a service worker */
  }
}

export interface DeliverOptions {
  /** The person is looking at this notification's conversation right now. */
  viewing?: boolean;
  /** Another tab already sent the system notification for this one. */
  allowSystem?: boolean;
  /** For catch-up: show one toast if visible, else one system notification; never both. */
  hideSystemWhenVisible?: boolean;
}

/** Show one notification as a toast and/or system notification, as suits this device. */
export async function deliverNotification(
  notification: KarmNotification,
  opts: DeliverOptions = {},
): Promise<void> {
  if (!readNotificationsEnabled()) return;
  const viewing = !!opts.viewing;
  if (
    (notification.kind === "turn_done" ||
      notification.kind === "permission" ||
      notification.kind === "question") &&
    viewing
  )
    return;

  const visible = typeof document === "undefined" || document.visibilityState !== "hidden";
  if (visible) emitToast(notification);
  const systemAllowed = opts.allowSystem !== false;
  const showSystem = systemAllowed && (!visible || (!viewing && !opts.hideSystemWhenVisible));
  if (showSystem) await showSystemNotification(notification);
}
