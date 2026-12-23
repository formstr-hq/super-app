/**
 * The account that owns this home node. The config stores its public key only;
 * setting it goes through the admin API with a Nostr event signed by that
 * account. The first owner can be set directly. Changing an existing owner
 * first becomes a pending request that must be confirmed on the computer.
 */
import type { IncomingMessage, ServerResponse } from "node:http";

import { nip19 } from "nostr-tools";
import { verifyEvent } from "nostr-tools/pure";

import { json, readJson } from "./admin/server.js";
import { updateOwner, type ResolvedConfig } from "./config.js";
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
 * The event an account signs to set itself as this node's owner. `p` binds the
 * event to this node, `u`/`method`/`action` bind it to this operation, and the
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

export interface PendingOwner {
  npub: string;
  requestedAt: number;
}

interface PendingOwnerState extends PendingOwner {
  pubkey: string;
}

export interface OwnerRequestResult {
  ok: true;
  owner: string | null;
  pending: PendingOwner | null;
  /** True when the owner changed right away (first owner, or same account). */
  changed: boolean;
  /** True when the change is waiting for confirmation on this computer. */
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

  private npubOf(hex: string | null | undefined): string | null {
    return hex ? nip19.npubEncode(hex) : null;
  }

  status(): { owner: string | null; pending: PendingOwner | null } {
    const owner = this.deps.cfg.owner ?? null;
    return {
      owner: this.npubOf(owner),
      pending: this.pending
        ? { npub: this.pending.npub, requestedAt: this.pending.requestedAt }
        : null,
    };
  }

  /**
   * Apply a signed owner request. The first owner is set at once; a different
   * account only becomes pending until the computer confirms it.
   */
  request(event: unknown, claims: unknown[] = []): OwnerRequestResult {
    const { pubkey } = verifyOwnerRequest(event, this.deps.nodePubkey);
    const npub = nip19.npubEncode(pubkey);
    for (const claimed of claims) {
      if (claimed === undefined || claimed === null || claimed === "") continue;
      if (typeof claimed !== "string" || (claimed !== pubkey && claimed !== npub))
        throw new Error("the signed request is for a different account");
    }

    const current = this.deps.cfg.owner ?? null;
    if (!current) {
      updateOwner(this.deps.cfg, pubkey);
      this.pending = null;
      this.deps.state.emit("change");
      return {
        ok: true,
        owner: npub,
        pending: null,
        changed: true,
        needsConfirmation: false,
      };
    }
    if (current === pubkey) {
      return {
        ok: true,
        owner: npub,
        pending: this.status().pending,
        changed: false,
        needsConfirmation: false,
      };
    }

    this.pending = { pubkey, npub, requestedAt: Date.now() };
    this.deps.state.emit("change");
    return {
      ok: true,
      owner: this.npubOf(current),
      pending: { npub, requestedAt: this.pending.requestedAt },
      changed: false,
      needsConfirmation: true,
    };
  }

  /** Confirm (or decline) the pending owner change on this computer. */
  confirm(accept: boolean): { ok: true; owner: string | null; pending: null } {
    const pending = this.pending;
    if (!pending) throw new Error("nothing to confirm");
    this.pending = null;
    if (accept) updateOwner(this.deps.cfg, pending.pubkey);
    this.deps.state.emit("change");
    return { ok: true, owner: this.npubOf(this.deps.cfg.owner ?? null), pending: null };
  }

  /** Admin API routes: POST /api/owner, POST /api/owner/confirm, GET /api/owner. */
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
          json(res, 200, this.confirm(body.accept === true));
        } catch (e) {
          json(res, 400, { ok: false, error: (e as Error).message });
        }
      });
      return true;
    }
    return false;
  };
}
