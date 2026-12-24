import { LocalSigner } from "@formstr/core";
import { finalizeEvent, generateSecretKey, getPublicKey, type Event } from "nostr-tools";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";

import { LocalRelay, until } from "../test/localRelay";

import {
  PAIR_KIND,
  newPairSecret,
  openPairEvent,
  requestPairing,
  sendPairResult,
  type PairRequest,
} from "./pairing";
import { LINK_TIMING, RelayLinks, isClockRefusal, type RelayLinksOptions } from "./relayLinks";
import { connect, listen } from "./transport";
import type { NostrDuplex } from "./types";

const KIND = 20050;
const phoneKey = generateSecretKey();
const me = getPublicKey(generateSecretKey());
let n = 0;

/** A message from the phone to us. */
const message = (secondsAgo = 0): Event =>
  finalizeEvent(
    {
      kind: KIND,
      created_at: Math.floor(Date.now() / 1000) - secondsAgo,
      tags: [["p", me]],
      content: `message ${++n}`,
    },
    phoneKey,
  );

const FAST = {
  retry: [20, 40, 80],
  silence: 150,
  answer: 80,
  wakeAnswer: 60,
  limit: 150,
  testRetry: 100,
  testAnswer: 80,
};

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const c of cleanups.splice(0).reverse()) await c();
});

async function relay(): Promise<LocalRelay> {
  const r = await new LocalRelay().start();
  cleanups.push(() => r.stop());
  return r;
}

function links(opts: RelayLinksOptions = {}): RelayLinks {
  const l = new RelayLinks({ WebSocket, ...opts, timing: { ...FAST, ...opts.timing } });
  cleanups.push(() => l.close());
  return l;
}

/** Subscribe the way the computer does, and collect what arrives. */
function listenOn(l: RelayLinks, relays: string[]): Event[] {
  const got: Event[] = [];
  l.subscribe(relays, [{ kinds: [KIND], "#p": [me] }], { onEvent: (e) => got.push(e) });
  return got;
}

/** The phone sends a message through a working connection of its own. */
async function arrives(r: LocalRelay, got: Event[], secondsAgo = 0): Promise<void> {
  const e = message(secondsAgo);
  const phone = links();
  await phone.publish([r.url], e);
  await until(() => got.some((x) => x.id === e.id));
  expect(got.filter((x) => x.id === e.id)).toHaveLength(1);
}

describe("RelayLinks with a real relay: a message arrives after", () => {
  it("the relay restarts", async () => {
    const r = await relay();
    const got = listenOn(links(), [r.url]);
    await until(() => r.requests.length === 1);
    await r.stop();
    await new Promise((res) => setTimeout(res, 100)); // a few failed attempts
    await r.start();
    await until(() => r.requests.length === 2);
    await arrives(r, got);
  });

  it("the relay is down at the start", async () => {
    const r = await relay();
    await r.stop();
    const l = links();
    const got = listenOn(l, [r.url]);
    await until(() => l.status()[r.url].lastError !== null);
    await r.start();
    await until(() => r.requests.length === 1);
    await arrives(r, got);
  });

  it("a socket error", async () => {
    const r = await relay();
    const got = listenOn(links(), [r.url]);
    for (let i = 1; i <= 3; i++) {
      await until(() => r.requests.length === i);
      r.reset();
    }
    await until(() => r.requests.length === 4);
    await arrives(r, got);
  });

  it("the relay goes silent without closing", async () => {
    const r = await relay();
    const l = links();
    const got = listenOn(l, [r.url]);
    await until(() => r.requests.length === 1);
    r.silent = true;
    await until(() => r.connections >= 2);
    r.silent = false;
    await until(
      () => l.status()[r.url].connected && r.requests.some((q, i) => i > 0 && q.id === "karm1"),
    );
    await arrives(r, got);
  });

  it("the relay closes the subscription but not the socket", async () => {
    const r = await relay();
    const got = listenOn(links(), [r.url]);
    await until(() => r.requests.length === 1);
    r.closeSubscriptions("error: shutting down idle subscription");
    await until(() => r.requests.length === 2);
    expect(r.connections).toBe(1);
    await arrives(r, got);
  });

  it("a reconnect, from a sender whose clock is 60 s behind", async () => {
    const r = await relay();
    const got = listenOn(links(), [r.url]);
    await until(() => r.requests.length === 1);
    await arrives(r, got); // so a naive client would now ask only for newer events
    r.reset();
    await until(() => r.requests.filter((q) => q.id === "karm1").length === 2);
    for (const q of r.requests) expect(q.filters[0]).not.toHaveProperty("since");
    await arrives(r, got, 60);
  });

  it("the relay limits us: nothing new until the pause ends, other relays carry on", async () => {
    const slow = await relay();
    const other = await relay();
    const receiver = links();
    const viaSlow = listenOn(receiver, [slow.url]);
    const viaOther = listenOn(receiver, [other.url]);
    await until(() => slow.requests.length === 1 && other.requests.length === 1);

    const sender = links();
    slow.limitNext = 1;
    const first = message();
    const second = message();
    const started = Date.now();
    const sent = sender.publish([slow.url, other.url], first);
    await until(() => sender.status()[slow.url].limitedUntil !== null);
    const sent2 = sender.publish([slow.url, other.url], second);
    await until(() => viaOther.length === 2);
    expect(slow.received).toHaveLength(0);
    await Promise.all([sent, sent2]);
    expect(Date.now() - started).toBeGreaterThanOrEqual(FAST.limit);
    await until(() => viaSlow.length === 2);
  });

  it("sleep: wake() replaces a dead socket at once, without waiting", async () => {
    const r = await relay();
    const l = links({ timing: { silence: 60_000, retry: [60_000] } });
    const got = listenOn(l, [r.url]);
    await until(() => r.requests.length === 1);
    r.silent = true; // the old socket died while asleep
    l.wake();
    await until(() => r.connections === 2 && l.status()[r.url].connected);
    r.silent = false;
    r.reset(); // now a 60 s wait, which the next wake() skips
    await until(() => !l.status()[r.url].connected);
    l.wake();
    await until(() => r.requests.some((q, i) => i > 0 && q.id === "karm1"));
    await arrives(r, got);
  });

  it("one relay of two being down", async () => {
    const r = await relay();
    const got = listenOn(links(), ["ws://127.0.0.1:1", "not an address", r.url]);
    await until(() => r.requests.length === 1);
    await arrives(r, got);
  });
});

describe("the whole transport over RelayLinks", () => {
  it("the same session carries on after a relay restart", async () => {
    const r = await relay();
    const home = new LocalSigner();
    const edge = new LocalSigner();
    const listener = listen({ runtime: links(), signer: home, relays: [r.url] }, () => true);
    const atHome = new Promise<NostrDuplex>((res) => listener.onConnection(res));
    const phone = await connect(
      { runtime: links(), signer: edge, relays: [r.url] },
      { to: await home.getPublicKey() },
    );
    const reader = (await atHome).readable.getReader();
    const writer = phone.writable.getWriter();
    await writer.write(new Uint8Array([1]));
    expect((await reader.read()).value).toEqual(new Uint8Array([1]));
    await r.stop();
    await writer.write(new Uint8Array([2]));
    await new Promise((res) => setTimeout(res, 150));
    await r.start();
    expect((await reader.read()).value).toEqual(new Uint8Array([2]));
    await phone.close();
    await listener.close();
  });

  it(
    "pairing finishes when the answer is lost and the connection drops",
    { timeout: 15_000 },
    async () => {
      const r = await relay();
      const nodeKey = generateSecretKey();
      const node = new LocalSigner(nodeKey);
      const nodePk = getPublicKey(nodeKey);
      const phone = new LocalSigner();
      const secret = newPairSecret();
      const home = links();
      let asked = 0;
      home.subscribe([r.url], [{ kinds: [PAIR_KIND], "#p": [nodePk] }], {
        onEvent: (e) =>
          void openPairEvent<PairRequest>(node, e, "pair-request").then(async (req) => {
            if (req?.secret !== secret) return;
            if (++asked === 1) {
              // The first answer never arrives, and everyone is cut off.
              r.blackhole = true;
              await sendPairResult({ runtime: home, signer: node, relays: [r.url] }, e.pubkey, {
                ok: true,
              });
              r.blackhole = false;
              await r.stop();
              await r.start();
            } else
              await sendPairResult({ runtime: home, signer: node, relays: [r.url] }, e.pubkey, {
                ok: true,
              });
          }),
      });
      await until(() => r.requests.length === 1);
      const result = await requestPairing({
        runtime: links(),
        signer: phone,
        link: { pubkey: nodePk, relays: [r.url], secret },
        name: "Pixel 9",
        timeoutMs: 12_000,
      });
      expect(result.ok).toBe(true);
      expect(asked).toBeGreaterThanOrEqual(2);
    },
  );
});

describe("knowing whether a relay works", () => {
  const nodeKey = generateSecretKey();
  const selfTest = async () =>
    finalizeEvent(
      {
        kind: KIND,
        created_at: Math.floor(Date.now() / 1000),
        tags: [["p", me]],
        content: `t${++n}`,
      },
      nodeKey,
    );

  it("says listening only once our own test message came back, and keeps it to itself", async () => {
    const r = await relay();
    const l = links({ selfTest });
    const got = listenOn(l, [r.url]);
    await until(() => l.status()[r.url].listening);
    expect(l.status()[r.url].lastHeardAt).toBeGreaterThan(Date.now() - 5000);
    expect(got).toHaveLength(0);
    r.reset();
    await until(() => !l.status()[r.url].listening);
    await until(() => l.status()[r.url].listening); // tested again on the new connection
  });

  it("doesn't say listening for a relay that accepts messages but doesn't deliver them", async () => {
    const r = await relay();
    r.blackhole = true;
    const l = links({ selfTest });
    listenOn(l, [r.url]);
    await until(() => /doesn't deliver/.test(l.status()[r.url].lastError ?? ""));
    expect(l.status()[r.url]).toMatchObject({ connected: true, listening: false });
    r.blackhole = false; // it recovers, and so do we
    await until(() => l.status()[r.url].listening);
  });

  it("reports a refusal caused by our clock, and clears it once accepted", async () => {
    const r = await relay();
    const sends: Array<string | undefined> = [];
    const l = links({ onSend: (_url, _ms, error) => sends.push(error) });
    r.refuse = "rejected: created_at is more than 900 seconds in the future";
    await l.publish([r.url], message());
    expect(l.status()[r.url].clockProblem).toBe(r.refuse);
    r.refuse = null;
    await l.publish([r.url], message());
    expect(l.status()[r.url].clockProblem).toBeNull();
    expect(sends[0]).toMatch(/in the future/);
    expect(sends[1]).toBeUndefined();
  });

  it("recognises how relays word a wrong clock", () => {
    // As answered on 24 Dec 2026 by relay.formstr.app, relay.primal.net and relay.nostr.net.
    for (const why of [
      "rejected: created_at is more than 3600 seconds in the past",
      "rejected: created_at is more than 900 seconds in the future",
      "invalid: ephemeral event expired",
      "invalid: created_at too late",
    ])
      expect(isClockRefusal(why)).toBe(true);
    for (const why of [
      "blocked: not a paired device",
      "rate-limited: slow down",
      "invalid: bad signature",
    ])
      expect(isClockRefusal(why)).toBe(false);
  });
});

describe("untrusted relays", () => {
  it("drops forged events, events we didn't ask for, and copies from a second relay", async () => {
    const a = await relay();
    const b = await relay();
    const got = listenOn(links(), [a.url, b.url]);
    await until(() => a.requests.length === 1 && b.requests.length === 1);
    const real = message();
    const forged = { ...real, content: "changed" };
    const raw = (r: LocalRelay, e: Event) => {
      // Straight to the subscription, whatever its filters say.
      const clients = (r as unknown as { clients: Map<WebSocket, unknown> }).clients;
      for (const ws of clients.keys()) ws.send(JSON.stringify(["EVENT", "karm1", e]));
    };
    raw(a, forged);
    raw(a, finalizeEvent({ kind: 1, created_at: 1, tags: [], content: "other" }, phoneKey));
    await new Promise((r) => setTimeout(r, 30));
    expect(got).toHaveLength(0);
    raw(b, real); // the forged copy didn't make us ignore the real one
    raw(a, real);
    await until(() => got.length === 1);
    await new Promise((r) => setTimeout(r, 30));
    expect(got).toEqual([expect.objectContaining({ id: real.id, content: real.content })]);
  });
});

/** Sockets under the test's control, for the exact waits. */
class FakeSocket {
  static all: FakeSocket[] = [];
  static get last() {
    return FakeSocket.all[FakeSocket.all.length - 1];
  }
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: ((e: { message?: string }) => void) | null = null;
  onclose: ((e: object) => void) | null = null;
  sent: unknown[][] = [];
  closed = false;
  answersProbes = false;
  constructor(readonly url: string) {
    FakeSocket.all.push(this);
  }
  send(data: string) {
    const msg = JSON.parse(data) as unknown[];
    this.sent.push(msg);
    if (this.answersProbes && msg[0] === "REQ") this.say("EOSE", msg[1]);
  }
  close() {
    this.closed = true;
  }
  say(...msg: unknown[]) {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
}

const sentIds = (s: FakeSocket) =>
  s.sent.filter((m) => m[0] === "EVENT").map((m) => (m[1] as Event).id);

describe("the waits", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(0.5); // no variation
    FakeSocket.all = [];
    return () => vi.restoreAllMocks();
  });
  const start = () => {
    const l = new RelayLinks({ WebSocket: FakeSocket });
    cleanups.push(() => l.close());
    const got = listenOn(l, ["wss://r"]);
    return { l, got };
  };

  it("reconnects after 1, 2, 4, 8, 15, then every 30 s, and never gives up", () => {
    start();
    for (const wait of [1, 2, 4, 8, 15, 30, 30, 30]) {
      const before = FakeSocket.all.length;
      FakeSocket.last.onerror?.({ message: "refused" });
      vi.advanceTimersByTime(wait * 1000 - 1);
      expect(FakeSocket.all).toHaveLength(before);
      vi.advanceTimersByTime(1);
      expect(FakeSocket.all).toHaveLength(before + 1);
    }
  });

  it("starts the waits over after 60 s connected, not before", () => {
    start();
    FakeSocket.last.onerror?.({}); // the next wait is 2 s
    vi.advanceTimersByTime(1000);
    FakeSocket.last.onopen?.();
    FakeSocket.last.onclose?.({});
    vi.advanceTimersByTime(1999);
    expect(FakeSocket.all).toHaveLength(2);
    vi.advanceTimersByTime(1);
    const s = FakeSocket.last;
    s.onopen?.();
    for (let i = 0; i < 4; i++) {
      vi.advanceTimersByTime(20_000);
      s.say("NOTICE", "hello");
    }
    s.onclose?.({});
    vi.advanceTimersByTime(1000);
    expect(FakeSocket.all).toHaveLength(4);
  });

  it("gives up on a socket that never opens", () => {
    start();
    vi.advanceTimersByTime(LINK_TIMING.open);
    expect(FakeSocket.all[0].closed).toBe(true);
    vi.advanceTimersByTime(1000);
    expect(FakeSocket.all).toHaveLength(2);
  });

  it("asks after 25 s of silence, and reconnects if there's no answer in 10 s", () => {
    start();
    const s = FakeSocket.last;
    s.onopen?.();
    vi.advanceTimersByTime(25_000);
    const probe = s.sent[s.sent.length - 1] as [string, string, object];
    expect(probe[2]).toMatchObject({ limit: 0 });
    s.say("EOSE", probe[1]);
    expect(s.sent).toContainEqual(["CLOSE", probe[1]]);
    vi.advanceTimersByTime(34_999);
    expect(FakeSocket.all).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(FakeSocket.all).toHaveLength(2);
    expect(s.closed).toBe(true);
  });

  it("pauses a limiting relay for 5 s, then 10 s, up to 60 s", () => {
    const { l } = start();
    const s = FakeSocket.last;
    s.answersProbes = true;
    s.onopen?.();
    for (const pause of [5, 10, 20, 40, 60, 60]) {
      s.say("NOTICE", "rate-limited: slow down");
      expect(l.status()["wss://r"].limitedUntil).toBe(Date.now() + pause * 1000);
      const e = message();
      void l.publish(["wss://r"], e, 120_000);
      vi.advanceTimersByTime(pause * 1000);
      expect(sentIds(s)).not.toContain(e.id);
      vi.advanceTimersByTime(1);
      expect(sentIds(s)).toContain(e.id);
      s.say("OK", e.id, true, "");
    }
  });

  it("closes a connection nobody uses", () => {
    const l = new RelayLinks({ WebSocket: FakeSocket });
    const { unsub } = l.subscribe(["wss://r"], [{ kinds: [KIND] }]);
    FakeSocket.last.onopen?.();
    unsub();
    vi.advanceTimersByTime(LINK_TIMING.idle);
    expect(FakeSocket.all.every((s) => s.closed)).toBe(true);
    const before = FakeSocket.all.length;
    vi.advanceTimersByTime(120_000);
    expect(FakeSocket.all).toHaveLength(before);
    expect(l.status()).toEqual({});
  });
});
