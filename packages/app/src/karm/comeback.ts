/**
 * Notices the moments a connection is likely to be dead or possible again:
 * Karm comes back on screen, or the device's network changes. Android stops a
 * background app's sockets without telling it, so waiting for an error is slow.
 */
import { App } from "@capacitor/app";
import { Network, type ConnectionStatus } from "@capacitor/network";

import { isDesktopApp, isPhoneApp } from "./platform";

/** Opening the app fires several events at once. */
const SAME_MOMENT_MS = 500;
/** Android reports every change in signal; those needn't be acted on each time. */
const MINOR_CHANGE_MS = 10_000;

/** What the phone app last heard from Android. */
let network: ConnectionStatus | null = null;
let active = true;

/** Is there any network at all? (Wi-Fi without internet still counts.) */
export function hasNetwork(): boolean {
  if (network) return network.connected || network.connectionType !== "none";
  return navigator.onLine !== false;
}

/**
 * Can the person see Karm? The desktop app always counts: its computer is this
 * one, so trying costs nothing.
 */
export function onScreen(): boolean {
  return isDesktopApp() || (active && document.visibilityState !== "hidden");
}

export interface Comebacks {
  /** Karm is on screen again. */
  opened(): void;
  /** The network changed: connected, disconnected, or another one (a VPN too). */
  networkChanged(): void;
}

/** Returns a function that stops watching. */
export function watchComebacks(on: Comebacks): () => void {
  const stops: Array<() => void> = [];
  let openedAt = -Infinity;
  let networkAt = -Infinity;

  const opened = () => {
    if (!onScreen() || Date.now() - openedAt < SAME_MOMENT_MS) return;
    openedAt = Date.now();
    on.opened();
  };
  const changed = () => {
    networkAt = Date.now();
    on.networkChanged();
  };
  const listen = (target: EventTarget | undefined, event: string, fn: () => void) => {
    target?.addEventListener(event, fn);
    stops.push(() => target?.removeEventListener(event, fn));
  };

  listen(document, "visibilitychange", opened);

  if (isPhoneApp()) {
    const update = (now: ConnectionStatus) => {
      const same =
        network?.connected === now.connected && network.connectionType === now.connectionType;
      network = now;
      if (!same || Date.now() - networkAt >= MINOR_CHANGE_MS) changed();
    };
    const learn = () =>
      void Network.getStatus().then(
        (now) => (network = now),
        () => {},
      );
    learn();
    const listeners = [
      App.addListener("appStateChange", ({ isActive }) => {
        active = isActive;
        if (!isActive) return;
        learn(); // it isn't watched in the background
        opened();
      }),
      Network.addListener("networkStatusChange", update),
    ];
    stops.push(() => {
      for (const l of listeners) void l.then((x) => x.remove());
      network = null;
      active = true;
    });
  } else {
    listen(window, "online", changed);
    listen(window, "offline", changed);
    listen(
      (navigator as Navigator & { connection?: EventTarget }).connection ?? undefined,
      "change",
      changed,
    );
  }

  return () => {
    for (const stop of stops) stop();
  };
}
