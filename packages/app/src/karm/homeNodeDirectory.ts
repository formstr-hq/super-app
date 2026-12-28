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
  SharedRelays,
  signerManager,
} from "@formstr/core";
import { NODE_PRESENCE_DTAG, NODE_PRESENCE_KIND } from "@formstr/nostr-transport";
import { nip19, type Event } from "nostr-tools";

import {
  useSettingsStore,
  type AccountDevice,
  type HomeNodeDevice,
  type HomeNodeLink,
} from "../stores/settingsStore";

export const HOME_NODE_EVENT_KIND = 30078;
export const HOME_NODE_DTAG_PREFIX = "karm:home-node:";
export const DEVICE_DTAG_PREFIX = "karm:device:";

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
  devices?: HomeNodeDevice[];
  updatedAt: number;
}

/** Relays that keep NIP-78 app data: the reliable main ones. */
export function directoryRelays(): string[] {
  const all = [...new Set(Object.values(MODULE_DEFAULT_RELAYS).flat())];
  const main = mainRelays(all);
  return main.length ? main : all.slice(0, 2);
}

/** Waits for a relay to take the record, unlike the app-wide runtime's best-effort publish. */
const directoryNet = new SharedRelays({
  relays: directoryRelays(),
  main: mainRelays(directoryRelays()),
});

function isNpub(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    return nip19.decode(value).type === "npub";
  } catch {
    return false;
  }
}

function devicesOf(value: unknown): HomeNodeDevice[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: HomeNodeDevice[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const d = item as Partial<HomeNodeDevice>;
    if (!isNpub(d.npub)) continue;
    out.push({
      npub: d.npub,
      name: typeof d.name === "string" && d.name ? d.name : undefined,
      platform: typeof d.platform === "string" && d.platform ? d.platform : undefined,
      addedAt: typeof d.addedAt === "string" && d.addedAt ? d.addedAt : undefined,
    });
  }
  return out;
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
    devices: devicesOf(r.devices),
    updatedAt: typeof r.updatedAt === "number" ? r.updatedAt : Date.now(),
  };
}

interface DeviceRecord {
  version: 1;
  npub: string;
  name: string;
  platform?: string;
  lastSeen?: number;
  removed?: boolean;
  updatedAt: number;
}

function deviceRecordOf(value: unknown): DeviceRecord | null {
  if (!value || typeof value !== "object") return null;
  const r = value as Partial<DeviceRecord>;
  if (r.version !== 1 || !isNpub(r.npub)) return null;
  return {
    version: 1,
    npub: r.npub,
    name: typeof r.name === "string" && r.name ? r.name : "A device",
    platform: typeof r.platform === "string" && r.platform ? r.platform : undefined,
    lastSeen: typeof r.lastSeen === "number" ? r.lastSeen : undefined,
    removed: r.removed === true ? true : undefined,
    updatedAt: typeof r.updatedAt === "number" ? r.updatedAt : Date.now(),
  };
}

/** Read one kind of directory record from relay events, newest per d tag. */
function recordsWithPrefix(events: Event[], prefix: string): Array<{ slot: string; ev: Event }> {
  const newest = new Map<string, Event>();
  for (const ev of events) {
    if (ev.kind !== HOME_NODE_EVENT_KIND) continue;
    const d = ev.tags.find((t) => t[0] === "d")?.[1];
    if (!d?.startsWith(prefix)) continue;
    const slot = d.slice(prefix.length);
    if (!slot) continue;
    const prev = newest.get(slot);
    if (!prev || ev.created_at > prev.created_at) newest.set(slot, ev);
  }
  return [...newest.entries()].map(([slot, ev]) => ({ slot, ev }));
}

/** Read the account's home-node directory records, newest per d tag. */
export function recordsFromEvents(events: Event[]): Array<{ slot: string; ev: Event }> {
  return recordsWithPrefix(events, HOME_NODE_DTAG_PREFIX);
}

/** Read the account's device directory records, newest per d tag. */
export function deviceRecordsFromEvents(events: Event[]): Array<{ slot: string; ev: Event }> {
  return recordsWithPrefix(events, DEVICE_DTAG_PREFIX);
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
        devices: record.devices,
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

/** Decrypt device directory events into the account's devices. */
export async function decodeDeviceRecords(events: Event[]): Promise<AccountDevice[]> {
  const signer = signerManager.getSignerIfAvailable();
  if (!signer?.nip44Decrypt) return [];
  const out: AccountDevice[] = [];
  for (const { slot, ev } of deviceRecordsFromEvents(events)) {
    try {
      const text = await nip44SelfDecrypt(signer, ev.content);
      const record = deviceRecordOf(JSON.parse(text));
      if (!record) continue;
      out.push({
        npub: record.npub,
        name: record.name,
        platform: record.platform,
        lastSeen: record.lastSeen ?? record.updatedAt,
        removed: record.removed,
        directorySlot: slot === record.npub ? undefined : slot,
        updatedAt: record.updatedAt,
      });
    } catch {
      /* encrypted for another account, or not ours */
    }
  }
  return out;
}

async function queryDirectoryEvents(pubkey: string): Promise<Event[]> {
  const signer = signerManager.getSignerIfAvailable();
  if (!signer?.nip44Decrypt) return [];
  try {
    directoryNet.wake();
    return await directoryNet.querySync(
      directoryRelays(),
      { kinds: [HOME_NODE_EVENT_KIND], authors: [pubkey] },
      6_000,
    );
  } catch {
    return [];
  }
}

/**
 * Fetch the signed-in account's home nodes. Never prompts: returns [] when
 * locked, unsupported, or no relay answers.
 */
export async function fetchAccountNodes(pubkey: string): Promise<HomeNodeLink[]> {
  return decodeNodeRecords(await queryDirectoryEvents(pubkey));
}

/** Fetch both home nodes and signed-in devices with one relay query. */
export async function fetchAccountDirectory(
  pubkey: string,
): Promise<{ nodes: HomeNodeLink[]; devices: AccountDevice[] }> {
  const events = await queryDirectoryEvents(pubkey);
  return {
    nodes: await decodeNodeRecords(events),
    devices: await decodeDeviceRecords(events),
  };
}

/** Latest public heartbeat time per home-node npub, from presence events. */
export function presenceFromEvents(events: Event[]): Record<string, number> {
  const latest: Record<string, number> = {};
  for (const ev of events) {
    if (ev.kind !== NODE_PRESENCE_KIND) continue;
    if (!ev.tags.some((t) => t[0] === "d" && t[1] === NODE_PRESENCE_DTAG)) continue;
    let npub: string;
    try {
      npub = nip19.npubEncode(ev.pubkey);
    } catch {
      continue;
    }
    const at = ev.created_at * 1000;
    if (!latest[npub] || at > latest[npub]) latest[npub] = at;
  }
  return latest;
}

/**
 * Ask the relays for each known home node's latest public heartbeat. A frozen
 * or stopped node stops replacing its event, so its timestamp goes stale.
 */
export async function fetchNodePresence(
  nodes: Array<Pick<HomeNodeLink, "npub" | "relays" | "remoteRelays">>,
): Promise<Record<string, number>> {
  const wanted: Array<{ npub: string; hex: string }> = [];
  for (const node of nodes) {
    try {
      const decoded = nip19.decode(node.npub);
      if (decoded.type === "npub") wanted.push({ npub: node.npub, hex: decoded.data });
    } catch {
      /* not a valid npub */
    }
  }
  if (!wanted.length) return {};
  const relays = [
    ...new Set([
      ...nodes.flatMap((n) => (n.remoteRelays?.length ? n.remoteRelays : n.relays)),
      ...directoryRelays(),
    ]),
  ].filter((r) => /^wss?:\/\//.test(r));
  if (!relays.length) return {};
  try {
    directoryNet.wake();
    const events = await directoryNet.querySync(
      relays,
      { kinds: [NODE_PRESENCE_KIND], authors: wanted.map((w) => w.hex) },
      4_000,
    );
    return presenceFromEvents(events);
  } catch {
    return {};
  }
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
  const current = useSettingsStore.getState().homeNodes.find((n) => n.npub === link.npub);
  const slot = link.directorySlot || current?.directorySlot || newDirectorySlot();
  const record: NodeRecord = {
    version: 1,
    npub: link.npub,
    relays,
    name: link.name,
    cwd: link.cwd,
    agents: link.agents,
    devices: link.devices,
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
    directoryNet.wake();
    await directoryNet.publish(directoryRelays(), signed);
    // Keep the slot so later updates replace this record instead of adding another.
    const latest = useSettingsStore.getState().homeNodes.find((n) => n.npub === link.npub);
    if (latest && latest.directorySlot !== slot)
      useSettingsStore
        .getState()
        .upsertHomeNode({ ...latest, directorySlot: slot }, { activate: false });
    return true;
  } catch {
    return false;
  }
}

/** Publish (or update) this device's record under the signed-in account. */
export async function publishDeviceRecord(device: AccountDevice): Promise<boolean> {
  const signer = signerManager.getSignerIfAvailable();
  if (!signer?.nip44Encrypt) return false;
  if (!isNpub(device.npub)) return false;
  let me: string;
  try {
    me = await signer.getPublicKey();
  } catch {
    return false;
  }
  const sameAccount = (a?: string, b?: string) => (a ?? "") === (b ?? "");
  const current = useSettingsStore
    .getState()
    .accountDevices.find((d) => d.npub === device.npub && sameAccount(d.account, device.account));
  const slot = device.directorySlot || current?.directorySlot || newDirectorySlot();
  const record: DeviceRecord = {
    version: 1,
    npub: device.npub,
    name: device.name || "A device",
    platform: device.platform,
    lastSeen: device.lastSeen ?? device.updatedAt ?? Date.now(),
    removed: device.removed === true ? true : undefined,
    updatedAt: device.updatedAt ?? Date.now(),
  };
  try {
    const content = await nip44SelfEncrypt(signer, JSON.stringify(record));
    const signed = await signer.signEvent({
      kind: HOME_NODE_EVENT_KIND,
      created_at: Math.floor(Date.now() / 1000),
      tags: [["d", `${DEVICE_DTAG_PREFIX}${slot}`]],
      content,
    });
    if (signed.pubkey !== me) return false;
    directoryNet.wake();
    await directoryNet.publish(directoryRelays(), signed);
    const latest = useSettingsStore
      .getState()
      .accountDevices.find((d) => d.npub === device.npub && sameAccount(d.account, device.account));
    if (latest && latest.directorySlot !== slot)
      useSettingsStore.getState().upsertAccountDevice({ ...latest, directorySlot: slot });
    return true;
  } catch {
    return false;
  }
}

/** A publish is only needed when something about the node changed. */
export function sameNodeRecord(a: HomeNodeLink, b: HomeNodeLink): boolean {
  const agents = (n: HomeNodeLink) => JSON.stringify(n.agents ?? []);
  const devices = (n: HomeNodeLink) => JSON.stringify(n.devices ?? []);
  return (
    a.npub === b.npub &&
    a.name === b.name &&
    a.cwd === b.cwd &&
    JSON.stringify(a.relays) === JSON.stringify(b.relays) &&
    agents(a) === agents(b) &&
    devices(a) === devices(b)
  );
}

/** A device publish is only needed when its name or platform changed. */
export function sameDeviceRecord(a: AccountDevice, b: AccountDevice): boolean {
  return a.npub === b.npub && a.name === b.name && a.platform === b.platform;
}
