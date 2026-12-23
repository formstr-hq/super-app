import { Capacitor } from "@capacitor/core";

/** Running inside the Karm desktop app (Tauri), next to its own home node. */
export function isDesktopApp(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

/** Running inside the Karm phone app (Capacitor). */
export function isPhoneApp(): boolean {
  return Capacitor.isNativePlatform();
}

/** A friendly name for this device, shown on the computer when pairing. */
export function deviceName(): string {
  const ua = navigator.userAgent;
  const android = /Android [\d.]+; ([^;)]+?)(?: Build|\))/.exec(ua);
  if (android) return android[1].trim();
  if (/iPhone/.test(ua)) return "iPhone";
  if (/iPad/.test(ua)) return "iPad";
  if (/Mac OS X/.test(ua)) return "Mac";
  if (/Windows/.test(ua)) return "Windows PC";
  if (/Linux/.test(ua)) return "Linux computer";
  return "A device";
}

export function devicePlatform(): string {
  return isPhoneApp() ? Capacitor.getPlatform() : "web";
}
