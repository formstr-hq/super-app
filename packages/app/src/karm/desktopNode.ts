/**
 * The desktop app talks to its own home node (the bundled sidecar) through the
 * node's admin API, with the token the app generated at launch.
 */
import { signerManager } from "@formstr/core";
import type { RelayLinkStatus } from "@formstr/nostr-transport";
import { invoke } from "@tauri-apps/api/core";

import { getTransportNpub } from "../ai/acp/transportIdentity";
import { npubToHex } from "../lib/npub";

import { isHomeNodeForgotten, rememberHomeNode, savedHomeNode } from "./homeNodeLink";
import { clearOwnerRemoved, wasOwnerRemoved } from "./ownerRemoval";
import { signOwnerRequest } from "./ownerRequest";
import { isDesktopApp } from "./platform";

interface HomeNodeInfo {
  adminUrl: string;
  adminToken: string;
  localRelay: string;
}

export interface Picture {
  emoji: string;
  name: string;
}

export interface NodeStatus {
  node: {
    npub: string;
    name: string;
    cwd: string | null;
    /** Public relays the node listens on (for other devices). */
    relays?: string[];
    localRelay: string | null;
    exposed: Array<{
      id: string;
      name: string;
      command: string;
      default: boolean;
      defaults?: Record<string, string>;
    }>;
    /** Installed agents that are too old for Karm. Not sent by older home nodes. */
    outdated?: Array<{ name: string; version: string; needs: string }>;
    configPath?: string;
  };
  /** Accounts on this computer, as npubs. Not sent by older home nodes. */
  owner?: string[] | null;
  /** An account waiting to be added on this computer. */
  ownerPending?: { npub: string; requestedAt: number } | null;
  /** Whether each relay really delivers to this computer. Not sent by older home nodes. */
  relayStatus?: Record<string, RelayLinkStatus>;
  /** An agent is working, or waiting for an answer. */
  busy?: boolean;
  devices: Array<{ npub: string; name?: string; platform?: string; addedAt?: string }>;
  sessions: Array<{ id: string; status: string; peerNpub: string }>;
}

export interface OwnerResult {
  ok: boolean;
  error?: string;
  owner?: string[] | null;
  pending?: { npub: string; requestedAt: number } | null;
  changed?: boolean;
  needsConfirmation?: boolean;
}

export interface PairStatus {
  offer: { link: string; expiresAt: number } | null;
  pending: { name: string; platform?: string; pictures: Picture[] } | null;
}

let info: Promise<HomeNodeInfo | null> | null = null;

export function homeNodeInfo(): Promise<HomeNodeInfo | null> {
  if (!isDesktopApp()) return Promise.resolve(null);
  info ??= invoke<HomeNodeInfo | null>("home_node_info").catch(() => null);
  return info;
}

export async function adminApi<T>(path: string, body?: unknown): Promise<T> {
  const node = await homeNodeInfo();
  if (!node) throw new Error("No home node on this computer");
  const res = await fetch(node.adminUrl + path, {
    method: body === undefined ? "GET" : "POST",
    headers: { authorization: `Bearer ${node.adminToken}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`Home node: ${res.status}`);
  return (await res.json()) as T;
}

/** Like adminApi, but returns the JSON body even for errors (e.g. `{ ok: false, error }`). */
export async function adminApiRaw<T extends { ok: boolean; error?: string } = OwnerResult>(
  path: string,
  body?: unknown,
): Promise<T> {
  const node = await homeNodeInfo();
  if (!node) return { ok: false, error: "No home node on this computer" } as T;
  const res = await fetch(node.adminUrl + path, {
    method: body === undefined ? "GET" : "POST",
    headers: { authorization: `Bearer ${node.adminToken}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return (await res.json().catch(() => ({ ok: false }))) as T;
}

/**
 * Connect this desktop app to its own home node: allowlist this window's
 * transport key (as "This computer") and point the agent at the node's local
 * relay. Retries while the node is still starting.
 */
export async function connectToOwnNode(): Promise<NodeStatus | null> {
  const node = await homeNodeInfo();
  if (!node) return null;
  for (let attempt = 0; attempt < 40; attempt++) {
    try {
      const status = await adminApi<NodeStatus>("/api/status");
      const me = getTransportNpub();
      if (!status.devices.some((d) => d.npub === me)) {
        await adminApi("/api/whitelist", {
          npub: me,
          action: "add",
          name: "This computer",
          platform: "desktop",
        });
      }
      // One "This computer": an earlier install or a dev build of the
      // desktop app connected itself with a different key.
      for (const d of status.devices)
        if (d.npub !== me && d.platform === "desktop" && d.name === "This computer")
          await adminApi("/api/whitelist", { npub: d.npub, action: "remove" }).catch(() => {});
      const current = savedHomeNode();
      const localRelay = node.localRelay ?? status.node.localRelay ?? "";
      // Forgotten under Connection details: reopening the app doesn't add it back.
      if (!isHomeNodeForgotten(status.node.npub))
        rememberHomeNode(
          {
            npub: status.node.npub,
            relays: localRelay ? [localRelay] : (status.node.relays ?? []),
            remoteRelays: status.node.relays ?? [],
            name: status.node.name,
            cwd: status.node.cwd ?? ".",
            agents: status.node.exposed.map((h) => ({ id: h.id, name: h.name })),
            devices: status.devices.map((d) => ({
              npub: d.npub,
              name: d.name,
              platform: d.platform,
              addedAt: d.addedAt,
            })),
            own: true,
            updatedAt: Date.now(),
          },
          !current, // first computer: use it; otherwise keep whichever one was chosen
        );
      return status;
    } catch {
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  return null;
}

/**
 * Signing in on the computer that runs Karm means that account is used here:
 * add it to this computer's own home node (signed by the account, confirmed on
 * this computer because this app is on it). It never touches device access.
 */
export async function ensureOwnNodeHasAccount(pubkey: string): Promise<boolean> {
  if (!isDesktopApp() || !pubkey) return false;
  if (!signerManager.getSignerIfAvailable()) return false;
  let status: NodeStatus;
  try {
    status = await adminApi<NodeStatus>("/api/status");
  } catch {
    return false;
  }
  const owners = new Set((status.owner ?? []).map((npub) => npubToHex(npub)).filter(Boolean));
  if (owners.has(pubkey.toLowerCase())) return true;
  if (wasOwnerRemoved(status.node.npub, pubkey)) return false;
  try {
    const event = await signOwnerRequest(status.node.npub);
    const result = await adminApiRaw<OwnerResult>("/api/owner", { event });
    if (!result.ok) return false;
    if (result.needsConfirmation) {
      if (!result.pending?.npub) return false;
      const confirmed = await adminApiRaw<OwnerResult>("/api/owner/confirm", {
        accept: true,
        npub: result.pending.npub,
      });
      if (confirmed.ok) clearOwnerRemoved(status.node.npub, pubkey);
      return confirmed.ok;
    }
    clearOwnerRemoved(status.node.npub, pubkey);
    return true;
  } catch {
    return false;
  }
}
