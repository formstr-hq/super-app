import { NostrRuntime, MODULE_DEFAULT_RELAYS } from "@formstr/core";
import type { NostrRuntimeContract } from "@formstr/core";
import { connect, type NostrDuplex, type PrivacyMode } from "@formstr/nostr-transport";
import { nip19 } from "nostr-tools";

import { recordConnections, recordDelivery, recordSend } from "../../karm/connectionStats";

import { getTransportIdentity } from "./transportIdentity";

/**
 * A dedicated SimplePool runtime for the transport — NOT the app's runtime.
 * The app runs on a local-relay runtime (batched publishes, warmup-gated subs)
 * which breaks the transport's real-time ephemeral handshake. This mirrors the
 * plain-SimplePool setup that works headless.
 */
let transportRuntime: NostrRuntimeContract | null = null;
export function getTransportRuntime(): NostrRuntimeContract {
  if (!transportRuntime) transportRuntime = instrument(new NostrRuntime());
  return transportRuntime;
}

/**
 * Record what each relay does for the connection details view: how fast it
 * accepts what we send, and which one delivers each message first.
 */
function instrument(rt: NostrRuntime): NostrRuntime {
  const pool = rt.pool as unknown as {
    trackRelays: boolean;
    seenOn: Map<string, Set<{ url: string }>>;
    publish(relays: string[], event: unknown): Promise<string>[];
    listConnectionStatus(): Map<string, boolean>;
  };
  pool.trackRelays = true;

  const subscribe = rt.subscribe.bind(rt);
  rt.subscribe = (relays, filters, options) =>
    subscribe(relays, filters, {
      ...options,
      onEvent: (event) => {
        // The relays that delivered this event, in arrival order.
        const seen = pool.seenOn.get(event.id);
        const first = seen?.values().next().value;
        if (first) recordDelivery(first.url);
        pool.seenOn.delete(event.id);
        if (pool.seenOn.size > 2000) pool.seenOn.clear();
        options?.onEvent?.(event);
      },
    });

  rt.publish = async (relays, event, timeoutMs = 10000) => {
    const started = performance.now();
    const attempts = pool.publish(relays, event).map((p, i) =>
      Promise.race([
        p,
        new Promise((_, reject) => setTimeout(() => reject(new Error("timed out")), timeoutMs)),
      ]).then(
        () => recordSend(relays[i], performance.now() - started),
        (e: unknown) => recordSend(relays[i], 0, String((e as Error)?.message ?? e)),
      ),
    );
    await Promise.allSettled(attempts);
    try {
      recordConnections(pool.listConnectionStatus(), relays);
    } catch {
      /* older pools */
    }
  };
  return rt;
}

/**
 * A secure (https) web page can't open unencrypted ws:// relays, except on
 * this machine. The phone app and the desktop app can, so they keep them.
 */
export function usableRelays(relays: string[]): string[] {
  if (typeof location === "undefined" || location.protocol !== "https:") return relays;
  if (
    (globalThis as { Capacitor?: { isNativePlatform?(): boolean } }).Capacitor?.isNativePlatform?.()
  )
    return relays;
  return relays.filter((r) => {
    if (!r.startsWith("ws://")) return true;
    try {
      const host = new URL(r).hostname;
      return host === "localhost" || host === "127.0.0.1" || host === "[::1]";
    } catch {
      return false;
    }
  });
}

export interface HomeNodeConfig {
  /** The home node's npub, as configured in settings. */
  npub: string;
  /** Relays to reach it on. Defaults to the app's module relays. */
  relays?: string[];
  /** Must match the home node's mode. Default "nip44". */
  privacy?: PrivacyMode;
}

/**
 * Open a raw duplex byte stream to the configured home node, reusing the app's
 * active signer and Nostr runtime. The returned {@link NostrDuplex} is the
 * transport only — an ACP client layer sits on top of it to drive the AI-UI.
 */
export async function connectHomeNode(config: HomeNodeConfig): Promise<NostrDuplex> {
  const decoded = nip19.decode(config.npub);
  if (decoded.type !== "npub") throw new Error(`not an npub: ${config.npub}`);
  const homePubkey = decoded.data;

  // Sign wire frames with the device-local transport key, NOT the user's signer:
  // the transport signs one event per frame, which would prompt a NIP-07/46
  // signer to death. This key is what the home node whitelists.
  const { signer } = getTransportIdentity();
  const runtime = getTransportRuntime();
  // Cap fan-out: each frame is published to every relay, so fewer relays = fewer
  // events. Prefer the user's configured home-node relays; else a small default.
  const relays = usableRelays(
    config.relays?.length
      ? config.relays
      : [...new Set(Object.values(MODULE_DEFAULT_RELAYS).flat())].slice(0, 4),
  );

  return connect({ runtime, signer, relays, privacy: config.privacy }, { to: homePubkey });
}

/**
 * Convenience: text framing over the duplex. ACP is newline-delimited JSON-RPC,
 * so a consumer can `writeLine(JSON.stringify(rpc))` and split reads on "\n".
 * This is a thin helper, NOT the ACP client itself.
 */
export function textFraming(duplex: NostrDuplex) {
  const encoder = new TextEncoder();
  const writer = duplex.writable.getWriter();
  return {
    writeLine: (line: string) =>
      writer.write(encoder.encode(line.endsWith("\n") ? line : line + "\n")),
    lines: () => lineStream(duplex.readable),
    close: () => duplex.close(),
  };
}

async function* lineStream(readable: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  const reader = readable.getReader();
  let buffer = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let nl: number;
      while ((nl = buffer.indexOf("\n")) !== -1) {
        yield buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
      }
    }
  } finally {
    reader.releaseLock();
  }
}
