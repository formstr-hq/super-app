/**
 * Where this device's home nodes are, as far as the app is concerned: each
 * computer's npub, the relays to reach it on, its name and work folder, and
 * the agents it has. Several are kept (this computer, paired ones, and those
 * synced from the signed-in account); one is in use at a time.
 */
import { useSettingsStore, type HomeNodeAgent, type HomeNodeLink } from "../stores/settingsStore";

export type { HomeNodeAgent, HomeNodeLink };

/** The computer in use, or null when this device isn't connected to one. */
export function savedHomeNode(): HomeNodeLink | null {
  const s = useSettingsStore.getState();
  if (!s.homeNodeEnabled || !s.activeHomeNodeNpub) return null;
  return s.homeNodes.find((n) => n.npub === s.activeHomeNodeNpub) ?? null;
}

/** Every computer this device knows about. */
export function listHomeNodes(): HomeNodeLink[] {
  return useSettingsStore.getState().homeNodes;
}

/** Remember a computer and make it the one in use. */
export function saveHomeNode(link: HomeNodeLink): void {
  useSettingsStore.getState().upsertHomeNode(link, { activate: true });
}

/** Add or update a computer without taking over from the one in use. */
export function rememberHomeNode(link: HomeNodeLink, activate = false): void {
  useSettingsStore.getState().upsertHomeNode(link, { activate });
}

export function setActiveHomeNode(npub: string | null): void {
  useSettingsStore.getState().setActiveHomeNode(npub);
}

/** Forget one computer (default: the one in use). */
export function forgetHomeNode(npub?: string): void {
  useSettingsStore.getState().removeHomeNode(npub);
}
