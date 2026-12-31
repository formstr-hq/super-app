/**
 * Android stops a page a minute after it goes out of sight: no timers, no
 * messages from the relays or the computer. While "Stay connected in the
 * background" is on, KarmNotificationsPlugin.java therefore lets the page think
 * it's still showing. Everything here that asks whether someone is looking still
 * needs the truth, so the document gets it from the app instead.
 */
import { App } from "@capacitor/app";

import { isPhoneApp } from "./platform";

export function tellRealVisibility(): void {
  if (!isPhoneApp()) return;
  const real = Object.getOwnPropertyDescriptor(Document.prototype, "visibilityState")?.get;
  let away = false;
  const state = () => (away ? "hidden" : ((real?.call(document) as string) ?? "visible"));
  Object.defineProperty(document, "visibilityState", { configurable: true, get: state });
  Object.defineProperty(document, "hidden", {
    configurable: true,
    get: () => state() === "hidden",
  });
  void App.addListener("appStateChange", ({ isActive }) => {
    if (away === !isActive) return;
    away = !isActive;
    // The page itself may have noticed nothing.
    document.dispatchEvent(new Event("visibilitychange"));
  });
}
