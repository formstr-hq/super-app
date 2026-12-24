/** How a session gets through gaps, and how fast it gives up when there's nobody there. */
import { LocalSigner } from "@formstr/core";
import type { SubscribeOptions } from "@formstr/core";
import { matchFilters, type Event, type Filter } from "nostr-tools";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";

import { LocalRelay, until } from "../test/localRelay";

import { FrameType, type Frame } from "./frame";
import { RelayLinks } from "./relayLinks";
import { Session } from "./session";
import { connect, listen } from "./transport";
import type { NostrDuplex, TransportRuntime } from "./types";

const S = 1000;
const text = (b?: Uint8Array) => new TextDecoder().decode(b);
const bytes = (s: string) => new TextEncoder().encode(s);

/** A phone and a computer; either's internet can go, and frames can be lost. */
function pair() {
  const state = {
    phoneOnline: true,
    computerOnline: true,
    /** Frames that don't make it. */
    lose: (_: Frame, _from: "phone" | "computer") => false,
  };
  const sent: Array<{ from: "phone" | "computer"; type: FrameType; at: number }> = [];
  const received: Record<"phone" | "computer", string[]> = { phone: [], computer: [] };
  const route = (from: "phone" | "computer") => (frame: Frame) => {
    sent.push({ from, type: frame.type, at: Date.now() });
    if (!state.phoneOnline || !state.computerOnline || state.lose(frame, from)) return;
    const to = from === "phone" ? computer : phone;
    setTimeout(() => to.deliver(frame), 50);
  };
  const id = "00112233445566778899aabbccddeeff";
  const phone: Session = new Session({
    peer: "c",
    role: "initiator",
    sessionId: id,
    send: route("phone"),
    linkUp: () => state.phoneOnline,
  });
  const computer: Session = new Session({
    peer: "p",
    role: "responder",
    sessionId: id,
    send: route("computer"),
  });
  const ended = { phone: false, computer: false };
  for (const [name, s] of [
    ["phone", phone],
    ["computer", computer],
  ] as const) {
    void s.duplex.closed.then(() => (ended[name] = true));
    void (async () => {
      const reader = s.duplex.readable.getReader();
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return;
        received[name].push(text(value));
      }
    })().catch(() => {});
  }
  const writers = {
    phone: phone.duplex.writable.getWriter(),
    computer: computer.duplex.writable.getWriter(),
  };
  for (const w of Object.values(writers)) w.closed.catch(() => {});
  return {
    state,
    phone,
    computer,
    sent,
    received,
    ended,
    say: (from: "phone" | "computer", s: string) => void writers[from].write(bytes(s)),
    setPhoneOnline(up: boolean) {
      state.phoneOnline = up;
      phone.linkChanged(up);
    },
    async open() {
      const started = phone.start();
      await vi.advanceTimersByTimeAsync(200);
      await started;
    },
  };
}

describe("a session", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());
  const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

  it("gives up on a computer that doesn't answer after 12 s", async () => {
    const p = pair();
    p.state.computerOnline = false;
    const started = p.phone.start().then(
      () => "open",
      () => "gave up",
    );
    let result = "";
    void started.then((r) => (result = r));
    await pass(11.9 * S);
    expect(result).toBe("");
    expect(p.sent.filter((f) => f.type === FrameType.Syn)).toHaveLength(8);
    await pass(0.2 * S);
    expect(result).toBe("gave up");
  });

  it("opens as soon as the computer is there, without waiting for the next attempt", async () => {
    const p = pair();
    p.state.computerOnline = false;
    const started = p.phone.start();
    await pass(8 * S);
    p.state.computerOnline = true;
    await pass(1.7 * S);
    await started;
  });

  it("stays up while anything arrives, even if every Pong is lost", async () => {
    const p = pair();
    await p.open();
    p.state.lose = (f) => f.type === FrameType.Pong;
    // The agent's words are the only sign of life, one every 20 s.
    for (let i = 0; i < 15; i++) {
      p.say("computer", `word ${i}`);
      await pass(20 * S);
    }
    expect(p.ended.phone).toBe(false);
    expect(p.received.phone).toHaveLength(15);
  });

  it("notices a computer that's gone, with the phone's own internet fine", async () => {
    const p = pair();
    await p.open();
    p.state.computerOnline = false;
    await pass(50 * S);
    expect(p.ended.phone).toBe(true);
  });

  it.each([5, 60, 110])("carries on after %i s without internet, losing nothing", async (secs) => {
    const p = pair();
    await p.open();
    p.setPhoneOnline(false);
    p.say("phone", "typed offline");
    await pass((secs * S) / 2);
    p.say("computer", "the answer");
    await pass((secs * S) / 2);
    expect(p.ended).toEqual({ phone: false, computer: false });
    p.setPhoneOnline(true);
    await pass(1 * S);
    expect(p.received).toEqual({ phone: ["the answer"], computer: ["typed offline"] });
    await pass(60 * S);
    expect(p.ended).toEqual({ phone: false, computer: false });
    expect(p.received).toEqual({ phone: ["the answer"], computer: ["typed offline"] });
  });

  it("has the missed answer within seconds, whenever the phone comes back", async () => {
    // The computer keeps sending it again, less and less often. Coming back just
    // after one of those must not mean waiting for the next.
    for (let away = 10; away <= 70; away += 1) {
      const p = pair();
      await p.open();
      p.setPhoneOnline(false);
      p.say("computer", "the answer");
      await pass(away * S);
      p.setPhoneOnline(true);
      await pass(3.3 * S);
      expect(p.received.phone, `after ${away} s`).toEqual(["the answer"]);
      void p.phone.close();
      void p.computer.close();
    }
  });

  it("carries on through internet that keeps coming and going", async () => {
    const p = pair();
    await p.open();
    for (let i = 0; i < 20; i++) {
      p.setPhoneOnline(false);
      p.say("computer", `${i} `);
      await pass(40 * S);
      p.setPhoneOnline(true);
      await pass(3 * S);
    }
    expect(p.ended).toEqual({ phone: false, computer: false });
    expect(p.received.phone.join("")).toBe(Array.from({ length: 20 }, (_, i) => `${i} `).join(""));
  });

  it("ends on both sides after more than 2 minutes", async () => {
    const p = pair();
    await p.open();
    p.setPhoneOnline(false);
    await pass(140 * S);
    expect(p.ended).toEqual({ phone: true, computer: true });
  });

  it("check() finds out in 4 s, and leaves a live session alone", async () => {
    const p = pair();
    await p.open();
    p.phone.check();
    await pass(10 * S);
    expect(p.ended.phone).toBe(false);

    p.state.computerOnline = false;
    p.phone.check();
    await pass(3.9 * S);
    expect(p.ended.phone).toBe(false);
    await pass(0.2 * S);
    expect(p.ended.phone).toBe(true);
  });

  it("check() waits for our own connection before blaming the computer", async () => {
    const p = pair();
    await p.open();
    p.setPhoneOnline(false);
    p.phone.check();
    await pass(30 * S);
    expect(p.ended.phone).toBe(false);
    p.setPhoneOnline(true);
    await pass(10 * S);
    expect(p.ended.phone).toBe(false);
  });

  it("check() after hours asleep doesn't wait at all", async () => {
    const p = pair();
    await p.open();
    vi.setSystemTime(Date.now() + 3 * 3600 * S); // timers stood still meanwhile
    p.phone.check();
    await pass(0);
    expect(p.ended.phone).toBe(true);
  });
});

/** An in-memory relay that both sides reach. */
class Bus implements TransportRuntime {
  subs = new Set<{ filters: Filter[]; options?: SubscribeOptions }>();
  events: Event[] = [];
  subscribe(_: string[], filters: Filter[], options?: SubscribeOptions) {
    const s = { filters, options };
    this.subs.add(s);
    return { unsub: () => void this.subs.delete(s) };
  }
  async publish(_: string[], event: Event) {
    this.events.push(event);
    for (const s of [...this.subs])
      if (matchFilters(s.filters, event)) setTimeout(() => s.options?.onEvent?.(event), 1);
  }
}

describe("a computer that restarted", () => {
  const relays = ["wss://bus"];
  async function setup() {
    const runtime = new Bus();
    const computer = new LocalSigner();
    const phone = new LocalSigner();
    const phonePk = await phone.getPublicKey();
    const computerPk = await computer.getPublicKey();
    const opts = { runtime, signer: computer, relays };
    const start = () => listen(opts, (pk) => pk === phonePk);
    const node = start();
    /** The computer stops without a goodbye and starts again, with no memory of the session. */
    const restart = async () => {
      for (const s of runtime.subs)
        if (s.filters[0]["#p"]?.[0] === computerPk) runtime.subs.delete(s);
      const again = start();
      await new Promise((r) => setTimeout(r, 20));
      return again;
    };
    const open = async () => {
      const d = await connect({ runtime, signer: phone, relays }, { to: computerPk });
      let closed = false;
      void d.closed.then(() => (closed = true));
      return { d, isClosed: () => closed };
    };
    return { runtime, phone, phonePk, computerPk, open, node, restart };
  }

  it("says goodbye when it stops on purpose", async () => {
    const t = await setup();
    const { isClosed } = await t.open();
    await t.node.close();
    await until(isClosed, 500);
  });

  it("answers a message for a session it doesn't know, and the phone reconnects", async () => {
    const t = await setup();
    const one = await t.open();
    const node = await t.restart();
    void one.d.writable
      .getWriter()
      .write(bytes("hello?"))
      .catch(() => {});
    await until(one.isClosed, 1000);
    const two = await t.open();
    expect(two.isClosed()).toBe(false);
    await node.close();
  });

  it("tells the phone as it starts, before the phone says anything", async () => {
    const t = await setup();
    const one = await t.open();
    const node = await t.restart();
    await node.announce([t.phonePk]);
    await until(one.isClosed, 1000);
    // A live session survives an announcement.
    const two = await t.open();
    await node.announce([t.phonePk]);
    await new Promise((r) => setTimeout(r, 100));
    expect(two.isClosed()).toBe(false);
    await node.close();
  });

  it("never answers a stranger, an Ack or a Fin", async () => {
    const t = await setup();
    const { Wire } = await import("./wire");
    const frame = (type: FrameType): Frame => ({
      session: "ab".repeat(16),
      type,
      seq: 0,
      ack: 0,
      payload: new Uint8Array(0),
    });
    const computerPk = t.computerPk;
    const phone = new Wire({ runtime: t.runtime, signer: t.phone, relays });
    const stranger = new Wire({ runtime: t.runtime, signer: new LocalSigner(), relays });
    await phone.send(computerPk, frame(FrameType.Ack));
    await phone.send(computerPk, frame(FrameType.Fin));
    await stranger.send(computerPk, frame(FrameType.Ping));
    await new Promise((r) => setTimeout(r, 100));
    expect(t.runtime.events).toHaveLength(3); // only ours
    await phone.send(computerPk, frame(FrameType.Ping));
    await phone.send(computerPk, frame(FrameType.Ping));
    await new Promise((r) => setTimeout(r, 100));
    expect(t.runtime.events).toHaveLength(6); // and one answer, not two
    await t.node.close();
  });
});

describe("over real sockets", () => {
  const cleanups: Array<() => unknown> = [];
  afterEach(async () => {
    for (const c of cleanups.splice(0).reverse()) await c();
  });
  const timing = { retry: [20, 40, 80], wakeAnswer: 100 };

  async function setup() {
    const relay = await new LocalRelay().start();
    const computerLinks = new RelayLinks({ WebSocket, timing });
    const phoneLinks = new RelayLinks({ WebSocket, timing });
    const computer = new LocalSigner();
    const phone = new LocalSigner();
    const relays = [relay.url];
    const node = listen({ runtime: computerLinks, signer: computer, relays }, () => true);
    const accepted: NostrDuplex[] = [];
    node.onConnection((d) => accepted.push(d));
    cleanups.push(
      () => relay.stop(),
      () => computerLinks.close(),
      () => phoneLinks.close(),
      () => node.close(),
    );
    const open = async () =>
      connect(
        { runtime: phoneLinks, signer: phone, relays },
        { to: await computer.getPublicKey() },
      );
    return { relay, phoneLinks, relays, accepted, open };
  }

  it("waking up on a dead socket: the same session is back without waiting for a timer", async () => {
    const t = await setup();
    const d = await t.open();
    let closed = false;
    void d.closed.then(() => (closed = true));
    t.relay.silent = true; // the socket looks open, but nothing comes through
    const changes: boolean[] = [];
    t.phoneLinks.onReachable(t.relays, (up) => changes.push(up));
    t.phoneLinks.wake();
    d.check();
    expect(t.phoneLinks.reachable(t.relays)).toBe(false); // in doubt
    await until(() => t.relay.connections >= 3);
    t.relay.silent = false;
    await until(() => t.phoneLinks.reachable(t.relays));
    void d.writable.getWriter().write(bytes("still me"));
    const { value } = await t.accepted[0].readable.getReader().read();
    expect(text(value)).toBe("still me");
    expect(closed).toBe(false);
    expect(t.accepted).toHaveLength(1);
    expect(changes).toEqual([false, true]);
  });

  it("an attempt made while offline goes through when a relay is back", async () => {
    const t = await setup();
    await t.relay.stop();
    const opening = t.open();
    await new Promise((r) => setTimeout(r, 300));
    await t.relay.start();
    await opening;
  });
});
