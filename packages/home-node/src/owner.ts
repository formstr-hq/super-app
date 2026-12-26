/**
 * Accounts on this computer. The config stores their public keys only.
 *
 * Adding an account takes a Nostr event signed by that account and a yes on
 * this computer. Removing one happens on this computer too. An account on the
 * list may connect its signed-in devices here without a QR code (a short-lived
 * grant adds each device to the allowlist); paired devices keep working too.
 */
import type { IncomingMessage, ServerResponse } from "node:http";

import { nip19 } from "nostr-tools";
import { verifyEvent } from "nostr-tools/pure";

import { json, readJson } from "./admin/server.js";
import { addOwner, decodePublicKey, removeOwner, type ResolvedConfig } from "./config.js";
import type { HomeNodeState } from "./state.js";

/** NIP-98 HTTP auth kind, used here for a signed admin request. */
export const OWNER_EVENT_KIND = 27235;
export const OWNER_REQUEST_PATH = "/api/owner";
export const OWNER_REQUEST_ACTION = "set-owner";
/** How old (either side of now) a signed owner request may be. */
export const OWNER_REQUEST_MAX_AGE_SECONDS = 5 * 60;

export interface OwnerRequestTemplate {
  kind: number;
  created_at: number;
  tags: string[][];
  content: string;
}

/**
 * The event an account signs to be added to this computer. `p` binds the event
 * to this node, `u`/`method`/`action` bind it to this operation, and the
 * timestamp stops an old signature from being reused.
 */
export function ownerRequestTemplate(
  nodePubkey: string,
  createdAt = Math.floor(Date.now() / 1000),
): OwnerRequestTemplate {
  return {
    kind: OWNER_EVENT_KIND,
    created_at: createdAt,
    tags: [
      ["u", OWNER_REQUEST_PATH],
      ["method", "POST"],
      ["action", OWNER_REQUEST_ACTION],
      ["p", nodePubkey],
    ],
    content: "",
  };
}

/** Check the signed request and return the account's hex public key. Throws on anything wrong. */
export function verifyOwnerRequest(
  value: unknown,
  nodePubkey: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): { pubkey: string } {
  if (!value || typeof value !== "object") throw new Error("a signed request is required");
  const e = value as Record<string, unknown>;
  if (e.kind === undefined) throw new Error("a signed request is required");
  if (e.kind !== OWNER_EVENT_KIND) throw new Error("not an owner request");
  if (typeof e.pubkey !== "string" || !/^[0-9a-f]{64}$/i.test(e.pubkey))
    throw new Error("the request has no valid account public key");
  if (typeof e.created_at !== "number" || !Number.isInteger(e.created_at))
    throw new Error("the request has no timestamp");
  if (typeof e.content !== "string" || typeof e.id !== "string" || typeof e.sig !== "string")
    throw new Error("the request is not a signed event");
  if (
    !Array.isArray(e.tags) ||
    !e.tags.every((tag) => Array.isArray(tag) && tag.every((part) => typeof part === "string"))
  )
    throw new Error("the request has invalid tags");
  if (Math.abs(nowSeconds - e.created_at) > OWNER_REQUEST_MAX_AGE_SECONDS)
    throw new Error("the signed request expired");
  const tags = e.tags as string[][];
  const hasTag = (key: string, value: string) =>
    tags.some((tag) => tag[0] === key && tag[1] === value);
  if (
    !hasTag("u", OWNER_REQUEST_PATH) ||
    !hasTag("method", "POST") ||
    !hasTag("action", OWNER_REQUEST_ACTION) ||
    !hasTag("p", nodePubkey)
  )
    throw new Error("this request is for a different node or action");
  let ok = false;
  try {
    ok = verifyEvent(e as Parameters<typeof verifyEvent>[0]);
  } catch {
    ok = false;
  }
  if (!ok) throw new Error("the request's signature is not valid");
  return { pubkey: e.pubkey.toLowerCase() };
}

/** A device asking to connect because an account on this computer signed this. */
export const DEVICE_ACCESS_PATH = "/api/device-access";
export const DEVICE_ACCESS_ACTION = "add-device";

/**
 * An account on this computer lets a device connect without a QR code: the
 * event is bound to this node (`p`) and the device's transport key (`d`), to
 * this action, and expires quickly. Returns the signing account's public key.
 */
export function verifyDeviceGrant(
  value: unknown,
  nodePubkey: string,
  devicePubkey: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): { pubkey: string } {
  if (!value || typeof value !== "object") throw new Error("a signed grant is required");
  const e = value as Record<string, unknown>;
  if (e.kind !== OWNER_EVENT_KIND) throw new Error("not a device grant");
  if (typeof e.pubkey !== "string" || !/^[0-9a-f]{64}$/i.test(e.pubkey))
    throw new Error("the grant has no valid account public key");
  if (typeof e.created_at !== "number" || !Number.isInteger(e.created_at))
    throw new Error("the grant has no timestamp");
  if (typeof e.content !== "string" || typeof e.id !== "string" || typeof e.sig !== "string")
    throw new Error("the grant is not a signed event");
  if (
    !Array.isArray(e.tags) ||
    !e.tags.every((tag) => Array.isArray(tag) && tag.every((part) => typeof part === "string"))
  )
    throw new Error("the grant has invalid tags");
  if (Math.abs(nowSeconds - e.created_at) > OWNER_REQUEST_MAX_AGE_SECONDS)
    throw new Error("the signed grant expired");
  const tags = e.tags as string[][];
  const hasTag = (key: string, value: string) =>
    tags.some((tag) => tag[0] === key && tag[1] === value);
  if (
    !hasTag("u", DEVICE_ACCESS_PATH) ||
    !hasTag("method", "POST") ||
    !hasTag("action", DEVICE_ACCESS_ACTION) ||
    !hasTag("p", nodePubkey) ||
    !hasTag("d", devicePubkey)
  )
    throw new Error("this grant is for a different node, device or action");
  let ok = false;
  try {
    ok = verifyEvent(e as Parameters<typeof verifyEvent>[0]);
  } catch {
    ok = false;
  }
  if (!ok) throw new Error("the grant's signature is not valid");
  return { pubkey: e.pubkey.toLowerCase() };
}

export interface PendingOwner {
  npub: string;
  requestedAt: number;
}

interface PendingOwnerState extends PendingOwner {
  pubkey: string;
}

export interface OwnerRequestResult {
  ok: true;
  /** Accounts on this computer, as npubs. */
  owner: string[];
  pending: PendingOwner | null;
  /** True when a change was applied right away. Adding always needs confirmation. */
  changed: boolean;
  /** True when adding the account is waiting for confirmation on this computer. */
  needsConfirmation: boolean;
}

export interface OwnerDeps {
  cfg: ResolvedConfig;
  nodePubkey: string;
  state: HomeNodeState;
}

export class Owner {
  private pending: PendingOwnerState | null = null;

  constructor(private readonly deps: OwnerDeps) {}

  private ownerNpubs(): string[] {
    return [...(this.deps.cfg.owners ?? [])].map((hex) => nip19.npubEncode(hex));
  }

  status(): { owner: string[]; pending: PendingOwner | null } {
    return {
      owner: this.ownerNpubs(),
      pending: this.pending
        ? { npub: this.pending.npub, requestedAt: this.pending.requestedAt }
        : null,
    };
  }

  /**
   * A signed request from an account asking to be added to this computer. It
   * stays pending until the person confirms it on the computer.
   */
  request(event: unknown, claims: unknown[] = []): OwnerRequestResult {
    const { pubkey } = verifyOwnerRequest(event, this.deps.nodePubkey);
    const npub = nip19.npubEncode(pubkey);
    for (const claimed of claims) {
      if (claimed === undefined || claimed === null || claimed === "") continue;
      if (typeof claimed !== "string" || (claimed !== pubkey && claimed !== npub))
        throw new Error("the signed request is for a different account");
    }

    if (this.deps.cfg.owners?.has(pubkey)) {
      return {
        ok: true,
        owner: this.ownerNpubs(),
        pending: this.status().pending,
        changed: false,
        needsConfirmation: false,
      };
    }

    this.pending = { pubkey, npub, requestedAt: Date.now() };
    this.deps.state.emit("change");
    return {
      ok: true,
      owner: this.ownerNpubs(),
      pending: { npub, requestedAt: this.pending.requestedAt },
      changed: false,
      needsConfirmation: true,
    };
  }

  /**
   * Confirm (or decline) the pending account on this computer. The caller says
   * which account they saw; refuse if the waiting request changed meanwhile.
   */
  confirm(accept: boolean, expected?: string): { ok: true; owner: string[]; pending: null } {
    const pending = this.pending;
    if (!pending) throw new Error("nothing to confirm");
    if (expected !== undefined) {
      const expectedHex = decodePublicKey(expected);
      if (expectedHex !== pending.pubkey)
        throw new Error("the waiting request is for a different account");
    }
    this.pending = null;
    if (accept) addOwner(this.deps.cfg, pending.pubkey);
    this.deps.state.emit("change");
    return { ok: true, owner: this.ownerNpubs(), pending: null };
  }

  /** Remove an account on this computer. */
  remove(pubkey: string): { ok: true; owner: string[]; pending: PendingOwner | null } {
    const hex = decodePublicKey(pubkey);
    if (!this.deps.cfg.owners?.has(hex)) throw new Error("that account isn't on this computer");
    const removed = removeOwner(this.deps.cfg, hex);
    if (this.pending?.pubkey === removed) this.pending = null;
    this.deps.state.emit("change");
    return { ok: true, owner: this.ownerNpubs(), pending: this.status().pending };
  }

  /**
   * Admin API routes: GET /api/owner, POST /api/owner (signed add request),
   * POST /api/owner/confirm, POST /api/owner/remove.
   */
  routes = (req: IncomingMessage, res: ServerResponse, url: URL): boolean => {
    if (req.method === "GET" && url.pathname === "/api/owner") {
      json(res, 200, this.status());
      return true;
    }
    if (req.method === "POST" && url.pathname === "/api/owner") {
      void readJson(req).then((body) => {
        try {
          // Normally `{ event }`; also accept the signed event itself as the body.
          const event =
            body.event ?? (typeof body.kind === "number" && Array.isArray(body.tags) ? body : null);
          const result = this.request(event, [body.npub, body.pubkey, body.owner]);
          json(res, 200, result);
        } catch (e) {
          json(res, 400, { ok: false, error: (e as Error).message });
        }
      });
      return true;
    }
    if (req.method === "POST" && url.pathname === "/api/owner/confirm") {
      void readJson(req).then((body) => {
        try {
          const target = body.npub ?? body.pubkey ?? body.owner;
          if (typeof target !== "string" || !target.trim())
            throw new Error("which account are you confirming?");
          json(res, 200, this.confirm(body.accept === true, target));
        } catch (e) {
          json(res, 400, { ok: false, error: (e as Error).message });
        }
      });
      return true;
    }
    if (req.method === "POST" && url.pathname === "/api/owner/remove") {
      void readJson(req).then((body) => {
        try {
          const target = body.npub ?? body.pubkey ?? body.owner;
          if (typeof target !== "string") throw new Error("which account should be removed?");
          json(res, 200, this.remove(target));
        } catch (e) {
          json(res, 400, { ok: false, error: (e as Error).message });
        }
      });
      return true;
    }
    return false;
  };
}
