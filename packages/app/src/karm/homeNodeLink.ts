/**
 * Where this device's home node is, as far as the app is concerned: its npub,
 * the relays to reach it on, its name and work folder. Set by pairing (phone)
 * or by the desktop app connecting to its own home node.
 */
import { useSettingsStore } from "../stores/settingsStore";

const NAME_KEY = "karm:home-node-name";

export interface HomeNodeLink {
  npub: string;
  relays: string[];
  name: string;
  cwd: string;
}

export function savedHomeNode(): HomeNodeLink | null {
  const s = useSettingsStore.getState();
  if (!s.homeNodeEnabled || !s.homeNodeNpub) return null;
  return {
    npub: s.homeNodeNpub,
    relays: s.homeNodeRelays,
    name: localStorage.getItem(NAME_KEY) || "your computer",
    cwd: s.homeNodeCwd,
  };
}

export function saveHomeNode(link: HomeNodeLink): void {
  localStorage.setItem(NAME_KEY, link.name);
  useSettingsStore.getState().setHomeNode({
    enabled: true,
    npub: link.npub,
    relays: link.relays,
    cwd: link.cwd,
  });
}

export function forgetHomeNode(): void {
  localStorage.removeItem(NAME_KEY);
  useSettingsStore.getState().setHomeNode({ enabled: false, npub: "", relays: [] });
}
