/**
 * Where this device's home nodes are, as far as the app is concerned: each
 * computer's npub, the relays to reach it on, its name and work folder, and
 * the agents it has. Several are kept (this computer, paired ones, and those
 * synced from the signed-in account); one is in use at a time.
 */
import { useSettingsStore, type HomeNodeAgent, type HomeNodeLink } from "../stores/settingsStore";

export type { HomeNodeAgent, HomeNodeLink };

const FORGOTTEN_KEY = "karm:forgotten-home-nodes";

function readForgotten(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(FORGOTTEN_KEY) ?? "[]") as unknown;
    return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function writeForgotten(npubs: string[]): void {
  try {
    localStorage.setItem(FORGOTTEN_KEY, JSON.stringify([...new Set(npubs)]));
  } catch {
    /* storage unavailable: forgetting lasts for this run only */
  }
}

/** True if the person forgot this computer; account sync mustn't bring it back. */
export function isHomeNodeForgotten(npub: string): boolean {
  return readForgotten().includes(npub);
}

function clearForgotten(npub: string): void {
  const list = readForgotten();
  if (list.includes(npub)) writeForgotten(list.filter((x) => x !== npub));
}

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
  clearForgotten(link.npub);
  useSettingsStore.getState().upsertHomeNode(link, { activate: true });
}

/** Add or update a computer without taking over from the one in use. */
export function rememberHomeNode(link: HomeNodeLink, activate = false): void {
  clearForgotten(link.npub);
  useSettingsStore.getState().upsertHomeNode(link, { activate });
}

export function setActiveHomeNode(npub: string | null): void {
  useSettingsStore.getState().setActiveHomeNode(npub);
}

/** Forget one computer (default: the one in use). */
export function forgetHomeNode(npub?: string): void {
  const target = npub ?? useSettingsStore.getState().activeHomeNodeNpub;
  if (target) writeForgotten([...readForgotten(), target]);
  useSettingsStore.getState().removeHomeNode(npub);
}
