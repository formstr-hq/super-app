/**
 * Signing in brings this device's computers with it: the account's home-node
 * directory is read, new computers are added, this desktop's own computer (if
 * any) is published, and the agent connects by itself.
 */
import { signerManager } from "@formstr/core";

import { useAuthStore } from "../stores/authStore";
import { useSettingsStore, type HomeNodeLink } from "../stores/settingsStore";

import { useAgentStore } from "./agentStore";
import { ensureOwnNodeHasAccount } from "./desktopNode";
import { fetchAccountNodes, publishNodeRecord } from "./homeNodeDirectory";
import { savedHomeNode, setActiveHomeNode } from "./homeNodeLink";
import { isDesktopApp } from "./platform";

const PUBLISHED_KEY = "karm:home-node-published";

function fingerprint(node: HomeNodeLink): string {
  const relays = node.remoteRelays?.length ? node.remoteRelays : node.relays;
  return JSON.stringify({
    npub: node.npub,
    relays,
    name: node.name,
    cwd: node.cwd,
    agents: node.agents ?? [],
  });
}

function readPublished(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(PUBLISHED_KEY) ?? "{}") as Record<string, string>;
  } catch {
    return {};
  }
}

function markPublished(npub: string, value: string): void {
  try {
    localStorage.setItem(PUBLISHED_KEY, JSON.stringify({ ...readPublished(), [npub]: value }));
  } catch {
    /* storage unavailable: publishing again next time is harmless */
  }
}

function alreadyPublished(node: HomeNodeLink): boolean {
  return readPublished()[node.npub] === fingerprint(node);
}

/** Add what the account's directory knows without losing local details. */
export function mergeAccountNodes(records: HomeNodeLink[]): void {
  const sorted = [...records].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  for (const rec of sorted) {
    const store = useSettingsStore.getState();
    const existing = store.homeNodes.find((n) => n.npub === rec.npub);
    if (!existing) {
      store.upsertHomeNode({ ...rec, trusted: false }, { activate: false });
      continue;
    }
    const next: HomeNodeLink = {
      ...existing,
      name: rec.name || existing.name,
      cwd: rec.cwd || existing.cwd,
      agents: rec.agents ?? existing.agents,
      directorySlot: existing.directorySlot ?? rec.directorySlot,
      updatedAt: Math.max(existing.updatedAt ?? 0, rec.updatedAt ?? 0),
    };
    // Own computer keeps its fast local relay; other devices use the advertised ones.
    if (existing.own) next.remoteRelays = rec.relays.length ? rec.relays : existing.remoteRelays;
    else if (rec.relays.length) next.relays = rec.relays;
    store.upsertHomeNode(next, { activate: false });
  }
}

/** Publish this desktop's own computer under the signed-in account, once per change. */
export async function publishOwnNodes(): Promise<void> {
  const nodes = useSettingsStore.getState().homeNodes.filter((n) => n.own);
  for (const node of nodes) {
    if (alreadyPublished(node)) continue;
    const ok = await publishNodeRecord(node);
    if (ok) markPublished(node.npub, fingerprint(node));
  }
}

/** Publish a node just paired while signed in, so the account's other devices find it too. */
export async function publishPairedNode(node: HomeNodeLink): Promise<void> {
  if (alreadyPublished(node)) return;
  if (await publishNodeRecord(node)) markPublished(node.npub, fingerprint(node));
}

let syncing: Promise<void> | null = null;

/** Read the account's directory, publish this computer, and connect if there's one to use. */
export function syncAccount(pubkey: string): Promise<void> {
  if (syncing) return syncing;
  syncing = (async () => {
    try {
      const records = await fetchAccountNodes(pubkey);
      mergeAccountNodes(records);
      if (isDesktopApp()) await ensureOwnNodeHasAccount(pubkey);
      await publishOwnNodes();
      // Pick a computer if none is in use yet.
      const s = useSettingsStore.getState();
      if (!s.activeHomeNodeNpub || !s.homeNodes.some((n) => n.npub === s.activeHomeNodeNpub)) {
        const pick = [...s.homeNodes].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))[0];
        if (pick) setActiveHomeNode(pick.npub);
      }
      const agent = useAgentStore.getState();
      if (savedHomeNode() && (agent.status === "idle" || agent.status === "unpaired"))
        void agent.connect();
    } finally {
      syncing = null;
    }
  })();
  return syncing;
}

let lastAccount: string | null = null;

function checkAuth(force = false): void {
  const { pubkey, locked, isLoggedIn } = useAuthStore.getState();
  if (!pubkey || !isLoggedIn || locked || !signerManager.getSignerIfAvailable()) {
    lastAccount = null;
    return;
  }
  if (!force && lastAccount === pubkey) return;
  lastAccount = pubkey;
  void syncAccount(pubkey);
}

/** Call once at startup. Runs when a signed-in account is unlocked. */
export function startHomeNodeSync(): () => void {
  const unsubscribe = useAuthStore.subscribe(() => checkAuth());
  checkAuth();
  return unsubscribe;
}

/** Run the account sync again (e.g. after this desktop's own node finished starting). */
export function resyncAccount(): void {
  const run = () => checkAuth(true);
  if (syncing) void syncing.finally(run);
  else run();
}
