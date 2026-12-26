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
import { isHomeNodeForgotten, savedHomeNode, setActiveHomeNode } from "./homeNodeLink";
import { isDesktopApp } from "./platform";
import { setSignOutHandler } from "./signOut";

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

function publishedKey(account: string, npub: string): string {
  return `${account}:${npub}`;
}

function markPublished(account: string, npub: string, value: string): void {
  try {
    localStorage.setItem(
      PUBLISHED_KEY,
      JSON.stringify({ ...readPublished(), [publishedKey(account, npub)]: value }),
    );
  } catch {
    /* storage unavailable: publishing again next time is harmless */
  }
}

function alreadyPublished(account: string, node: HomeNodeLink): boolean {
  return readPublished()[publishedKey(account, node.npub)] === fingerprint(node);
}

async function activeAccount(): Promise<string | null> {
  const signer = signerManager.getSignerIfAvailable();
  if (!signer) return null;
  try {
    return await signer.getPublicKey();
  } catch {
    return null;
  }
}

/** Add what the account's directory knows without losing local details. */
export function mergeAccountNodes(records: HomeNodeLink[]): void {
  // The same computer can have leftover records under two slots (an old QR
  // pairing). Keep its newest one; an older one mustn't overwrite it.
  const newest = new Map<string, HomeNodeLink>();
  for (const rec of records) {
    if (isHomeNodeForgotten(rec.npub)) continue;
    const prev = newest.get(rec.npub);
    if (!prev || (rec.updatedAt ?? 0) >= (prev.updatedAt ?? 0)) newest.set(rec.npub, rec);
  }
  for (const rec of newest.values()) {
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
export async function publishOwnNodes(): Promise<boolean> {
  const account = await activeAccount();
  if (!account) return false;
  let all = true;
  for (const node of useSettingsStore.getState().homeNodes.filter((n) => n.own)) {
    if (alreadyPublished(account, node)) continue;
    const ok = await publishNodeRecord(node);
    if (ok) markPublished(account, node.npub, fingerprint(node));
    else all = false;
  }
  return all;
}

/** Publish a node just paired while signed in, so the account's other devices find it too. */
export async function publishPairedNode(node: HomeNodeLink): Promise<void> {
  const account = await activeAccount();
  if (!account) return;
  // Pairing an already-known computer must update its existing record, not
  // create a second slot for the same computer.
  const stored = useSettingsStore.getState().homeNodes.find((n) => n.npub === node.npub);
  const link = stored ?? node;
  if (alreadyPublished(account, link)) return;
  if (await publishNodeRecord(link)) markPublished(account, link.npub, fingerprint(link));
}

let syncing: Promise<void> | null = null;
let syncingFor: string | null = null;
let retryTimer: ReturnType<typeof setTimeout> | undefined;

function stopRetry(): void {
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = undefined;
}

function retryLater(): void {
  if (retryTimer) return;
  retryTimer = setTimeout(() => {
    retryTimer = undefined;
    const { pubkey, locked, isLoggedIn } = useAuthStore.getState();
    if (pubkey && isLoggedIn && !locked) resyncAccount();
  }, 15_000);
  (retryTimer as { unref?: () => void }).unref?.();
}

/** Read the account's directory, publish this computer, and connect if there's one to use. */
export function syncAccount(pubkey: string): Promise<void> {
  if (syncing) {
    if (syncingFor === pubkey) return syncing;
    return syncing.catch(() => {}).then(() => syncAccount(pubkey));
  }
  syncingFor = pubkey;
  const holder: { promise?: Promise<void> } = {};
  const run = (async () => {
    try {
      const records = await fetchAccountNodes(pubkey);
      mergeAccountNodes(records);
      if (isDesktopApp()) await ensureOwnNodeHasAccount(pubkey);
      const published = await publishOwnNodes();
      if (published) stopRetry();
      else retryLater();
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
      if (syncing === holder.promise) {
        syncing = null;
        syncingFor = null;
      }
    }
  })();
  holder.promise = run;
  syncing = run;
  return run;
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
  const unsubscribeAuth = useAuthStore.subscribe(() => checkAuth());
  const clearSignOut = setSignOutHandler(() => {
    stopRetry();
    useAgentStore.getState().disconnect();
  });
  const onOnline = () => resyncAccount();
  window.addEventListener("online", onOnline);
  checkAuth();
  return () => {
    unsubscribeAuth();
    clearSignOut();
    window.removeEventListener("online", onOnline);
    stopRetry();
  };
}

/** Run the account sync again (e.g. after this desktop's own node finished starting). */
export function resyncAccount(): void {
  const run = () => checkAuth(true);
  if (syncing) void syncing.finally(run);
  else run();
}
