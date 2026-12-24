import type { NostrRuntimeContract } from "@formstr/core";
import type { NostrSigner } from "@formstr/core";

/**
 * Metadata-privacy mode for the wire.
 *
 * - "nip44": payload is NIP-44 encrypted and addressed to the peer with a
 *   `p` tag. Relays cannot read content but CAN see who talks to whom.
 * - "nip59": full gift-wrap (ephemeral sender key). Relays learn neither the
 *   content nor the real sender. Costs an extra layer + stored wrap events.
 *
 * Default is "nip44": cheaper, and works on an ephemeral kind so relays never
 * persist the traffic. Flip to "nip59" when metadata privacy matters more than
 * cost. See {@link WireKinds}.
 */
export type PrivacyMode = "nip44" | "nip59";

/** The two things the transport needs from the network. {@link RelayLinks} is the one to use. */
export interface TransportRuntime extends Pick<NostrRuntimeContract, "subscribe" | "publish"> {
  /** Can any of these relays be reached right now? A runtime that can't tell leaves it out. */
  reachable?(relays: string[]): boolean;
  /** Called whenever `reachable` changes. Returns a function that stops it. */
  onReachable?(relays: string[], handler: (up: boolean) => void): () => void;
}

export interface TransportOptions {
  /** All network I/O flows through this — the universality seam. */
  runtime: TransportRuntime;
  /** Our own identity; signs outgoing wire events. */
  signer: NostrSigner;
  /** Relays to publish to / subscribe on. */
  relays: string[];
  /** Metadata-privacy mode. Default "nip44". */
  privacy?: PrivacyMode;
  /** Override the Nostr event kind used for wire frames. See {@link WireKinds}. */
  kind?: number;
}

/**
 * A bidirectional byte pipe to a single peer, expressed as WHATWG Web Streams
 * so it binds unchanged in browsers, Node >=18, Deno, and RN (with polyfill).
 * This is the ONLY thing a consumer needs — ACP, or anything else, runs on top.
 */
export interface NostrDuplex {
  /** Bytes arriving from the peer, in order, with gaps already retransmitted. */
  readable: ReadableStream<Uint8Array>;
  /** Bytes to send to the peer; framed, encrypted, and acked underneath. */
  writable: WritableStream<Uint8Array>;
  /** The peer's hex pubkey. */
  readonly peer: string;
  /** Resolves once the session is fully torn down (either side). */
  readonly closed: Promise<void>;
  /** Initiate a graceful teardown. */
  close(): Promise<void>;
  /**
   * Ask now whether the peer is still there; `closed` resolves if it doesn't
   * answer within `withinMs` (default 4 s) of being able to reach a relay.
   */
  check(withinMs?: number): void;
}

/** Home-node side: accepts inbound sessions from whitelisted peers. */
export interface Listener {
  /** Fires once per accepted session. */
  onConnection(handler: (duplex: NostrDuplex) => void): void;
  /**
   * Tell these peers that we just started: any session they still have with us
   * is from before, and they find out now rather than at their next message.
   */
  announce(peers: string[]): Promise<void>;
  /** Stop accepting and tear down all sessions, telling the peers. */
  close(): Promise<void>;
}

/** Decides whether an inbound session from `pubkey` is allowed. */
export type Allowlist = (pubkey: string) => boolean | Promise<boolean>;
