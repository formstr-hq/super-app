/** A small relay for tests, with every way a real one misbehaves. */
import type { AddressInfo, Socket } from "node:net";

import { matchFilters, type Event, type Filter } from "nostr-tools";
import { WebSocketServer, type WebSocket } from "ws";

export class LocalRelay {
  port = 0;
  /** Subscriptions asked for, and connections made, since the start. */
  requests: Array<{ id: string; filters: Filter[] }> = [];
  connections = 0;
  received: Event[] = [];

  /** Open sockets stay open, but nothing is answered or delivered. */
  silent = false;
  /** Accept messages without delivering them. */
  blackhole = false;
  /** Refuse this many events, saying we send too fast. */
  limitNext = 0;
  /** Refuse every event with this reason. */
  refuse: string | null = null;

  private wss: WebSocketServer | null = null;
  private clients = new Map<WebSocket, { subs: Map<string, Filter[]>; socket: Socket }>();

  get url(): string {
    return `ws://127.0.0.1:${this.port}`;
  }

  /** Start, on the same port as last time. */
  async start(): Promise<this> {
    const wss = new WebSocketServer({ port: this.port, host: "127.0.0.1" });
    this.wss = wss;
    await new Promise<void>((resolve, reject) => {
      wss.once("listening", resolve);
      wss.once("error", reject);
    });
    this.port = (wss.address() as AddressInfo).port;
    wss.on("connection", (ws, req) => {
      this.connections++;
      const subs = new Map<string, Filter[]>();
      this.clients.set(ws, { subs, socket: req.socket });
      ws.on("error", () => {});
      ws.on("close", () => this.clients.delete(ws));
      ws.on("message", (raw) => this.onMessage(ws, subs, JSON.parse(raw.toString())));
    });
    return this;
  }

  private onMessage(ws: WebSocket, subs: Map<string, Filter[]>, msg: unknown[]) {
    if (this.silent) return;
    const send = (m: unknown[]) => ws.send(JSON.stringify(m));
    const id = msg[1] as string;
    if (msg[0] === "REQ") {
      subs.set(id, msg.slice(2) as Filter[]);
      this.requests.push({ id, filters: msg.slice(2) as Filter[] });
      send(["EOSE", id]);
    } else if (msg[0] === "CLOSE") subs.delete(id);
    else if (msg[0] === "EVENT") {
      const event = msg[1] as Event;
      if (this.refuse) return send(["OK", event.id, false, this.refuse]);
      if (this.limitNext > 0) {
        this.limitNext--;
        return send(["OK", event.id, false, "rate-limited: slow down"]);
      }
      this.received.push(event);
      send(["OK", event.id, true, ""]);
      if (!this.blackhole) this.deliver(event);
    }
  }

  deliver(event: Event) {
    for (const [ws, { subs }] of this.clients)
      for (const [id, filters] of subs)
        if (matchFilters(filters, event)) ws.send(JSON.stringify(["EVENT", id, event]));
  }

  /** End every subscription with CLOSED, keeping the sockets open. */
  closeSubscriptions(reason: string) {
    for (const [ws, { subs }] of this.clients) {
      for (const id of subs.keys()) ws.send(JSON.stringify(["CLOSED", id, reason]));
      subs.clear();
    }
  }

  /** Break every connection with a TCP reset: an error, not a clean close. */
  reset() {
    for (const { socket } of this.clients.values()) socket.resetAndDestroy();
  }

  async stop(): Promise<void> {
    const wss = this.wss;
    this.wss = null;
    for (const ws of this.clients.keys()) ws.terminate();
    this.clients.clear();
    if (wss) await new Promise<void>((r) => wss.close(() => r()));
  }
}

/** Wait until `check` is true. */
export async function until(check: () => boolean, ms = 4000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("waited too long");
    await new Promise((r) => setTimeout(r, 5));
  }
}
