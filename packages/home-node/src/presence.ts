/**
 * The home node's public heartbeat: a tiny NIP-78 event signed by the node's
 * own key and replaced every 20 s. Other devices can tell a frozen or stopped
 * computer from one that is still running without opening a session or
 * starting an agent there.
 */
import type { NostrSigner } from "@formstr/core";
import {
  NODE_PRESENCE_DTAG,
  NODE_PRESENCE_INTERVAL_MS,
  NODE_PRESENCE_KIND,
  type TransportRuntime,
} from "@formstr/nostr-transport";
import type { Event } from "nostr-tools";

export interface PresenceOptions {
  runtime: TransportRuntime;
  signer: NostrSigner;
  relays: string[];
  intervalMs?: number;
  now?: () => number;
  log?: (line: string) => void;
}

export function presenceTemplate(now = Date.now()) {
  return {
    kind: NODE_PRESENCE_KIND,
    created_at: Math.floor(now / 1000),
    tags: [["d", NODE_PRESENCE_DTAG]],
    content: "",
  };
}

export function startNodePresence(opts: PresenceOptions): {
  publishNow(): Promise<boolean>;
  stop(): void;
} {
  const relays = [...new Set(opts.relays.filter((r) => /^wss?:\/\//.test(r)))];
  let stopped = false;
  let publishing = false;

  const publishNow = async (): Promise<boolean> => {
    if (stopped || publishing || !relays.length) return false;
    publishing = true;
    try {
      const signed = await opts.signer.signEvent(presenceTemplate(opts.now?.() ?? Date.now()));
      if (stopped) return false;
      await opts.runtime.publish(relays, signed as Event, 5_000);
      return true;
    } catch (e) {
      opts.log?.(`home-node presence heartbeat failed: ${(e as Error).message}`);
      return false;
    } finally {
      publishing = false;
    }
  };

  const timer = setInterval(() => void publishNow(), opts.intervalMs ?? NODE_PRESENCE_INTERVAL_MS);
  (timer as { unref?: () => void }).unref?.();
  void publishNow();
  return {
    publishNow,
    stop() {
      stopped = true;
      clearInterval(timer);
    },
  };
}
