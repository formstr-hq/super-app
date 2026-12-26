/**
 * The signed-in account's list of home nodes, synced across its devices.
 *
 * Each computer gets one addressable, self-encrypted event (NIP-78, kind
 * 30078): its public node npub, relays, name, work folder and agents. Any
 * device signed in as the account can read it and connect — no npubs to copy.
 */
import {
  MODULE_DEFAULT_RELAYS,
  mainRelays,
  nip44SelfDecrypt,
  nip44SelfEncrypt,
  nostrRuntime,
  signerManager,
} from "@formstr/core";
import { nip19, type Event } from "nostr-tools";

import { useSettingsStore, type HomeNodeLink } from "../stores/settingsStore";

export const HOME_NODE_EVENT_KIND = 30078;
export const HOME_NODE_DTAG_PREFIX = "karm:home-node:";

/**
 * An opaque id for a computer's directory record. It must not be derived from
 * the node's npub: relays see the d tag in clear, so the npub stays inside the
 * encrypted content only.
 */
export function newDirectorySlot(): string {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return globalThis.btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

interface NodeRecord {
  version: 1;
  npub: string;
  relays: string[];
  name: string;
  cwd: string;
  agents?: Array<{ id: string; name: string }>;
  updatedAt: number;
}

/** Relays that keep NIP-78 app data: the reliable main ones. */
export function directoryRelays(): string[] {
  const all = [...new Set(Object.values(MODULE_DEFAULT_RELAYS).flat())];
  const main = mainRelays(all);
  return main.length ? main : all.slice(0, 2);
}

function isNpub(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    return nip19.decode(value).type === "npub";
  } catch {
    return false;
  }
}

function recordOf(value: unknown): NodeRecord | null {
  if (!value || typeof value !== "object") return null;
  const r = value as Partial<NodeRecord>;
  if (r.version !== 1 || !isNpub(r.npub) || !Array.isArray(r.relays)) return null;
  const relays = r.relays.filter((x): x is string => typeof x === "string");
  return {
    version: 1,
    npub: r.npub,
    relays,
    name: typeof r.name === "string" && r.name ? r.name : "your computer",
    cwd: typeof r.cwd === "string" && r.cwd ? r.cwd : ".",
    agents: Array.isArray(r.agents)
      ? r.agents.filter(
          (a): a is { id: string; name: string } =>
            !!a && typeof a.id === "string" && typeof a.name === "string",
        )
      : undefined,
    updatedAt: typeof r.updatedAt === "number" ? r.updatedAt : Date.now(),
  };
}

/** Read the account's directory records from its relay events, newest per d tag. */
export function recordsFromEvents(events: Event[]): Array<{ slot: string; ev: Event }> {
  const newest = new Map<string, Event>();
  for (const ev of events) {
    if (ev.kind !== HOME_NODE_EVENT_KIND) continue;
    const d = ev.tags.find((t) => t[0] === "d")?.[1];
    if (!d?.startsWith(HOME_NODE_DTAG_PREFIX)) continue;
    const slot = d.slice(HOME_NODE_DTAG_PREFIX.length);
    if (!slot) continue;
    const prev = newest.get(slot);
    if (!prev || ev.created_at > prev.created_at) newest.set(slot, ev);
  }
  return [...newest.entries()].map(([slot, ev]) => ({ slot, ev }));
}

/** Decrypt directory events into home-node links. */
export async function decodeNodeRecords(events: Event[]): Promise<HomeNodeLink[]> {
  const signer = signerManager.getSignerIfAvailable();
  if (!signer?.nip44Decrypt) return [];
  const out: HomeNodeLink[] = [];
  for (const { slot, ev } of recordsFromEvents(events)) {
    try {
      const text = await nip44SelfDecrypt(signer, ev.content);
      const record = recordOf(JSON.parse(text));
      if (!record) continue;
      out.push({
        npub: record.npub,
        relays: record.relays,
        name: record.name,
        cwd: record.cwd,
        agents: record.agents,
        // Older records put the npub in the d tag; drop it so the next publish
        // gets an opaque slot instead.
        directorySlot: slot === record.npub ? undefined : slot,
        updatedAt: record.updatedAt,
      });
    } catch {
      /* encrypted for another account, or not ours */
    }
  }
  return out;
}

/**
 * Fetch the signed-in account's home nodes. Never prompts: returns [] when
 * locked, unsupported, or no relay answers.
 */
export async function fetchAccountNodes(pubkey: string): Promise<HomeNodeLink[]> {
  const signer = signerManager.getSignerIfAvailable();
  if (!signer?.nip44Decrypt) return [];
  let events: Event[];
  try {
    events = await nostrRuntime.querySync(
      directoryRelays(),
      { kinds: [HOME_NODE_EVENT_KIND], authors: [pubkey] },
      6_000,
    );
  } catch {
    return [];
  }
  return decodeNodeRecords(events);
}

/** Publish (or update) one computer's record under the signed-in account. */
export async function publishNodeRecord(link: HomeNodeLink): Promise<boolean> {
  const signer = signerManager.getSignerIfAvailable();
  if (!signer?.nip44Encrypt) return false;
  let me: string;
  try {
    me = await signer.getPublicKey();
  } catch {
    return false;
  }
  const relays = (link.remoteRelays?.length ? link.remoteRelays : link.relays).filter((r) =>
    /^wss?:\/\//.test(r),
  );
  if (!relays.length) return false;
  const slot = link.directorySlot || newDirectorySlot();
  const record: NodeRecord = {
    version: 1,
    npub: link.npub,
    relays,
    name: link.name,
    cwd: link.cwd,
    agents: link.agents,
    updatedAt: link.updatedAt ?? Date.now(),
  };
  try {
    const content = await nip44SelfEncrypt(signer, JSON.stringify(record));
    const signed = await signer.signEvent({
      kind: HOME_NODE_EVENT_KIND,
      created_at: Math.floor(Date.now() / 1000),
      tags: [["d", `${HOME_NODE_DTAG_PREFIX}${slot}`]],
      content,
    });
    // The signer knows the account's pubkey; only publish events from it.
    if (signed.pubkey !== me) return false;
    await nostrRuntime.publish(directoryRelays(), signed, 6_000);
    // Keep the slot so later updates replace this record instead of adding another.
    const current = useSettingsStore.getState().homeNodes.find((n) => n.npub === link.npub);
    if (current && current.directorySlot !== slot)
      useSettingsStore
        .getState()
        .upsertHomeNode({ ...current, directorySlot: slot }, { activate: false });
    return true;
  } catch {
    return false;
  }
}

/** A publish is only needed when something about the node changed. */
export function sameNodeRecord(a: HomeNodeLink, b: HomeNodeLink): boolean {
  const agents = (n: HomeNodeLink) => JSON.stringify(n.agents ?? []);
  return (
    a.npub === b.npub &&
    a.name === b.name &&
    a.cwd === b.cwd &&
    JSON.stringify(a.relays) === JSON.stringify(b.relays) &&
    agents(a) === agents(b)
  );
}
