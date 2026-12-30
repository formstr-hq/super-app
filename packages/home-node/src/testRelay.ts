/** A small relay for tests: keeps events in memory and follows NIP-01's rules for replacing them. */
import type { AddressInfo } from "node:net";

import { matchFilters, verifyEvent, type Event, type Filter } from "nostr-tools";
import { WebSocketServer, type WebSocket } from "ws";

export async function testRelay(port = 0) {
  const events = new Map<string, Event>();
  const subs = new Map<WebSocket, Map<string, Filter[]>>();
  const rules = { refuses: (_: Event) => false };
  const addressOf = (e: Event) =>
    e.kind >= 30000 && e.kind < 40000
      ? `${e.kind}:${e.pubkey}:${e.tags.find((t) => t[0] === "d")?.[1]}`
      : e.id;

  const server = new WebSocketServer({ port, host: "127.0.0.1" });
  await new Promise((r) => server.once("listening", r));
  server.on("connection", (ws) => {
    subs.set(ws, new Map());
    ws.on("close", () => subs.delete(ws));
    ws.on("message", (data) => {
      const [type, a, ...rest] = JSON.parse(String(data));
      if (type === "CLOSE") subs.get(ws)?.delete(a);
      if (type === "REQ") {
        const filters = rest as Filter[];
        subs.get(ws)?.set(a, filters);
        const limit = Math.min(500, ...filters.map((f) => f.limit ?? 500));
        const found = [...events.values()]
          .filter((e) => matchFilters(filters, e))
          .sort((x, y) => y.created_at - x.created_at)
          .slice(0, limit);
        for (const e of found) ws.send(JSON.stringify(["EVENT", a, e]));
        ws.send(JSON.stringify(["EOSE", a]));
      }
      if (type !== "EVENT") return;
      const e = a as Event;
      const old = events.get(addressOf(e));
      const newer =
        !old || e.created_at > old.created_at || (e.created_at === old.created_at && e.id < old.id);
      const ok = verifyEvent(e) && newer && !rules.refuses(e);
      if (ok) events.set(addressOf(e), e);
      ws.send(JSON.stringify(["OK", e.id, ok, ok ? "" : "invalid: not newer"]));
      if (!ok) return;
      for (const [other, theirs] of subs)
        for (const [id, filters] of theirs)
          if (matchFilters(filters, e)) other.send(JSON.stringify(["EVENT", id, e]));
    });
  });
  const url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  return Object.assign(rules, {
    url,
    port: (server.address() as AddressInfo).port,
    events,
    stop: () => {
      for (const ws of server.clients) ws.terminate();
      return new Promise((r) => server.close(r));
    },
  });
}
