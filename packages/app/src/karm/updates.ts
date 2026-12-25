/**
 * Keeps the desktop and phone apps up to date by themselves: look for a new
 * version, download it, and switch to it at a moment that disturbs nobody.
 * The native side does the work (`src-tauri/src/updates.rs`,
 * `KarmUpdaterPlugin.java`); this decides when.
 *
 * On the web there is nothing to do: a page load is always the latest version.
 */
import { App } from "@capacitor/app";
import { registerPlugin } from "@capacitor/core";
import { invoke } from "@tauri-apps/api/core";
import { create } from "zustand";

import { adminApi, type NodeStatus } from "./desktopNode";
import { isDesktopApp, isPhoneApp } from "./platform";

const SETTING = "formstr:auto-update";
const LAST_VERSION = "karm:last-version";
const TICK_MS = 30_000;
const CHECK_EVERY_MS = 4 * 60 * 60_000;
/** Sooner when the last check got no answer (offline at launch). */
const RETRY_MS = 10 * 60_000;
/** No key or pointer used for this long counts as being away. */
const AWAY_MS = 5 * 60_000;
/** Leaving the phone app this long, not just glancing at another one. */
const LEFT_MS = 5_000;

export interface UpdateInfo {
  version: string;
  /** This copy can update itself (not a development or branch build). */
  supported: boolean;
  /** The system will ask the person something, so it waits for them to press Update. */
  asksFirst: boolean;
}

/** What the desktop and phone apps each do in their own way. */
interface Updater {
  info(): Promise<UpdateInfo>;
  /** The newer version's number, or null. */
  check(): Promise<string | null>;
  download(): Promise<void>;
  /** Switch to the new version. The app normally closes before this returns. */
  apply(): Promise<void>;
}

const desktop: Updater = {
  info: () => invoke("update_info"),
  check: () => invoke("update_check"),
  download: () => invoke("update_prepare"),
  apply: () => invoke("update_apply"),
};

interface KarmUpdaterPlugin {
  info(): Promise<UpdateInfo>;
  check(): Promise<{ version: string | null }>;
  download(): Promise<void>;
  apply(): Promise<void>;
}
const android = registerPlugin<KarmUpdaterPlugin>("KarmUpdater");
const phone: Updater = {
  info: () => android.info(),
  check: async () => (await android.check()).version ?? null,
  download: () => android.download(),
  apply: () => android.apply(),
};

function updater(): Updater | null {
  return isDesktopApp() ? desktop : isPhoneApp() ? phone : null;
}

interface UpdatesStore {
  info: UpdateInfo | null;
  /** On unless the person turned it off. */
  auto: boolean;
  state: "idle" | "checking" | "downloading" | "ready" | "applying";
  /** The newer version, once one is found. */
  version: string | null;
  error: string | null;
  /** When we last heard from the update feed. */
  checkedAt: number | null;
  /** Set right after an update: the version the app was updated to. */
  updatedTo: string | null;

  setAuto(on: boolean): void;
  /** Look for an update. Downloads it too, if updating automatically. */
  check(): Promise<void>;
  apply(): Promise<void>;
}

export const useUpdatesStore = create<UpdatesStore>((set, get) => ({
  info: null,
  auto: localStorage.getItem(SETTING) !== "false",
  state: "idle",
  version: null,
  error: null,
  checkedAt: null,
  updatedTo: null,

  setAuto(on) {
    localStorage.setItem(SETTING, String(on));
    set({ auto: on });
    if (on) void get().check();
  },

  async check() {
    const native = updater();
    const { info, state } = get();
    if (!native || !info?.supported || (state !== "idle" && state !== "ready")) return;
    const had = get().version;
    set({ state: "checking", error: null });
    try {
      const version = await native.check();
      set({ version, checkedAt: Date.now() });
      if (!version) return set({ state: "idle" });
      // Turned off, or an installer that asks for a password: nothing is
      // downloaded or replaced until the person presses Update.
      if (get().auto && (!info.asksFirst || isPhoneApp())) {
        set({ state: "downloading" });
        await native.download();
      }
      set({ state: "ready" });
    } catch (err) {
      // What was ready before still is: being offline doesn't undo it.
      const stillReady = state === "ready" && get().version === had;
      set({ state: stillReady ? "ready" : "idle", error: message(err) });
    }
  },

  async apply() {
    const native = updater();
    if (!native || get().state !== "ready") return;
    set({ state: "applying", error: null });
    try {
      await native.apply();
      // Still here: the phone is asking the person, or they said no.
      set({ state: "ready" });
    } catch (err) {
      set({ state: "ready", error: message(err) });
    }
  },
}));

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Something half-written that a restart would lose. (An open dialog alone isn't: sign-in opens itself.) */
export function hasUnfinishedInput(): boolean {
  return [
    ...document.querySelectorAll<HTMLElement>("textarea, input, [contenteditable='true']"),
  ].some((el) => {
    if (el.getAttribute("aria-hidden") === "true") return false;
    if (el instanceof HTMLTextAreaElement) return !!el.value.trim() && !el.readOnly;
    if (el instanceof HTMLInputElement)
      return (
        ["text", "email", "url", "number", "search", "password"].includes(el.type) &&
        !!el.value.trim() &&
        !el.readOnly
      );
    return !!el.textContent?.trim();
  });
}

/** An agent is working on this computer, or its question is waiting. If we can't tell, assume so. */
async function agentsBusy(): Promise<boolean> {
  try {
    return (await adminApi<NodeStatus>("/api/status")).busy !== false;
  } catch {
    return true;
  }
}

/** Restarting now would go unnoticed. (On phones, the agent is elsewhere and keeps working.) */
function canApplyByItself(): boolean {
  const { auto, state, info } = useUpdatesStore.getState();
  return auto && state === "ready" && !info?.asksFirst && !hasUnfinishedInput();
}

/** Call once when the app starts. Returns a function that stops it (for tests). */
export async function startUpdates(): Promise<() => void> {
  const native = updater();
  if (!native) return () => {};
  const store = useUpdatesStore;
  let info: UpdateInfo;
  try {
    info = await native.info();
  } catch {
    return () => {}; // an app from before updates existed
  }
  const before = localStorage.getItem(LAST_VERSION);
  localStorage.setItem(LAST_VERSION, info.version);
  store.setState({ info, updatedTo: before && before !== info.version ? info.version : null });
  if (!info.supported) return () => {};

  let lastUsed = Date.now();
  let lastTry = 0;
  const used = () => (lastUsed = Date.now());
  const events = ["pointerdown", "pointermove", "keydown", "wheel"] as const;
  for (const e of events) window.addEventListener(e, used, { passive: true, capture: true });

  const checkIfDue = () => {
    const { auto, checkedAt } = store.getState();
    const wait = checkedAt !== null && checkedAt >= lastTry ? CHECK_EVERY_MS : RETRY_MS;
    if (!auto || Date.now() - lastTry < wait) return;
    lastTry = Date.now();
    void store.getState().check();
  };
  const tick = async () => {
    checkIfDue();
    const away = () => Date.now() - lastUsed >= AWAY_MS;
    if (!isDesktopApp() || !away() || !canApplyByItself()) return;
    // Asked last, so nothing has time to start in between.
    if ((await agentsBusy()) || !away() || !canApplyByItself()) return;
    await store.getState().apply();
  };
  checkIfDue();
  const timer = setInterval(() => void tick(), TICK_MS);

  // Phones: switch while the app is out of sight.
  let leaving: ReturnType<typeof setTimeout> | undefined;
  let left = false;
  // A download that finishes after the person left doesn't wait for next time.
  const unsubscribe = store.subscribe((now, before) => {
    if (left && before.state === "downloading" && now.state === "ready" && canApplyByItself())
      void now.apply();
  });
  const listener = isPhoneApp()
    ? App.addListener("appStateChange", ({ isActive }) => {
        clearTimeout(leaving);
        left = false;
        if (isActive) {
          checkIfDue();
          // Permission to install by itself may have just been given.
          void native.info().then((info) => store.setState({ info }));
        } else
          leaving = setTimeout(() => {
            left = true;
            if (canApplyByItself()) void store.getState().apply();
          }, LEFT_MS);
      })
    : null;

  return () => {
    clearInterval(timer);
    clearTimeout(leaving);
    unsubscribe();
    for (const e of events) window.removeEventListener(e, used, { capture: true });
    void listener?.then((l) => l.remove());
  };
}
