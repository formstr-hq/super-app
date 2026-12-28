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

import type { KarmNotification } from "../ai/acp/acpClient";

import { isDesktopApp, isPhoneApp } from "./platform";

export type { KarmNotification };

export type NotificationPermissionStatus = "granted" | "denied" | "default" | "unsupported";

const ENABLED_KEY = "karm:notifications-enabled";
const SEEN_PREFIX = "karm:notifications-seen:";
const MAX_SEEN = 200;

interface KarmNotificationsPlugin {
  getPermission(): Promise<{ granted?: boolean; state?: string }>;
  requestPermission(): Promise<{ granted?: boolean; state?: string }>;
  notify(options: { title: string; body?: string; id?: string }): Promise<void>;
}

let phonePlugin: KarmNotificationsPlugin | null = null;
function phoneNotifications(): KarmNotificationsPlugin {
  phonePlugin ??= registerPlugin<KarmNotificationsPlugin>("KarmNotifications");
  return phonePlugin;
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
  if (typeof Notification === "undefined") return "unsupported";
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
  if (typeof Notification === "undefined") return "unsupported";
  try {
    return await Notification.requestPermission();
  } catch {
    return "denied";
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

function openNotification(notification: KarmNotification): void {
  for (const listener of openListeners) listener(notification);
}

// ── showing them ───────────────────────────────────────────────────────────

async function showSystemNotification(notification: KarmNotification): Promise<void> {
  const title = notification.title.slice(0, 120);
  const body = (notification.body ?? "").slice(0, 1000);

  if (isPhoneApp()) {
    try {
      let permission = await notificationPermission();
      if (permission === "default") permission = await requestNotificationPermission();
      if (permission === "granted")
        await phoneNotifications().notify({ title, body, id: notification.id });
    } catch {
      /* the in-app toast still showed */
    }
    return;
  }

  if (isDesktopApp()) {
    try {
      let permission = await notificationPermission();
      if (permission === "default") permission = await requestNotificationPermission();
      if (permission === "granted") await invoke("notify_user", { title, body });
    } catch {
      /* the in-app toast still showed */
    }
    return;
  }

  if (typeof Notification === "undefined") return;
  try {
    if (Notification.permission !== "granted") return;
    const popup = new Notification(title, { body, tag: notification.id });
    popup.onclick = () => {
      window.focus();
      openNotification(notification);
      popup.close();
    };
  } catch {
    /* some browsers only allow notifications from a service worker */
  }
}

export interface DeliverOptions {
  /** The person is looking at this notification's conversation right now. */
  viewing?: boolean;
}

/** Show one notification as a toast and/or system notification, as suits this device. */
export async function deliverNotification(
  notification: KarmNotification,
  opts: DeliverOptions = {},
): Promise<void> {
  if (!readNotificationsEnabled()) return;
  const viewing = !!opts.viewing;
  if ((notification.kind === "turn_done" || notification.kind === "permission") && viewing) return;

  const visible = typeof document === "undefined" || document.visibilityState !== "hidden";
  if (visible) emitToast(notification);
  if (!visible || !viewing) await showSystemNotification(notification);
}
