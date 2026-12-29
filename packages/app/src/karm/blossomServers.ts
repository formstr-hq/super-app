/**
 * Blossom servers for Karm's Drive-backed recordings. The same preference as
 * the standalone Drive app: defaults, relay-discovered servers, custom ones.
 */
import {
  DEFAULT_BLOSSOM_SERVERS,
  fetchBlossomServers,
  type BlossomServerInfo,
} from "@formstr/agent/services/drive";
import { create } from "zustand";

const LS_SERVER = "formstr:drive-server";
const LS_CUSTOM_SERVERS = "formstr:drive-custom-servers";

function normalizeServerUrl(url: string): string {
  let normalized = url.trim();
  if (!normalized) return "";
  if (!normalized.startsWith("http://") && !normalized.startsWith("https://")) {
    normalized = "https://" + normalized;
  }
  return normalized.replace(/\/$/, "");
}

function readCustomServers(): string[] {
  try {
    const raw =
      typeof localStorage !== "undefined" ? localStorage.getItem(LS_CUSTOM_SERVERS) : null;
    return raw ? (JSON.parse(raw) as string[]) : [];
  } catch {
    return [];
  }
}

interface BlossomServersState {
  servers: BlossomServerInfo[];
  selectedServer: string;
  customServers: string[];
  loadServers(): Promise<void>;
  setSelectedServer(url: string): void;
  addCustomServer(url: string): void;
}

export const useBlossomServers = create<BlossomServersState>((set, get) => ({
  servers: DEFAULT_BLOSSOM_SERVERS.map((url) => ({ url, source: "default" as const })),
  selectedServer:
    (typeof localStorage !== "undefined" && localStorage.getItem(LS_SERVER)) ||
    DEFAULT_BLOSSOM_SERVERS[0],
  customServers: readCustomServers(),

  async loadServers() {
    try {
      const servers = await fetchBlossomServers(get().customServers);
      set({ servers });
    } catch {
      /* defaults and custom servers still work */
    }
  },

  setSelectedServer(url) {
    const normalized = normalizeServerUrl(url);
    if (!normalized) return;
    if (typeof localStorage !== "undefined") localStorage.setItem(LS_SERVER, normalized);
    set({ selectedServer: normalized });
  },

  addCustomServer(url) {
    const normalized = normalizeServerUrl(url);
    if (!normalized) return;
    set((state) => {
      const customServers = state.customServers.includes(normalized)
        ? state.customServers
        : [...state.customServers, normalized];
      if (typeof localStorage !== "undefined") {
        localStorage.setItem(LS_CUSTOM_SERVERS, JSON.stringify(customServers));
        localStorage.setItem(LS_SERVER, normalized);
      }
      const servers = state.servers.some((s) => s.url === normalized)
        ? state.servers
        : [...state.servers, { url: normalized, source: "custom" as const }];
      return { customServers, selectedServer: normalized, servers };
    });
  },
}));
