import type { NostrSigner } from "@formstr/core";
import {
  RelayLinks,
  WIRE_KIND_NIP44,
  WIRE_KIND_NIP59,
  type PrivacyMode,
} from "@formstr/nostr-transport";
import { finalizeEvent, generateSecretKey, type Event } from "nostr-tools";
import WebSocket from "ws";

/**
 * The home node's relay connections. They always reconnect, and each is tested
 * with a small message from the node to itself, so "listening" means messages
 * really arrive (see RelayLinks).
 */
export function createNodeRuntime(deps: {
  signer: NostrSigner;
  myPubkey: string;
  privacy: PrivacyMode;
}): RelayLinks {
  return new RelayLinks({ WebSocket, selfTest: () => selfTestEvent(deps) });
}

/**
 * Looks to a relay like any other message to the node. Its content isn't a
 * valid message, so nothing acts on it. In nip59 mode the sender is a throwaway
 * key, as with every message there.
 */
async function selfTestEvent(deps: {
  signer: NostrSigner;
  myPubkey: string;
  privacy: PrivacyMode;
}): Promise<Event> {
  const template = {
    kind: deps.privacy === "nip59" ? WIRE_KIND_NIP59 : WIRE_KIND_NIP44,
    created_at: Math.floor(Date.now() / 1000),
    tags: [["p", deps.myPubkey]],
    content: globalThis.crypto.randomUUID(),
  };
  return deps.privacy === "nip59"
    ? finalizeEvent(template, generateSecretKey())
    : deps.signer.signEvent(template);
}
