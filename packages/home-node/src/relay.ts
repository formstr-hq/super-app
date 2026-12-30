/**
 * The home node's own small relay. Devices that can reach this machine (the
 * desktop app itself, a phone on the same network) use it instead of public
 * relays, which drop ephemeral events and rate-limit.
 *
 * It is deliberately narrow: it carries only the tunnel's kinds and pairing
 * requests, checks every signature, lets through only the node and paired
 * devices (plus new pairing requests addressed to the node), and stores
 * nothing. Events are forwarded to matching subscriptions and dropped.
 *
 * Files a device is downloading are fetched from the same port (homeFiles.ts).
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

import { PAIR_KIND } from "@formstr/nostr-transport";
import type { Event, Filter } from "nostr-tools";
import { verifyEvent } from "nostr-tools/pure";
import { WebSocketServer, type WebSocket } from "ws";

/** Transport kinds (see @formstr/nostr-transport DESIGN.md). */
const WIRE_KIND_NIP44 = 20050;
const WIRE_KIND_NIP59 = 21059;
const MAX_MESSAGE = 512 * 1024;
const MAX_SUBS = 32;
/** Pairing requests from unknown keys, per connection per minute. */
const PAIR_RATE = 30;

export interface EmbeddedRelayOptions {
  port: number;
  host: string;
  /** The home node's pubkey (hex). */
  nodePubkey: string;
  /** Is this pubkey a paired device? (Read live, so pairing takes effect at once.) */
  isDevice: (pubkey: string) => boolean;
  /** Answer an ordinary web request on this port. False if it's for something else. */
  serve?: (req: IncomingMessage, res: ServerResponse) => boolean;
}

export interface EmbeddedRelay {
  close(): void;
}

const pTags = (e: Event) => e.tags.filter((t) => t[0] === "p").map((t) => t[1]);

function matches(f: Filter, e: Event): boolean {
  if (f.ids && !f.ids.includes(e.id)) return false;
  if (f.kinds && !f.kinds.includes(e.kind)) return false;
  if (f.authors && !f.authors.includes(e.pubkey)) return false;
  if (f.since && e.created_at < f.since) return false;
  if (f.until && e.created_at > f.until) return false;
  for (const key of Object.keys(f)) {
    if (!key.startsWith("#")) continue;
    const want = (f as Record<string, string[]>)[key];
    if (!e.tags.some((t) => t[0] === key.slice(1) && want.includes(t[1]))) return false;
  }
  return true;
}

/** Whether the relay accepts this event, and why not. */
export function acceptEvent(
  e: Event,
  nodePubkey: string,
  isDevice: (pubkey: string) => boolean,
): string | null {
  const known = (pk: string) => pk === nodePubkey || isDevice(pk);
  const to = pTags(e);
  if (to.length !== 1) return "blocked: needs exactly one recipient";
  if (e.kind === WIRE_KIND_NIP44) {
    return known(e.pubkey) && known(to[0]) ? null : "blocked: not a paired device";
  }
  if (e.kind === WIRE_KIND_NIP59) {
    // Gift wraps are signed by a throwaway key; check the recipient instead.
    return known(to[0]) ? null : "blocked: not a paired device";
  }
  if (e.kind === PAIR_KIND) {
    // New devices may ask the node to pair; only the node answers them.
    return to[0] === nodePubkey || e.pubkey === nodePubkey ? null : "blocked: not for this node";
  }
  return "blocked: this relay only carries Karm device traffic";
}

export function startEmbeddedRelay(opts: EmbeddedRelayOptions): EmbeddedRelay {
  const server = createServer((req, res) => {
    if (!opts.serve?.(req, res)) res.writeHead(426, { Connection: "close" }).end();
  });
  const wss = new WebSocketServer({ server, maxPayload: MAX_MESSAGE });
  const subs = new Map<WebSocket, Map<string, Filter[]>>();

  wss.on("error", (e) => console.error(`relay: ${e.message}`));
  wss.on("connection", (ws) => {
    subs.set(ws, new Map());
    let pairCount = 0;
    const pairReset = setInterval(() => (pairCount = 0), 60_000);
    const send = (msg: unknown[]) => {
      if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
    };

    ws.on("message", (raw) => {
      let msg: unknown[];
      try {
        msg = JSON.parse(raw.toString()) as unknown[];
      } catch {
        return;
      }
      if (!Array.isArray(msg)) return;

      if (msg[0] === "EVENT" && msg[1] && typeof msg[1] === "object") {
        const e = msg[1] as Event;
        if (!verifyEvent(e)) return send(["OK", e.id, false, "invalid: bad signature"]);
        const why = acceptEvent(e, opts.nodePubkey, opts.isDevice);
        if (why) return send(["OK", e.id, false, why]);
        if (e.kind === PAIR_KIND && e.pubkey !== opts.nodePubkey && ++pairCount > PAIR_RATE)
          return send(["OK", e.id, false, "rate-limited: slow down"]);
        send(["OK", e.id, true, ""]);
        for (const [client, clientSubs] of subs)
          for (const [id, filters] of clientSubs)
            if (client.readyState === client.OPEN && filters.some((f) => matches(f, e)))
              client.send(JSON.stringify(["EVENT", id, e]));
        return;
      }

      if (msg[0] === "REQ" && typeof msg[1] === "string") {
        const mine = subs.get(ws)!;
        if (mine.size >= MAX_SUBS && !mine.has(msg[1]))
          return send(["CLOSED", msg[1], "error: too many subscriptions"]);
        mine.set(msg[1], msg.slice(2) as Filter[]);
        // Nothing is stored, so there's never history to send.
        return send(["EOSE", msg[1]]);
      }

      if (msg[0] === "CLOSE" && typeof msg[1] === "string") subs.get(ws)?.delete(msg[1]);
    });

    ws.on("close", () => {
      clearInterval(pairReset);
      subs.delete(ws);
    });
  });

  server.listen(opts.port, opts.host);
  return {
    close: () => {
      wss.close();
      server.close();
      server.closeAllConnections?.();
    },
  };
}
