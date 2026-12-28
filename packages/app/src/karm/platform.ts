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
export async function deviceName(): Promise<string> {
  const ua = navigator.userAgent;
  const app = isPhoneApp() || isDesktopApp() ? "" : " (browser)";
  if (/Android/.test(ua)) {
    // Android hides the model in the user agent now ("Android 15; K"); the
    // browser engine still tells us if we ask.
    const model = await androidModel();
    if (model) return model + app;
    const old = /Android [\d.]+; ([^;)]+?)(?: Build|\))/.exec(ua)?.[1]?.trim();
    return (old && old !== "K" ? old : "Android phone") + app;
  }
  if (/iPhone/.test(ua)) return "iPhone" + app;
  if (/iPad/.test(ua)) return "iPad" + app;
  if (/Mac OS X/.test(ua)) return "Mac";
  if (/Windows/.test(ua)) return "Windows PC";
  if (/Linux/.test(ua)) return "Linux computer";
  return "A device";
}

async function androidModel(): Promise<string | null> {
  const data = (
    navigator as Navigator & {
      userAgentData?: { getHighEntropyValues(hints: string[]): Promise<{ model?: string }> };
    }
  ).userAgentData;
  try {
    const { model } = (await data?.getHighEntropyValues(["model"])) ?? {};
    return model?.trim() || null;
  } catch {
    return null;
  }
}

export function devicePlatform(): string {
  if (isDesktopApp()) return "desktop";
  return isPhoneApp() ? Capacitor.getPlatform() : "web";
}

/** Where Karm runs on the web (for links that work without the app). */
export const KARM_WEB_URL = (
  (import.meta.env.VITE_KARM_WEB_URL as string | undefined) ?? "https://super-app-app.vercel.app"
).replace(/\/+$/, "");

/**
 * The pair link as a normal web address: the phone's camera opens it in the
 * browser (no app needed), and the Karm app's own scanner understands it too.
 */
export function webPairLink(link: string): string {
  return link.replace(/^karm:\/\/pair/, `${KARM_WEB_URL}/pair`);
}
