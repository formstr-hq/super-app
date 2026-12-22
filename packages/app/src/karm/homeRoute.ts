import { savedHomeNode } from "./homeNodeLink";
import { isDesktopApp, isPhoneApp } from "./platform";

/**
 * Where the app opens. The Karm phone app goes straight to your agent, or to
 * pairing if this phone isn't connected to a computer yet; the desktop app
 * opens on its agent; the web app keeps its old start page.
 */
export function homeRoute(): string {
  if (isPhoneApp()) return savedHomeNode() ? "/agent" : "/pair";
  if (isDesktopApp()) return "/agent";
  return "/forms";
}
