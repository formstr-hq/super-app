/**
 * Relay connections that stay up: one socket per relay, for as long as anyone
 * is subscribed through it.
 *
 * nostr-tools' SimplePool gives up on a relay after a dropped socket (and, with
 * its reconnect option on, still after a failed first connection), which left
 * the home node deaf until it was restarted. Here a link always reconnects,
 * sends every subscription again on every open, and notices a socket that went
 * silent without closing. See DESIGN.md §11.
 */
import type { SubscribeOptions, SubscriptionHandle } from "@formstr/core";
import { matchFilters, type Event, type Filter } from "nostr-tools";
import { verifyEvent } from "nostr-tools/pure";

/** Every wait, in ms. Tests shorten them; nothing else should need to. */
export interface LinkTiming {
  /** Waits before each reconnect (the last one repeats), each varied by ±20%. */
  retry: readonly number[];
  /** A connection or subscription that lasted this long starts the waits over. */
  stable: number;
  /** Give up on a socket that hasn't opened by now. */
  open: number;
  /** Hearing nothing for this long, ask the relay something. */
  silence: number;
  /** No answer to that in this long: the socket is dead. */
  answer: number;
  /** The same, right after waking up, when a dead socket is likely. */
  wakeAnswer: number;
  /** Pause after a relay says we send too fast; doubles up to `limitMax`. */
  limit: number;
  limitMax: number;
  /** Test that a relay really delivers this often. */
  test: number;
  /** After a failed test, try again this soon (doubles up to `test`). */
  testRetry: number;
  /** How long a test message may take to come back. */
  testAnswer: number;
  /** Close a connection nobody has used for this long. */
  idle: number;
}

export const LINK_TIMING: LinkTiming = {
  retry: [1_000, 2_000, 4_000, 8_000, 15_000, 30_000],
  stable: 60_000,
  open: 10_000,
  silence: 25_000,
  answer: 10_000,
  wakeAnswer: 4_000,
  limit: 5_000,
  limitMax: 60_000,
  test: 5 * 60_000,
  testRetry: 60_000,
  testAnswer: 10_000,
  idle: 60_000,
};

/** Test anyway if the relay never says a subscription is set up (EOSE). */
const TEST_FALLBACK_MS = 3_000;
/** Remembered event ids per subscription, to drop the same event from another relay. */
const SEEN_CAP = 4096;
/** Messages waiting for one relay's connection or answer. */
const WAITING_CAP = 256;

export interface RelayLinkStatus {
  /** The socket is open. That alone doesn't mean messages arrive. */
  connected: boolean;
  /** Our own test message came back on this connection (needs `selfTest`). */
  listening: boolean;
  /** When a test message last came back. */
  lastHeardAt: number | null;
  lastError: string | null;
  /** The relay said we send too fast; it gets nothing until then. */
  limitedUntil: number | null;
  /** The relay's words for refusing our last message because of our clock. */
  clockProblem: string | null;
}

export interface RelayLinksOptions {
  /** `ws` in Node; the built-in WebSocket otherwise. */
  WebSocket?: new (url: string) => unknown;
  /** A relay accepted a message after `ms`, or didn't (`error`). */
  onSend?: (url: string, ms: number, error?: string) => void;
  /** This relay was the first to deliver an event. */
  onDelivery?: (url: string) => void;
  onStatus?: (url: string, status: RelayLinkStatus) => void;
  /**
   * Makes a fresh event that our own subscriptions match. It's sent through each
   * relay to check that messages really arrive, and never reaches subscribers.
   */
  selfTest?: () => Promise<Event>;
  timing?: Partial<LinkTiming>;
}

/** Relay urls differ only by a trailing slash often enough to matter. */
export const relayKey = (url: string) => url.trim().replace(/\/+$/, "");

/** Did a relay refuse an event because its time (so our clock) is off? */
export function isClockRefusal(reason: string): boolean {
  return /created_at|event expired|timestamp|in the (future|past)|too (far|old|early|late)\b/i.test(
    reason,
  );
}

const isRateLimit = (reason: string) =>
  /rate.?limit|slow down|too (many (events|messages|requests)|fast)/i.test(reason);

/** The parts of a WebSocket we use, the same in browsers and `ws`. */
interface Socket {
  onopen: (() => void) | null;
  onmessage: ((e: { data: unknown }) => void) | null;
  onerror: ((e: { message?: string }) => void) | null;
  onclose: ((e: { reason?: unknown }) => void) | null;
  send(data: string): void;
  close(): void;
  /** `ws` only: close without waiting for the other side. */
  terminate?(): void;
}

type Timer = ReturnType<typeof setTimeout>;

interface Subscription {
  id: string;
  filters: Filter[];
  options: SubscribeOptions;
  seen: Set<string>;
  /** Relays that haven't finished their first answer (for onEose). */
  waitingFor: Set<string>;
}

/** One subscription on one relay. */
interface LinkSub {
  sub: Subscription;
  sentAt: number;
  ready: boolean;
  refusals: number;
  retry: Timer | null;
}

/** An event on its way to one relay. */
interface Outgoing {
  event: Event;
  /** Null until it's on the current socket. */
  sentAt: number | null;
  lastRefusal: string | null;
  done: Promise<string | null>;
  settle: (error: string | null) => void;
}

interface LinkDeps {
  opts: RelayLinksOptions;
  timing: LinkTiming;
  deliver: (url: string, sub: Subscription, event: Event) => void;
  eose: (url: string, sub: Subscription) => void;
  gone: (url: string) => void;
  /** `usable` may have changed. */
  usable: () => void;
}

class Link {
  private ws: Socket | null = null;
  private open = false;
  private stopped = false;
  private startedAt = 0;
  private openedAt = 0;
  private attempts = 0;
  private retryTimer: Timer | null = null;
  private openTimer: Timer | null = null;
  private idleTimer: Timer | null = null;

  /** Liveness: fires after silence, then again if a probe isn't answered. */
  private lifeTimer: Timer | null = null;
  private probeId: string | null = null;
  /** Only an answer to the probe itself counts (after waking up). */
  private probeStrict = false;
  private probes = 0;

  private readonly subs = new Map<string, LinkSub>();
  private readonly outgoing = new Map<string, Outgoing>();

  private limitLevel = 0;
  private limitedUntil = 0;
  private limitTimer: Timer | null = null;

  private testTimer: Timer | null = null;
  /** The latest test message: its echoes never reach subscribers. */
  private testId: string | null = null;
  private testing: (() => void) | null = null;
  private testFailures = 0;
  private nextTestAt = 0;

  private listening = false;
  private lastHeardAt: number | null = null;
  private lastError: string | null = null;
  private clockProblem: string | null = null;

  constructor(
    readonly url: string,
    private readonly deps: LinkDeps,
  ) {
    this.connect();
    this.checkIdle();
  }

  status(): RelayLinkStatus {
    return {
      connected: this.open,
      listening: this.open && this.listening,
      lastHeardAt: this.lastHeardAt,
      lastError: this.lastError,
      limitedUntil: this.limitedUntil > Date.now() ? this.limitedUntil : null,
      clockProblem: this.clockProblem,
    };
  }

  /** Open, and not in doubt since waking up. */
  get usable(): boolean {
    return this.open && !(this.probeId && this.probeStrict);
  }

  // --- the socket ----------------------------------------------------------

  private connect(): void {
    if (this.stopped || this.ws) return;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.startedAt = Date.now();
    let ws: Socket;
    try {
      const Ctor = this.deps.opts.WebSocket ?? globalThis.WebSocket;
      ws = new Ctor(this.url) as Socket;
    } catch (e) {
      // Not a usable address, or blocked by the page's security rules.
      this.lastError = (e as Error)?.message ?? String(e);
      this.scheduleConnect();
      return;
    }
    this.ws = ws;
    ws.onopen = () => this.onOpen(ws);
    ws.onmessage = (e) => {
      if (this.ws === ws) this.onMessage(e.data);
    };
    ws.onerror = (e) => {
      if (this.ws === ws) this.drop(e?.message || "couldn't connect");
    };
    ws.onclose = () => {
      if (this.ws === ws)
        this.drop(this.open ? "the relay closed the connection" : "no connection");
    };
    this.openTimer = setTimeout(() => this.drop("the relay didn't answer"), this.deps.timing.open);
  }

  private onOpen(ws: Socket): void {
    if (this.ws !== ws) return;
    if (this.openTimer) clearTimeout(this.openTimer);
    this.openTimer = null;
    this.open = true;
    this.openedAt = Date.now();
    this.lastError = null;
    this.testFailures = 0;
    this.nextTestAt = 0;
    this.watchLife();
    for (const s of this.subs.values()) this.request(s);
    this.flush();
    this.scheduleTest(TEST_FALLBACK_MS);
    this.changed();
  }

  /** The socket is gone or useless: discard it and connect again. */
  private drop(why: string, now = false): void {
    const ws = this.ws;
    const wasOpen = this.open;
    this.ws = null;
    this.open = false;
    this.listening = false;
    this.lastError = why;
    this.probeId = null;
    for (const t of [this.openTimer, this.lifeTimer, this.testTimer]) if (t) clearTimeout(t);
    this.openTimer = this.lifeTimer = this.testTimer = null;
    this.testing = null;
    for (const s of this.subs.values()) {
      if (s.retry) clearTimeout(s.retry);
      s.retry = null;
      s.ready = false;
    }
    // Whatever wasn't answered goes out again on the next socket.
    for (const o of this.outgoing.values()) o.sentAt = null;
    if (ws) discard(ws);
    if (this.stopped) return;
    if (now || (wasOpen && Date.now() - this.openedAt >= this.deps.timing.stable))
      this.attempts = 0;
    this.changed();
    if (now) this.connect();
    else this.scheduleConnect();
  }

  private scheduleConnect(): void {
    if (this.stopped || this.retryTimer) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.connect();
    }, this.backoff(this.attempts++));
  }

  private backoff(attempt: number): number {
    const waits = this.deps.timing.retry;
    return waits[Math.min(attempt, waits.length - 1)] * (0.8 + 0.4 * Math.random());
  }

  private write(msg: unknown[]): void {
    try {
      this.ws?.send(JSON.stringify(msg));
    } catch {
      // Closing: its close event reconnects and sends everything again.
    }
  }

  /** Check the connection now, skipping any wait. */
  wake(): void {
    if (this.stopped) return;
    if (this.open) {
      this.probe(this.deps.timing.wakeAnswer, true);
      for (const s of this.subs.values()) if (s.retry) this.request(s);
    } else if (!this.ws) {
      this.attempts = 0;
      this.connect();
    } else if (Date.now() - this.startedAt > 2_000) {
      // Started before we slept or on the old network.
      this.drop("starting over", true);
    }
  }

  // --- liveness ------------------------------------------------------------

  private watchLife(): void {
    if (this.lifeTimer) clearTimeout(this.lifeTimer);
    this.probeId = null;
    this.lifeTimer = setTimeout(
      () => this.probe(this.deps.timing.answer, false),
      this.deps.timing.silence,
    );
  }

  /** Browsers can't send WebSocket pings, so ask for something that has no match. */
  private probe(answerMs: number, strict: boolean): void {
    if (this.lifeTimer) clearTimeout(this.lifeTimer);
    this.probeId = `probe${++this.probes}`;
    this.probeStrict = strict;
    this.lifeTimer = setTimeout(() => this.drop("the relay went silent", true), answerMs);
    this.write(["REQ", this.probeId, { ids: ["0".repeat(64)], limit: 0 }]);
    this.deps.usable();
  }

  // --- messages from the relay ---------------------------------------------

  private onMessage(data: unknown): void {
    let msg: unknown[];
    try {
      msg = JSON.parse(String(data)) as unknown[];
    } catch {
      msg = [];
    }
    if (!Array.isArray(msg)) msg = [];
    const [type, id] = msg as [unknown, string];

    const answersProbe = !!this.probeId && id === this.probeId;
    if (answersProbe && type === "EOSE") this.write(["CLOSE", id]);
    // After waking up, messages that were already buffered prove nothing.
    if (!this.probeId || !this.probeStrict || answersProbe) this.watchLife();
    if (answersProbe) {
      // It answers now, but a subscription it never confirmed may have been
      // lost while it was stuck.
      for (const s of this.subs.values())
        if (!s.ready && !s.retry && Date.now() - s.sentAt >= this.deps.timing.answer)
          this.request(s);
      this.deps.usable();
      return;
    }

    switch (type) {
      case "EVENT": {
        const event = msg[2] as Event | undefined;
        const s = this.subs.get(id);
        if (!s || !event || typeof event !== "object") return;
        if (event.id === this.testId) return this.testing?.();
        this.deps.deliver(this.url, s.sub, event);
        return;
      }
      case "EOSE": {
        const s = this.subs.get(id);
        if (!s) return;
        s.ready = true;
        this.deps.eose(this.url, s.sub);
        if (!this.listening && [...this.subs.values()].every((x) => x.ready)) this.scheduleTest(0);
        return;
      }
      case "OK":
        this.onAnswer(id, msg[2] === true, String(msg[3] ?? ""));
        return;
      case "CLOSED":
        this.onRefusedSub(id, String(msg[2] ?? ""));
        return;
      case "NOTICE":
        if (isRateLimit(String(id))) this.limit(String(id));
        return;
    }
  }

  // --- subscriptions -------------------------------------------------------

  addSub(sub: Subscription): void {
    const s: LinkSub = { sub, sentAt: 0, ready: false, refusals: 0, retry: null };
    this.subs.set(sub.id, s);
    this.checkIdle();
    if (this.open) {
      this.request(s);
      if (!this.listening) this.scheduleTest(TEST_FALLBACK_MS);
    }
  }

  removeSub(id: string): void {
    const s = this.subs.get(id);
    if (!s) return;
    if (s.retry) clearTimeout(s.retry);
    this.subs.delete(id);
    if (this.open) this.write(["CLOSE", id]);
    this.checkIdle();
  }

  /**
   * Ask for a subscription, again if need be. Exactly the caller's filters:
   * adding `since` after a reconnect would drop messages from a device whose
   * clock is behind.
   */
  private request(s: LinkSub): void {
    if (s.retry) clearTimeout(s.retry);
    s.retry = null;
    s.ready = false;
    s.sentAt = Date.now();
    this.write(["REQ", s.sub.id, ...s.sub.filters]);
  }

  /** The relay ended a subscription (CLOSED): ask again, less and less often. */
  private onRefusedSub(id: string, reason: string): void {
    const s = this.subs.get(id);
    if (!s || s.retry) return;
    s.ready = false;
    this.listening = false;
    this.lastError = reason || "the relay ended the subscription";
    if (isRateLimit(reason)) this.limit(reason);
    if (Date.now() - s.sentAt >= this.deps.timing.stable) s.refusals = 0;
    const wait = Math.max(this.backoff(s.refusals++), this.limitedUntil - Date.now());
    s.retry = setTimeout(() => this.request(s), wait);
    this.deps.eose(this.url, s.sub);
    this.changed();
  }

  // --- sending -------------------------------------------------------------

  /**
   * Send an event, now or once connected. Resolves with null when the relay
   * accepted it, or with what went wrong; never rejects.
   */
  send(event: Event, timeoutMs: number): Promise<string | null> {
    const already = this.outgoing.get(event.id);
    if (already) return already.done;
    if (this.outgoing.size >= WAITING_CAP) return Promise.resolve("too many messages waiting");
    let resolve!: (error: string | null) => void;
    const done = new Promise<string | null>((r) => (resolve = r));
    const timer = setTimeout(() => {
      const why = this.open ? "timed out" : "not connected";
      o.settle(o.lastRefusal ?? why);
    }, timeoutMs);
    const o: Outgoing = {
      event,
      sentAt: null,
      lastRefusal: null,
      done,
      settle: (error) => {
        clearTimeout(timer);
        this.outgoing.delete(event.id);
        this.checkIdle();
        resolve(error);
      },
    };
    this.outgoing.set(event.id, o);
    this.checkIdle();
    this.flush();
    return done;
  }

  private flush(): void {
    if (!this.open || this.limitedUntil > Date.now()) return;
    for (const o of this.outgoing.values())
      if (o.sentAt === null) {
        o.sentAt = Date.now();
        this.write(["EVENT", o.event]);
      }
  }

  private onAnswer(id: string, ok: boolean, reason: string): void {
    const o = this.outgoing.get(id);
    if (ok || reason.startsWith("duplicate")) {
      if (this.clockProblem) {
        this.clockProblem = null;
        this.changed();
      }
      o?.settle(null);
      return;
    }
    if (isRateLimit(reason)) {
      this.limit(reason);
      // Goes out again when the pause ends, if it's still worth sending then.
      if (o) {
        o.sentAt = null;
        o.lastRefusal = reason;
      }
      return;
    }
    this.lastError = reason || "the relay refused a message";
    if (isClockRefusal(reason)) this.clockProblem = reason;
    this.changed();
    o?.settle(this.lastError);
  }

  /** The relay says we send too fast: leave it alone for a while. */
  private limit(reason: string): void {
    const now = Date.now();
    if (now < this.limitedUntil) return; // the rest of the same burst
    const { limit, limitMax, stable } = this.deps.timing;
    this.limitLevel = now - this.limitedUntil > stable ? 0 : this.limitLevel + 1;
    const pause = Math.min(limit * 2 ** this.limitLevel, limitMax);
    this.limitedUntil = now + pause;
    this.lastError = reason;
    if (this.limitTimer) clearTimeout(this.limitTimer);
    this.limitTimer = setTimeout(() => {
      this.limitTimer = null;
      this.flush();
      this.changed();
    }, pause + 1);
    this.changed();
  }

  // --- does it really deliver? ----------------------------------------------

  private scheduleTest(delay: number): void {
    if (!this.deps.opts.selfTest || !this.open || this.testing) return;
    if (this.testTimer) clearTimeout(this.testTimer);
    const now = Date.now();
    const at = Math.max(now + delay, this.nextTestAt, this.limitedUntil);
    this.testTimer = setTimeout(() => void this.test(), at - now);
  }

  private async test(): Promise<void> {
    const { opts, timing } = this.deps;
    const ws = this.ws;
    if (!opts.selfTest || !this.open || this.testing || this.subs.size === 0) return;
    let event: Event;
    try {
      event = await opts.selfTest();
    } catch {
      return this.scheduleTest(timing.testRetry);
    }
    if (this.ws !== ws || !this.open || this.testing) return;

    let refusal: string | null = null;
    const heard = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), timing.testAnswer);
      this.testId = event.id;
      this.testing = () => {
        clearTimeout(timer);
        resolve(true);
      };
      void this.send(event, timing.testAnswer).then((error) => {
        refusal = error;
      });
    });
    if (this.ws !== ws) return; // dropped meanwhile; the next connection tests again
    this.testing = null;

    if (heard) {
      this.testFailures = 0;
      this.nextTestAt = 0;
      this.listening = true;
      this.lastHeardAt = Date.now();
      this.lastError = null;
      this.changed();
      return this.scheduleTest(timing.test);
    }
    // Refused for speed says nothing about delivery: ask later.
    if (this.limitedUntil > Date.now() || (refusal && isRateLimit(refusal)))
      return this.scheduleTest(timing.limit);
    this.listening = false;
    this.lastError = refusal ?? "the relay accepts messages but doesn't deliver them";
    this.nextTestAt =
      Date.now() + Math.min(timing.testRetry * 2 ** this.testFailures++, timing.test);
    // It may have lost our subscriptions without saying so.
    for (const s of this.subs.values()) if (!s.retry) this.request(s);
    this.changed();
    this.scheduleTest(0);
  }

  // --- housekeeping ----------------------------------------------------------

  /** Nobody listening and nothing to send: close after a while. */
  private checkIdle(): void {
    const idle = this.subs.size === 0 && this.outgoing.size === 0;
    if (!idle && this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    } else if (idle && !this.idleTimer && !this.stopped) {
      this.idleTimer = setTimeout(() => {
        this.stop();
        this.deps.gone(this.url);
      }, this.deps.timing.idle);
    }
  }

  private changed(): void {
    this.deps.opts.onStatus?.(this.url, this.status());
    this.deps.usable();
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    for (const o of [...this.outgoing.values()]) o.settle("closed");
    this.drop("closed");
    for (const t of [this.retryTimer, this.idleTimer, this.limitTimer]) if (t) clearTimeout(t);
    this.retryTimer = this.idleTimer = this.limitTimer = null;
    this.changed();
  }
}

function discard(ws: Socket): void {
  ws.onopen = ws.onmessage = ws.onclose = null;
  // `ws` reports an error for a socket closed while connecting; unheard, it
  // would take the whole process down.
  ws.onerror = () => {};
  try {
    if (ws.terminate) ws.terminate();
    else ws.close();
  } catch {
    /* already closed */
  }
}

/** The transport's way to the relays (see `TransportOptions.runtime`). */
export class RelayLinks {
  private readonly links = new Map<string, Link>();
  private readonly timing: LinkTiming;
  private readonly watchers = new Set<{
    relays: string[];
    up: boolean;
    handler: (up: boolean) => void;
  }>();
  private nextSub = 0;
  private closed = false;

  constructor(private readonly opts: RelayLinksOptions = {}) {
    this.timing = { ...LINK_TIMING, ...opts.timing };
  }

  /** Listen on these relays until `unsub()`, through every drop in between. */
  subscribe(
    relays: string[],
    filters: Filter[],
    options: SubscribeOptions = {},
  ): SubscriptionHandle {
    const urls = [...new Set(relays.map(relayKey))];
    const sub: Subscription = {
      id: `karm${++this.nextSub}`,
      filters,
      options,
      seen: new Set(),
      waitingFor: new Set(urls),
    };
    for (const url of urls) this.link(url)?.addSub(sub);
    return {
      unsub: () => {
        sub.options = {};
        for (const url of urls) this.links.get(url)?.removeSub(sub.id);
      },
    };
  }

  /**
   * Send an event through every relay. A relay that isn't connected gets it if
   * it comes back within `timeoutMs`. Resolves when each has answered or run out
   * of time; never rejects (reliability is the Session's job).
   */
  async publish(relays: string[], event: Event, timeoutMs = 10_000): Promise<void> {
    await Promise.all(
      [...new Set(relays.map(relayKey))].map(async (url) => {
        const link = this.link(url);
        if (!link) return;
        const startedAt = Date.now();
        const error = await link.send(event, timeoutMs);
        this.opts.onSend?.(url, Date.now() - startedAt, error ?? undefined);
      }),
    );
  }

  /**
   * Check every connection now, without waiting: the computer woke up, or
   * changed network.
   */
  wake(): void {
    for (const link of [...this.links.values()]) link.wake();
  }

  /** Is any of these relays connected (and, after `wake()`, has it answered since)? */
  reachable(relays: string[]): boolean {
    return relays.some((r) => this.links.get(relayKey(r))?.usable);
  }

  /** Hear when `reachable(relays)` changes. Returns a function that stops it. */
  onReachable(relays: string[], handler: (up: boolean) => void): () => void {
    const watcher = { relays, up: this.reachable(relays), handler };
    this.watchers.add(watcher);
    return () => this.watchers.delete(watcher);
  }

  private tellWatchers(): void {
    for (const w of [...this.watchers]) {
      const up = this.reachable(w.relays);
      if (up === w.up) continue;
      w.up = up;
      w.handler(up);
    }
  }

  /** Every relay in use, by url (without a trailing slash). */
  status(): Record<string, RelayLinkStatus> {
    return Object.fromEntries([...this.links].map(([url, link]) => [url, link.status()]));
  }

  close(): void {
    this.closed = true;
    for (const link of this.links.values()) link.stop();
    this.links.clear();
  }

  private link(url: string): Link | null {
    if (this.closed) return null;
    let link = this.links.get(url);
    if (!link) {
      link = new Link(url, {
        opts: this.opts,
        timing: this.timing,
        deliver: (from, sub, event) => this.deliver(from, sub, event),
        eose: (from, sub) => {
          if (sub.waitingFor.delete(from) && sub.waitingFor.size === 0) sub.options.onEose?.();
        },
        gone: (gone) => this.links.delete(gone),
        usable: () => this.tellWatchers(),
      });
      this.links.set(url, link);
    }
    return link;
  }

  /** Relays aren't trusted: check that the event is real and is what we asked for. */
  private deliver(url: string, sub: Subscription, event: Event): void {
    if (sub.seen.has(event.id)) return;
    try {
      if (!matchFilters(sub.filters, event) || !verifyEvent(event)) return;
    } catch {
      return; // malformed
    }
    // Only now: a forged copy mustn't make us ignore the real one.
    sub.seen.add(event.id);
    if (sub.seen.size > SEEN_CAP) sub.seen.delete(sub.seen.values().next().value!);
    this.opts.onDelivery?.(url);
    sub.options.onEvent?.(event);
  }
}
