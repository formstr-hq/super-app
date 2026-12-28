import { create } from "zustand";

type ThemeMode = "light" | "dark";
export type AIProviderType = "anthropic" | "openai" | "gemini" | "ollama" | "openai-compat";
export type CloudProvider = "anthropic" | "openai" | "gemini";
export type ApiKeys = { anthropic?: string; openai?: string; gemini?: string };
export type FormsView = "grid" | "list";

/** An agent (ACP harness) a home node exposes. */
export interface HomeNodeAgent {
  id: string;
  name: string;
}

/** A device allowed to use a home node (paired, grant-added, or the computer itself). */
export interface HomeNodeDevice {
  npub: string;
  name?: string;
  platform?: string;
  /** ISO date, when it was first allowed on that computer. */
  addedAt?: string;
}

/** One computer running Karm's home node, as this device knows it. */
export interface HomeNodeLink {
  npub: string;
  relays: string[];
  name: string;
  cwd: string;
  agents?: HomeNodeAgent[];
  /** The devices allowed on this home node, when the computer shared them. */
  devices?: HomeNodeDevice[];
  /** The home node bundled with this desktop app. */
  own?: boolean;
  /** This device is already allowed at that computer (paired, own, or access granted). */
  trusted?: boolean;
  /** Relays other devices can use when `relays` are local-only (this computer's own node). */
  remoteRelays?: string[];
  /** Opaque id of this computer's account-directory record (never its npub). */
  directorySlot?: string;
  /** The signed-in account whose directory supplied this computer (absent for local nodes). */
  account?: string;
  updatedAt?: number;
}

/** One device signed in under the account, synced through the account's directory. */
export interface AccountDevice {
  npub: string;
  name: string;
  platform?: string;
  /** When this device last reported in (or last changed its own record). */
  lastSeen?: number;
  updatedAt?: number;
  /** Opaque id of this device's account-directory record (never its npub). */
  directorySlot?: string;
  /** The signed-in account whose directory supplied this device. */
  account?: string;
  /** A tombstone hiding a device removed by the account. */
  removed?: boolean;
}

/** A reusable AI-panel prompt, inserted by typing `/keyword` in the chat input. */
export interface SavedPrompt {
  id: string;
  /** Lowercase, no spaces, no leading slash — what the user types after "/". */
  keyword: string;
  prompt: string;
}

/** Normalize user input into a slash keyword: strip "/", lowercase, spaces → dashes. */
export function normalizePromptKeyword(raw: string): string {
  return raw
    .trim()
    .replace(/^\/+/, "")
    .toLowerCase()
    .replace(/\s+/g, "-")
    .replace(/[^a-z0-9_-]/g, "");
}

const DEFAULT_OLLAMA_URL = "http://localhost:11434";
const DEFAULT_COMPAT_URL = "http://localhost:1234/v1";

function applyTheme(mode: ThemeMode) {
  if (mode === "dark") {
    document.documentElement.classList.add("dark");
  } else {
    document.documentElement.classList.remove("dark");
  }
}

interface AISettingsState {
  aiProvider: AIProviderType;
  apiKeys: ApiKeys;
  aiModels: Partial<Record<AIProviderType, string>>;
  ollamaUrl: string;
  compatBaseUrl: string;
  compatKey: string | null;
}

/** One-time migration from the legacy single-key shape. Idempotent: gated on the
 *  presence of "formstr:ai-keys". Safe to call on every module load. */
export function migrateAISettings(): void {
  if (localStorage.getItem("formstr:ai-keys") !== null) return; // already migrated

  const legacyProvider = localStorage.getItem("formstr:ai-provider");
  const legacyKey = localStorage.getItem("formstr:ai-apikey");
  const legacyModel = localStorage.getItem("formstr:ai-model");
  const legacyEndpoint = localStorage.getItem("formstr:ai-endpoint");

  const apiKeys: ApiKeys = {};
  if (legacyKey && (legacyProvider === "openai" || legacyProvider === "anthropic")) {
    apiKeys[legacyProvider] = legacyKey;
  }
  const aiModels: Partial<Record<AIProviderType, string>> = {};
  if (legacyModel && legacyProvider && isAIProvider(legacyProvider)) {
    aiModels[legacyProvider] = legacyModel;
  }

  localStorage.setItem("formstr:ai-keys", JSON.stringify(apiKeys));
  localStorage.setItem("formstr:ai-models", JSON.stringify(aiModels));
  if (legacyEndpoint) localStorage.setItem("formstr:ai-ollama-url", legacyEndpoint);
}

/** Read the (already-migrated) AI settings out of localStorage. */
export function readAISettings(): AISettingsState {
  const storedProvider = localStorage.getItem("formstr:ai-provider");
  return {
    aiProvider: storedProvider && isAIProvider(storedProvider) ? storedProvider : "ollama",
    apiKeys: parseJson<ApiKeys>(localStorage.getItem("formstr:ai-keys"), {}),
    aiModels: parseJson<Partial<Record<AIProviderType, string>>>(
      localStorage.getItem("formstr:ai-models"),
      {},
    ),
    ollamaUrl: localStorage.getItem("formstr:ai-ollama-url") ?? DEFAULT_OLLAMA_URL,
    compatBaseUrl: localStorage.getItem("formstr:ai-compat-base-url") ?? DEFAULT_COMPAT_URL,
    compatKey: localStorage.getItem("formstr:ai-compat-key"),
  };
}

/** Busy-time publishing is on unless the user explicitly opted out. */
export function readPublishBusyTimes(): boolean {
  return localStorage.getItem("formstr:publish-busy-times") !== "false";
}

function isAIProvider(v: string): v is AIProviderType {
  return ["anthropic", "openai", "gemini", "ollama", "openai-compat"].includes(v);
}

function parseJson<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

const storedTheme = (localStorage.getItem("formstr:theme") as ThemeMode) ?? "light";
applyTheme(storedTheme);

migrateAISettings();
const _ai = readAISettings();

interface StoredHomeNodes {
  nodes: HomeNodeLink[];
  active: string | null;
}

/** Read the saved computers, migrating the old single-computer settings. */
function readStoredHomeNodes(): StoredHomeNodes {
  const raw = parseJson<StoredHomeNodes | null>(localStorage.getItem("karm:home-nodes"), null);
  if (raw && Array.isArray(raw.nodes)) {
    const nodes = raw.nodes.filter(
      (n) => n && typeof n.npub === "string" && n.npub.startsWith("npub1"),
    );
    const active = nodes.some((n) => n.npub === raw.active) ? raw.active : (nodes[0]?.npub ?? null);
    return { nodes, active };
  }
  // One computer, in the old settings.
  const npub = localStorage.getItem("formstr:home-node-npub") ?? "";
  if (npub.startsWith("npub1")) {
    const node: HomeNodeLink = {
      npub,
      relays: parseJson<string[]>(localStorage.getItem("formstr:home-node-relays"), []),
      name: localStorage.getItem("karm:home-node-name") || "your computer",
      cwd: localStorage.getItem("formstr:home-node-cwd") ?? ".",
      trusted: true, // it was connected before this device remembered its access
    };
    return { nodes: [node], active: npub };
  }
  return { nodes: [], active: null };
}

function persistHomeNodes(nodes: HomeNodeLink[], active: string | null): void {
  localStorage.setItem("karm:home-nodes", JSON.stringify({ nodes, active }));
  if (active) localStorage.setItem("karm:active-home-node", active);
  else localStorage.removeItem("karm:active-home-node");
}

/** Read the devices the account directory has told us about. */
function readStoredAccountDevices(): AccountDevice[] {
  const raw = parseJson<AccountDevice[]>(localStorage.getItem("karm:account-devices"), []);
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (d) =>
      d && typeof d.npub === "string" && d.npub.startsWith("npub1") && typeof d.name === "string",
  );
}

function persistAccountDevices(devices: AccountDevice[]): void {
  try {
    localStorage.setItem("karm:account-devices", JSON.stringify(devices));
  } catch {
    /* storage unavailable: the list lasts for this run only */
  }
}

const _home = readStoredHomeNodes();
const _accountDevices = readStoredAccountDevices();

interface SettingsStore {
  themeMode: ThemeMode;
  sidebarOpen: boolean;
  sidebarCollapsed: boolean; // desktop: collapsed to icon-only
  formsView: FormsView; // forms list layout: card grid vs dense list
  /** Auto-publish kind-31926 busy ranges from calendar events (device-local). */
  publishBusyTimes: boolean;

  // AI settings
  aiProvider: AIProviderType;
  apiKeys: ApiKeys;
  aiModels: Partial<Record<AIProviderType, string>>;
  ollamaUrl: string;
  compatBaseUrl: string;
  compatKey: string | null;
  aiPanelOpen: boolean;
  savedPrompts: SavedPrompt[];

  // Home node (ACP over Nostr): route the assistant to a remote harness.
  homeNodeEnabled: boolean;
  homeNodeNpub: string;
  homeNodeCwd: string;
  /** Relays to reach the home node on (must overlap the daemon's). Empty = app defaults. */
  homeNodeRelays: string[];

  /** Every computer/home node this device knows (own, paired, or synced from the account). */
  homeNodes: HomeNodeLink[];
  activeHomeNodeNpub: string | null;
  /** Devices published under the signed-in account (plus this device). */
  accountDevices: AccountDevice[];

  toggleTheme(): void;
  toggleSidebar(): void;
  setSidebarOpen(open: boolean): void;
  toggleSidebarCollapsed(): void;
  setFormsView(view: FormsView): void;
  setPublishBusyTimes(enabled: boolean): void;
  setActiveProvider(provider: AIProviderType): void;
  setApiKey(provider: CloudProvider, key: string | null): void;
  setProviderModel(provider: AIProviderType, model: string | null): void;
  setOllamaUrl(url: string): void;
  setCompatConfig(config: { baseUrl?: string; key?: string | null }): void;
  setAIPanelOpen(open: boolean): void;
  setHomeNode(config: { enabled?: boolean; npub?: string; cwd?: string; relays?: string[] }): void;
  /** Add or update a computer; make it the one in use unless `activate` is false. */
  upsertHomeNode(link: HomeNodeLink, opts?: { activate?: boolean }): void;
  /** Forget one computer (default: the one in use). */
  removeHomeNode(npub?: string): void;
  setActiveHomeNode(npub: string | null): void;
  setHomeNodeAgents(npub: string, agents: HomeNodeAgent[]): void;
  /** Update the devices a home node allows; returns true when the list changed. */
  setHomeNodeDevices(npub: string, devices: HomeNodeDevice[]): boolean;
  /** Keep local computers plus the ones belonging to this account, hiding other accounts' nodes. */
  keepHomeNodesForAccount(account: string | null): void;
  /** Drop the device directory of other accounts (and old untagged records). */
  keepAccountDevicesForAccount(account: string | null): void;
  /** Add or update one device in the account's device directory. */
  upsertAccountDevice(device: AccountDevice): void;
  /** Merge records from the account's device directory, keeping the newest per device. */
  mergeAccountDevices(devices: AccountDevice[], account?: string): void;
  /** Returns false (and does nothing) when the normalized keyword is empty or taken. */
  addSavedPrompt(keyword: string, prompt: string): boolean;
  updateSavedPrompt(id: string, patch: Partial<Pick<SavedPrompt, "keyword" | "prompt">>): void;
  removeSavedPrompt(id: string): void;
}

function persistSavedPrompts(prompts: SavedPrompt[]) {
  localStorage.setItem("formstr:saved-prompts", JSON.stringify(prompts));
}

export const useSettingsStore = create<SettingsStore>((set) => ({
  themeMode: storedTheme,
  // Only the phone/tablet overlay drawer uses this; it must start closed.
  sidebarOpen: false,
  sidebarCollapsed: false,
  formsView: (localStorage.getItem("formstr:forms-view") as FormsView) ?? "grid",
  publishBusyTimes: readPublishBusyTimes(),

  aiProvider: _ai.aiProvider,
  apiKeys: _ai.apiKeys,
  aiModels: _ai.aiModels,
  ollamaUrl: _ai.ollamaUrl,
  compatBaseUrl: _ai.compatBaseUrl,
  compatKey: _ai.compatKey,
  aiPanelOpen: false,
  savedPrompts: parseJson<SavedPrompt[]>(localStorage.getItem("formstr:saved-prompts"), []),

  homeNodeEnabled: localStorage.getItem("formstr:home-node-enabled") === "true",
  homeNodeNpub: localStorage.getItem("formstr:home-node-npub") ?? "",
  homeNodeCwd: localStorage.getItem("formstr:home-node-cwd") ?? ".",
  homeNodeRelays: parseJson<string[]>(localStorage.getItem("formstr:home-node-relays"), []),
  homeNodes: _home.nodes,
  activeHomeNodeNpub: _home.active,
  accountDevices: _accountDevices,

  toggleTheme() {
    set((state) => {
      const next = state.themeMode === "dark" ? "light" : "dark";
      localStorage.setItem("formstr:theme", next);
      applyTheme(next);
      return { themeMode: next };
    });
  },

  toggleSidebar() {
    set((state) => ({ sidebarOpen: !state.sidebarOpen }));
  },

  setSidebarOpen(open: boolean) {
    set({ sidebarOpen: open });
  },

  toggleSidebarCollapsed() {
    set((state) => ({ sidebarCollapsed: !state.sidebarCollapsed }));
  },

  setFormsView(view: FormsView) {
    localStorage.setItem("formstr:forms-view", view);
    set({ formsView: view });
  },

  setPublishBusyTimes(enabled: boolean) {
    localStorage.setItem("formstr:publish-busy-times", String(enabled));
    set({ publishBusyTimes: enabled });
  },

  setActiveProvider(provider) {
    localStorage.setItem("formstr:ai-provider", provider);
    set({ aiProvider: provider });
  },

  setApiKey(provider, key) {
    set((state) => {
      const apiKeys = { ...state.apiKeys };
      if (key) apiKeys[provider] = key;
      else delete apiKeys[provider];
      localStorage.setItem("formstr:ai-keys", JSON.stringify(apiKeys));
      return { apiKeys };
    });
  },

  setProviderModel(provider, model) {
    set((state) => {
      const aiModels = { ...state.aiModels };
      if (model) aiModels[provider] = model;
      else delete aiModels[provider];
      localStorage.setItem("formstr:ai-models", JSON.stringify(aiModels));
      return { aiModels };
    });
  },

  setOllamaUrl(url) {
    localStorage.setItem("formstr:ai-ollama-url", url);
    set({ ollamaUrl: url });
  },

  setCompatConfig(config) {
    set((state) => {
      const next: Partial<Pick<SettingsStore, "compatBaseUrl" | "compatKey">> = {};
      if (config.baseUrl !== undefined) {
        localStorage.setItem("formstr:ai-compat-base-url", config.baseUrl);
        next.compatBaseUrl = config.baseUrl;
      }
      if (config.key !== undefined) {
        if (config.key) localStorage.setItem("formstr:ai-compat-key", config.key);
        else localStorage.removeItem("formstr:ai-compat-key");
        next.compatKey = config.key;
      }
      return { ...state, ...next };
    });
  },

  setHomeNode(config) {
    set((state) => {
      const next = {
        homeNodeEnabled: config.enabled ?? state.homeNodeEnabled,
        homeNodeNpub: config.npub ?? state.homeNodeNpub,
        homeNodeCwd: config.cwd ?? state.homeNodeCwd,
        homeNodeRelays: config.relays ?? state.homeNodeRelays,
      };
      localStorage.setItem("formstr:home-node-enabled", String(next.homeNodeEnabled));
      localStorage.setItem("formstr:home-node-npub", next.homeNodeNpub);
      localStorage.setItem("formstr:home-node-cwd", next.homeNodeCwd);
      localStorage.setItem("formstr:home-node-relays", JSON.stringify(next.homeNodeRelays));
      // Keep the list of computers in step with the settings form.
      let nodes = state.homeNodes;
      let active = state.activeHomeNodeNpub;
      if (next.homeNodeNpub.startsWith("npub1")) {
        const existing = nodes.find((n) => n.npub === next.homeNodeNpub);
        const link: HomeNodeLink = {
          ...existing,
          npub: next.homeNodeNpub,
          relays: next.homeNodeRelays,
          name: existing?.name ?? localStorage.getItem("karm:home-node-name") ?? "your computer",
          cwd: next.homeNodeCwd,
          trusted: existing?.trusted ?? true,
        };
        nodes = existing ? nodes.map((n) => (n.npub === link.npub ? link : n)) : [...nodes, link];
        if (!active) active = link.npub;
        persistHomeNodes(nodes, active);
      }
      return { ...next, homeNodes: nodes, activeHomeNodeNpub: active };
    });
  },

  upsertHomeNode(link, opts) {
    set((state) => {
      const existing = state.homeNodes.find((n) => n.npub === link.npub);
      const merged: HomeNodeLink = { ...existing, ...link };
      const nodes = existing
        ? state.homeNodes.map((n) => (n.npub === link.npub ? merged : n))
        : [...state.homeNodes, merged];
      const active =
        opts?.activate ||
        !state.activeHomeNodeNpub ||
        !nodes.some((n) => n.npub === state.activeHomeNodeNpub)
          ? link.npub
          : state.activeHomeNodeNpub;
      persistHomeNodes(nodes, active);
      const current = nodes.find((n) => n.npub === active) ?? null;
      localStorage.setItem("karm:home-node-name", current?.name ?? "");
      if (current) {
        localStorage.setItem("formstr:home-node-enabled", "true");
        localStorage.setItem("formstr:home-node-npub", current.npub);
        localStorage.setItem("formstr:home-node-cwd", current.cwd);
        localStorage.setItem("formstr:home-node-relays", JSON.stringify(current.relays));
      }
      return {
        homeNodes: nodes,
        activeHomeNodeNpub: active,
        homeNodeEnabled: !!current,
        homeNodeNpub: current?.npub ?? "",
        homeNodeCwd: current?.cwd ?? ".",
        homeNodeRelays: current?.relays ?? [],
      };
    });
  },

  removeHomeNode(npub) {
    set((state) => {
      const target = npub ?? state.activeHomeNodeNpub;
      if (!target) return state;
      const nodes = state.homeNodes.filter((n) => n.npub !== target);
      const active =
        state.activeHomeNodeNpub === target ? (nodes[0]?.npub ?? null) : state.activeHomeNodeNpub;
      persistHomeNodes(nodes, active);
      const current = nodes.find((n) => n.npub === active) ?? null;
      localStorage.setItem("karm:home-node-name", current?.name ?? "");
      localStorage.setItem("formstr:home-node-enabled", String(!!current));
      localStorage.setItem("formstr:home-node-npub", current?.npub ?? "");
      localStorage.setItem("formstr:home-node-cwd", current?.cwd ?? ".");
      localStorage.setItem("formstr:home-node-relays", JSON.stringify(current?.relays ?? []));
      return {
        homeNodes: nodes,
        activeHomeNodeNpub: active,
        homeNodeEnabled: !!current,
        homeNodeNpub: current?.npub ?? "",
        homeNodeCwd: current?.cwd ?? ".",
        homeNodeRelays: current?.relays ?? [],
      };
    });
  },

  setActiveHomeNode(npub) {
    set((state) => {
      const active = npub && state.homeNodes.some((n) => n.npub === npub) ? npub : null;
      const current = state.homeNodes.find((n) => n.npub === active) ?? null;
      persistHomeNodes(state.homeNodes, active);
      localStorage.setItem("karm:home-node-name", current?.name ?? "");
      if (current) {
        localStorage.setItem("formstr:home-node-enabled", "true");
        localStorage.setItem("formstr:home-node-npub", current.npub);
        localStorage.setItem("formstr:home-node-cwd", current.cwd);
        localStorage.setItem("formstr:home-node-relays", JSON.stringify(current.relays));
      } else {
        localStorage.setItem("formstr:home-node-enabled", "false");
      }
      return {
        activeHomeNodeNpub: active,
        homeNodeEnabled: !!current,
        homeNodeNpub: current?.npub ?? "",
        homeNodeCwd: current?.cwd ?? ".",
        homeNodeRelays: current?.relays ?? [],
      };
    });
  },

  setHomeNodeAgents(npub, agents) {
    set((state) => {
      const existing = state.homeNodes.find((n) => n.npub === npub);
      if (!existing) return state;
      const same =
        existing.agents?.length === agents.length &&
        existing.agents.every((a, i) => a.id === agents[i]?.id && a.name === agents[i]?.name);
      if (same) return state;
      const nodes = state.homeNodes.map((n) =>
        n.npub === npub ? { ...n, agents, updatedAt: Date.now() } : n,
      );
      persistHomeNodes(nodes, state.activeHomeNodeNpub);
      return { homeNodes: nodes };
    });
  },

  setHomeNodeDevices(npub, devices) {
    let changed = false;
    set((state) => {
      const existing = state.homeNodes.find((n) => n.npub === npub);
      if (!existing) return state;
      const before = JSON.stringify(existing.devices ?? []);
      const after = JSON.stringify(devices);
      if (before === after) return state;
      changed = true;
      const nodes = state.homeNodes.map((n) =>
        n.npub === npub ? { ...n, devices, updatedAt: Date.now() } : n,
      );
      persistHomeNodes(nodes, state.activeHomeNodeNpub);
      return { homeNodes: nodes };
    });
    return changed;
  },

  keepHomeNodesForAccount(account) {
    set((state) => {
      const nodes = state.homeNodes.filter(
        (n) => n.own || n.trusted || (account !== null && n.account === account),
      );
      if (nodes.length === state.homeNodes.length) return state;
      const active =
        state.activeHomeNodeNpub && nodes.some((n) => n.npub === state.activeHomeNodeNpub)
          ? state.activeHomeNodeNpub
          : (nodes[0]?.npub ?? null);
      persistHomeNodes(nodes, active);
      const current = nodes.find((n) => n.npub === active) ?? null;
      localStorage.setItem("karm:home-node-name", current?.name ?? "");
      localStorage.setItem("formstr:home-node-enabled", String(!!current));
      localStorage.setItem("formstr:home-node-npub", current?.npub ?? "");
      localStorage.setItem("formstr:home-node-cwd", current?.cwd ?? ".");
      localStorage.setItem("formstr:home-node-relays", JSON.stringify(current?.relays ?? []));
      return {
        homeNodes: nodes,
        activeHomeNodeNpub: active,
        homeNodeEnabled: !!current,
        homeNodeNpub: current?.npub ?? "",
        homeNodeCwd: current?.cwd ?? ".",
        homeNodeRelays: current?.relays ?? [],
      };
    });
  },

  keepAccountDevicesForAccount(account) {
    set((state) => {
      const devices =
        account === null ? [] : state.accountDevices.filter((d) => d.account === account);
      if (devices.length === state.accountDevices.length) return state;
      persistAccountDevices(devices);
      return { accountDevices: devices };
    });
  },

  upsertAccountDevice(device) {
    set((state) => {
      const sameAccount = (a?: string, b?: string) => (a ?? "") === (b ?? "");
      const existing = state.accountDevices.find(
        (d) => d.npub === device.npub && sameAccount(d.account, device.account),
      );
      const merged: AccountDevice = existing
        ? {
            ...existing,
            ...device,
            account: device.account ?? existing.account,
            directorySlot: device.directorySlot ?? existing.directorySlot,
            updatedAt: Math.max(existing.updatedAt ?? 0, device.updatedAt ?? 0),
            lastSeen:
              device.lastSeen !== undefined || existing.lastSeen !== undefined
                ? Math.max(existing.lastSeen ?? 0, device.lastSeen ?? 0)
                : undefined,
            removed: device.removed !== undefined ? device.removed : existing.removed,
          }
        : device;
      if (merged.removed !== true) delete merged.removed;
      if (merged.lastSeen === undefined) delete merged.lastSeen;
      if (merged.directorySlot === undefined) delete merged.directorySlot;
      const devices = existing
        ? state.accountDevices.map((d) =>
            d.npub === device.npub && sameAccount(d.account, device.account) ? merged : d,
          )
        : [...state.accountDevices, merged];
      persistAccountDevices(devices);
      return { accountDevices: devices };
    });
  },

  mergeAccountDevices(records, account) {
    set((state) => {
      const sameAccount = (a?: string, b?: string) => (a ?? "") === (b ?? "");
      const devices = [...state.accountDevices];
      for (const raw of records) {
        const rec: AccountDevice = account ? { ...raw, account } : raw;
        const i = devices.findIndex(
          (d) => d.npub === rec.npub && sameAccount(d.account, rec.account),
        );
        if (i < 0) {
          devices.push(rec);
          continue;
        }
        const existing = devices[i];
        const newer = (rec.updatedAt ?? 0) >= (existing.updatedAt ?? 0);
        const lastSeen = Math.max(existing.lastSeen ?? 0, rec.lastSeen ?? 0) || undefined;
        const next: AccountDevice = newer
          ? {
              ...existing,
              ...rec,
              directorySlot: existing.directorySlot ?? rec.directorySlot,
              updatedAt: Math.max(existing.updatedAt ?? 0, rec.updatedAt ?? 0),
              lastSeen,
              removed: rec.removed === true,
            }
          : {
              ...existing,
              directorySlot: existing.directorySlot ?? rec.directorySlot,
              lastSeen,
            };
        if (next.removed !== true) delete next.removed;
        if (next.lastSeen === undefined) delete next.lastSeen;
        if (next.directorySlot === undefined) delete next.directorySlot;
        devices[i] = next;
      }
      persistAccountDevices(devices);
      return { accountDevices: devices };
    });
  },

  setAIPanelOpen(open: boolean) {
    set({ aiPanelOpen: open });
  },

  addSavedPrompt(keyword, prompt) {
    const normalized = normalizePromptKeyword(keyword);
    if (!normalized) return false;
    let added = false;
    set((state) => {
      if (state.savedPrompts.some((p) => p.keyword === normalized)) return state;
      added = true;
      const savedPrompts = [
        ...state.savedPrompts,
        { id: crypto.randomUUID(), keyword: normalized, prompt },
      ];
      persistSavedPrompts(savedPrompts);
      return { savedPrompts };
    });
    return added;
  },

  updateSavedPrompt(id, patch) {
    set((state) => {
      const savedPrompts = state.savedPrompts.map((p) =>
        p.id === id
          ? {
              ...p,
              ...patch,
              keyword:
                patch.keyword !== undefined ? normalizePromptKeyword(patch.keyword) : p.keyword,
            }
          : p,
      );
      persistSavedPrompts(savedPrompts);
      return { savedPrompts };
    });
  },

  removeSavedPrompt(id) {
    set((state) => {
      const savedPrompts = state.savedPrompts.filter((p) => p.id !== id);
      persistSavedPrompts(savedPrompts);
      return { savedPrompts };
    });
  },
}));
