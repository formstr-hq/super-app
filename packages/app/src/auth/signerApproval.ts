/**
 * What is waiting for the person to approve in their signer.
 *
 * A browser extension, a remote signer and a signer app all pause the app
 * until the person approves the request there. That prompt can be behind
 * another window, on a phone, or in another app, so the app keeps a notice on
 * screen while any request has waited long enough to need attention. Local
 * keys sign by themselves and are not tracked.
 */
import type { NostrSigner, SignerMethod } from "@formstr/core";
import type { EventTemplate } from "nostr-tools";
import { create } from "zustand";

export type SignerApproval = "extension" | "remote" | "signer-app";

/** Quick, auto-approved requests shouldn't flash the notice. */
export const SHOW_AFTER_MS = 1_000;
/** After this long the signer may be offline, so offer to hide the notice. */
export const SLOW_AFTER_MS = 15_000;

interface SignerApprovalState {
  /** How many signer requests have been waiting long enough for the notice. */
  pending: number;
  /** Which kind of signer they are waiting on; null when nothing is waiting. */
  kind: SignerApproval | null;
  /** At least one request has waited long enough that the signer may be offline. */
  slow: boolean;
}

export const useSignerApproval = create<SignerApprovalState>(() => ({
  pending: 0,
  kind: null,
  slow: false,
}));

interface Waiting {
  kind: SignerApproval;
  /** It has waited SHOW_AFTER_MS and can appear. */
  shown: boolean;
  /** It has waited SLOW_AFTER_MS. */
  slow: boolean;
  /** The person hid this one; a newer request can still show the notice. */
  hidden: boolean;
  showTimer: ReturnType<typeof setTimeout> | null;
  slowTimer: ReturnType<typeof setTimeout> | null;
}

let active = new Map<number, Waiting>();
let nextToken = 1;

function publish(): void {
  const visible = [...active.values()].filter((w) => w.shown && !w.hidden);
  const next: SignerApprovalState = {
    pending: visible.length,
    kind: visible.length ? visible[visible.length - 1].kind : null,
    slow: visible.some((w) => w.slow),
  };
  const prev = useSignerApproval.getState();
  if (prev.pending !== next.pending || prev.kind !== next.kind || prev.slow !== next.slow)
    useSignerApproval.setState(next);
}

/** Which signer approval to wait for, or null when this method signs without asking. */
export function approvalKindOf(method: SignerMethod | null | undefined): SignerApproval | null {
  switch (method) {
    case "nip07":
      return "extension";
    case "nip46":
      return "remote";
    case "nip55":
      return "signer-app";
    default:
      return null;
  }
}

/**
 * Stop waiting for requests belonging to the previous signer: after locking,
 * signing out or switching accounts, an abandoned prompt may never answer.
 */
export function resetSignerApprovals(): void {
  for (const entry of active.values()) {
    if (entry.showTimer) clearTimeout(entry.showTimer);
    if (entry.slowTimer) clearTimeout(entry.slowTimer);
  }
  active = new Map();
  publish();
}

/** Hide the notice for the requests waiting now; a newer request can show it again. */
export function hideSignerApprovals(): void {
  if (!active.size) return;
  for (const entry of active.values()) entry.hidden = true;
  publish();
}

/** Track one request while it waits for the person's signer. */
export function trackSignerApproval<T>(kind: SignerApproval, work: () => Promise<T>): Promise<T> {
  const token = nextToken++;
  const entry: Waiting = {
    kind,
    shown: false,
    slow: false,
    hidden: false,
    showTimer: null,
    slowTimer: null,
  };
  active.set(token, entry);
  entry.showTimer = setTimeout(() => {
    entry.showTimer = null;
    if (!active.has(token)) return;
    entry.shown = true;
    publish();
  }, SHOW_AFTER_MS);
  entry.slowTimer = setTimeout(() => {
    entry.slowTimer = null;
    if (!active.has(token)) return;
    entry.slow = true;
    publish();
  }, SLOW_AFTER_MS);
  publish();
  const done = () => {
    // Not if a reset or a newer signer already replaced this request.
    const waiting = active.get(token);
    if (!waiting) return;
    active.delete(token);
    if (waiting.showTimer) clearTimeout(waiting.showTimer);
    if (waiting.slowTimer) clearTimeout(waiting.slowTimer);
    publish();
  };
  let result: Promise<T>;
  try {
    result = work();
  } catch (e) {
    done();
    return Promise.reject(e);
  }
  return Promise.resolve(result).finally(done);
}

/** Wrap the app's signer so every operation that may ask the signer is tracked. */
export function trackSignerApprovals(signer: NostrSigner, method: SignerMethod): NostrSigner {
  const kind = approvalKindOf(method);
  if (!kind) return signer;
  const wait = <T>(work: () => Promise<T>) => trackSignerApproval(kind, work);
  return {
    // Getting the public key is cached after sign-in and needs no approval.
    getPublicKey: () => signer.getPublicKey(),
    signEvent: (event: EventTemplate) => wait(() => signer.signEvent(event)),
    ...(signer.encrypt
      ? {
          encrypt: (pubkey: string, plaintext: string) =>
            wait(() => signer.encrypt!(pubkey, plaintext)),
        }
      : {}),
    ...(signer.decrypt
      ? {
          decrypt: (pubkey: string, ciphertext: string) =>
            wait(() => signer.decrypt!(pubkey, ciphertext)),
        }
      : {}),
    ...(signer.nip44Encrypt
      ? {
          nip44Encrypt: (pubkey: string, plaintext: string) =>
            wait(() => signer.nip44Encrypt!(pubkey, plaintext)),
        }
      : {}),
    ...(signer.nip44Decrypt
      ? {
          nip44Decrypt: (pubkey: string, ciphertext: string) =>
            wait(() => signer.nip44Decrypt!(pubkey, ciphertext)),
        }
      : {}),
  };
}
