import type { AddressInfo } from "node:net";

import {
  finalizeEvent,
  generateSecretKey,
  matchFilters,
  type Event,
  type Filter,
} from "nostr-tools";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocket, WebSocketServer } from "ws";

import { NotSentError, RelaysUnreachableError, SharedRelays } from "./SharedRelays";

// Node 20 has none of its own.
(globalThis as { WebSocket?: unknown }).WebSocket ??= WebSocket;

const key = generateSecretKey();
let clock = 1_700_000_000;
const event = (kind = 1, tags: string[][] = []) =>
  finalizeEvent({ kind, tags, content: "", created_at: clock++ }, key);

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const it of cleanup.splice(0).reverse()) await it();
});

type Mode = "works" | "refuses" | "silent" | "rejects" | "too old" | "closes";
const REFUSAL = {
  rejects: "blocked: not you",
  // What relay.formstr.app says to anything signed over an hour ago.
  "too old": "rejected: created_at is more than 3600 seconds in the past",
};
async function relay(mode: Mode = "works") {
  const state = {
    mode,
    events: [] as Event[],
    connections: 0,
    offered: 0,
    got: [] as string[],
    most: Infinity,
  };
  const subs = new Map<string, { ws: WebSocket; filters: Filter[] }>();
  const server = new WebSocketServer({
    port: 0,
    host: "127.0.0.1",
    // What relay.formstr.app does with too many connections.
    verifyClient: (_: unknown, done: (ok: boolean, code?: number) => void) =>
      done(state.mode !== "refuses", 429),
  });
  await new Promise((r) => server.once("listening", r));
  server.on("connection", (ws) => {
    state.connections++;
    ws.on("message", (data) => {
      const [type, a, ...rest] = JSON.parse(String(data));
      if (state.mode === "silent") return;
      if (type === "REQ") {
        if (state.mode === "closes") return ws.send(JSON.stringify(["CLOSED", a, "error: busy"]));
        subs.set(a, { ws, filters: rest });
        const found = state.events.filter((e) => matchFilters(rest, e));
        found.sort((x, y) => y.created_at - x.created_at);
        for (const e of found.slice(0, state.most)) ws.send(JSON.stringify(["EVENT", a, e]));
        ws.send(JSON.stringify(["EOSE", a]));
      }
      if (type === "EVENT") {
        const ok = state.mode !== "rejects" && state.mode !== "too old";
        state.offered++;
        if (ok && !state.events.some((e) => e.id === a.id)) state.events.push(a);
        ws.send(
          JSON.stringify(["OK", a.id, ok, ok ? "" : REFUSAL[state.mode as keyof typeof REFUSAL]]),
        );
        if (ok)
          for (const [id, s] of subs)
            if (matchFilters(s.filters, a)) s.ws.send(JSON.stringify(["EVENT", id, a]));
      }
    });
  });
  cleanup.push(() => {
    for (const ws of server.clients) ws.terminate();
    return new Promise((r) => server.close(r));
  });
  const url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  const drop = () => {
    for (const ws of server.clients) ws.terminate();
  };
  return Object.assign(state, { url, drop });
}
function shared(options: ConstructorParameters<typeof SharedRelays>[0]) {
  const it = new SharedRelays(options);
  cleanup.push(() => it.dispose());
  return it;
}
const ids = (events: Event[]) => events.map((e) => e.id).sort();

describe("SharedRelays", () => {
  it("doesn't take a relay that refuses for an empty one", async () => {
    const [a, b] = [await relay("refuses"), await relay("refuses")];
    const relays = shared({ relays: [a.url, b.url] });
    await expect(relays.querySync([a.url, b.url], { kinds: [1] })).rejects.toThrow(
      RelaysUnreachableError,
    );
    expect(relays.status().relays.map((r) => r.ok)).toEqual([false, false]);
    b.mode = "works";
    relays.wake();
    expect(await relays.querySync([a.url, b.url], { kinds: [1] })).toEqual([]);
  });

  it("answers from the others, and the cache for the one that's gone", async () => {
    const [a, b] = [await relay(), await relay("closes")];
    const [here, kept] = [event(), event()];
    a.events.push(here);
    const cache = { read: vi.fn(async () => [kept]), write: vi.fn((_: Event[]) => {}) };
    const relays = shared({ relays: [a.url, b.url], cache });
    expect(ids(await relays.querySync([a.url, b.url], { kinds: [1], limit: 5 }))).toEqual(
      ids([here, kept]),
    );
    expect(cache.read).toHaveBeenCalledWith({ kinds: [1] });
    expect(cache.write.mock.calls.map(([events]) => ids(events))).toEqual([[here.id]]);
    // Everyone answered: what's only in the cache no longer counts.
    expect(ids(await relays.querySync([a.url], { kinds: [1] }))).toEqual([here.id]);
  });

  it("picks the first relay that answers, in the order given", async () => {
    const [a, b, c] = [await relay("refuses"), await relay(), await relay()];
    const relays = shared({ relays: [a.url, b.url, c.url] });
    expect(await relays.firstToAnswer([a.url, b.url, c.url])).toBe(b.url);
    expect(await relays.firstToAnswer([c.url, b.url])).toBe(c.url);
    await expect(relays.firstToAnswer([a.url])).rejects.toThrow(RelaysUnreachableError);
  });

  it("doesn't wait for a relay that failed before", async () => {
    const [a, b] = [await relay(), await relay("refuses")];
    const relays = shared({ relays: [a.url, b.url] });
    await relays.querySync([a.url, b.url], { kinds: [1] });
    const before = Date.now();
    await relays.querySync([a.url, b.url], { kinds: [1] });
    expect(Date.now() - before).toBeLessThan(500);
    expect(a.connections).toBe(1);
  });

  // It used to close its own subscription over and over, and then nothing using it ever finished.
  it.each(["works", "closes"] as const)(
    "goes on with a relay that's back after failing, when it %s",
    async (mode) => {
      const [a, b] = [await relay(), await relay("refuses")];
      a.events.push(event());
      b.events.push(event(0));
      const relays = shared({ relays: [a.url, b.url] });
      const read = () => relays.querySync([a.url, b.url], { kinds: [1] });
      await read();
      b.mode = mode;
      // Its rest is over: this connects again on the side, and asks whether it answers.
      const now = Date.now();
      vi.spyOn(Date, "now").mockImplementation(() => now + 6000);
      cleanup.push(() => vi.restoreAllMocks());
      await read();
      await vi.waitFor(() => expect(b.connections).toBe(1));
      relays.wake();
      const answer = Promise.race([
        read(),
        new Promise((_, fail) => setTimeout(() => fail(new Error("never finished")), 1000)),
      ]);
      await expect(answer).resolves.toHaveLength(1);
      expect(b.connections).toBe(1);
    },
  );

  it("gives up on a silent relay instead of calling it empty", async () => {
    const a = await relay("silent");
    const relays = shared({ relays: [a.url], copied: [7] });
    await expect(relays.querySync([a.url], { kinds: [7] }, 100)).rejects.toThrow(/Can't reach/);
    expect(relays.status().relays[0].problem).toBe("didn't answer");
  });

  it("waits for a silent relay once, not on every read", async () => {
    const [a, b] = [await relay(), await relay("silent")];
    const relays = shared({ relays: [a.url, b.url] });
    const read = async () => {
      const before = Date.now();
      await relays.querySync([a.url, b.url], { kinds: [1] }, 300);
      return Date.now() - before;
    };
    expect(await read()).toBeGreaterThanOrEqual(290);
    for (let i = 0; i < 3; i++) expect(await read()).toBeLessThan(150);
    b.mode = "works";
    b.events.push(event());
    relays.wake();
    await vi.waitFor(async () =>
      expect(await relays.querySync([a.url, b.url], { kinds: [1] })).toHaveLength(1),
    );
  });

  it("copies what's kept on one relay, and reads the copies only when that one is gone", async () => {
    const [main, other] = [await relay(), await relay()];
    const relays = shared({ relays: [main.url, other.url], copied: [7] });
    const change = event(7);
    main.events.push(change);
    await relays.querySync([main.url], { kinds: [7] });
    await vi.waitFor(() => expect(ids(other.events)).toEqual([change.id]));
    other.events.push(event(7));
    expect(ids(await relays.querySync([main.url], { kinds: [7] }))).toEqual([change.id]);
    main.mode = "refuses";
    main.drop();
    await vi.waitFor(async () =>
      expect(await relays.querySync([main.url], { kinds: [7] })).toHaveLength(2),
    );
  });

  it("is saved once one relay has it, and says how many do", async () => {
    const [a, b, c] = [await relay("silent"), await relay(), await relay("rejects")];
    const relays = shared({ relays: [a.url, b.url, c.url] });
    const said = vi.fn();
    relays.onStatus(said);
    const e = event();
    const before = Date.now();
    await relays.publish([a.url, b.url, c.url], e);
    expect(Date.now() - before).toBeLessThan(1000);
    expect(relays.status().sent).toEqual({ accepted: [b.url], asked: 3 });
    expect(said).toHaveBeenCalled();
    // Read back even from a relay that doesn't have it yet.
    c.mode = "works";
    expect(ids(await relays.querySync([c.url], { kinds: [1] }))).toEqual([e.id]);
  });

  it("says so when no relay took a change, and forgets it", async () => {
    const [a, b] = [await relay("rejects"), await relay("refuses")];
    const relays = shared({ relays: [a.url, b.url] });
    const sent = relays.publish([a.url, b.url], event());
    await expect(sent).rejects.toThrow(NotSentError);
    await expect(sent).rejects.toThrow(/blocked: not you/);
    expect(await relays.querySync([a.url], { kinds: [1] })).toEqual([]);
  });

  it("requires the one relay a copied kind belongs on, then sends the copies", async () => {
    const [main, other] = [await relay("rejects"), await relay()];
    const relays = shared({ relays: [main.url, other.url], copied: [7] });
    await expect(relays.publish([main.url], event(7))).rejects.toThrow(NotSentError);
    expect(other.events).toEqual([]);
    main.mode = "works";
    await relays.publish([main.url], event(7));
    await vi.waitFor(() => expect(other.events).toHaveLength(1));
  });

  it("keeps copied kinds on both main relays, and works with either", async () => {
    const [a, b, c] = [await relay(), await relay(), await relay()];
    const make = () => shared({ relays: [a.url, b.url, c.url], copied: [7], main: [a.url, b.url] });
    const [first, second] = [event(7), event(7)];
    a.mode = "refuses";
    await make().publish([a.url], first);
    expect(ids(b.events)).toEqual([first.id]);
    // Whoever reads next gives the other one what it missed.
    a.mode = "works";
    a.events.push(second);
    expect(ids(await make().querySync([a.url], { kinds: [7] }))).toEqual(ids([first, second]));
    for (const r of [a, b, c])
      await vi.waitFor(() => expect(ids(r.events)).toEqual(ids([first, second])));
    b.mode = "refuses";
    b.drop();
    expect(await make().querySync([a.url], { kinds: [7] })).toHaveLength(2);
  });

  it("offers a copy once to a relay that only takes recent events", async () => {
    const [a, b] = [await relay(), await relay("too old")];
    a.events.push(event(7));
    const relays = shared({ relays: [a.url, b.url], copied: [7] });
    for (let i = 0; i < 3; i++) {
      await relays.querySync([a.url], { kinds: [7] });
      await vi.waitFor(() => expect(b.offered).toBe(1));
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(b.offered).toBe(1);
  });

  it("only believes there's nothing from the relay it belongs on", async () => {
    const [a, b] = [await relay("refuses"), await relay()];
    const options = { relays: [a.url, b.url], copied: [7], main: [a.url, b.url] };
    await expect(shared(options).querySync([a.url], { kinds: [7] })).rejects.toThrow(/Can't reach/);
    expect(await shared(options).querySync([b.url], { kinds: [7] })).toEqual([]);
  });

  it("uses one connection for a relay that's spelled differently", async () => {
    const a = await relay();
    const relays = shared({ relays: [a.url.replace(/\/$/, "")], copied: [7] });
    a.events.push(event(7));
    await relays.querySync([a.url], { kinds: [7] });
    await relays.publish([a.url], event());
    expect(a.connections).toBe(1);
    expect(a.events).toHaveLength(2);
  });

  it("subscribes again after a drop, and doesn't report our own changes", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
    cleanup.push(() => vi.useRealTimers());
    const a = await relay();
    const relays = shared({ relays: [a.url] });
    const [heard, eose] = [vi.fn(), vi.fn()];
    const sub = relays.subscribe([a.url], [{ kinds: [1] }], { onEvent: heard, onEose: eose });
    await vi.waitFor(() => expect(eose).toHaveBeenCalledTimes(1));
    await relays.publish([a.url], event());
    a.drop();
    a.events.push(event());
    await vi.advanceTimersByTimeAsync(6000);
    await vi.waitFor(() => expect(heard).toHaveBeenCalledTimes(1));
    sub.unsub();
  });

  it("compares what each relay really has, however much, and says which couldn't be asked", async () => {
    const [a, b, c] = [await relay(), await relay(), await relay("refuses")];
    const all = Array.from({ length: 250 }, () => event());
    a.events.push(...all);
    b.events.push(...all.slice(0, 9));
    a.most = 100;
    const cache = { read: vi.fn(async () => all), write: vi.fn() };
    const relays = shared({ relays: [a.url, b.url, c.url], cache });
    const { events, relays: copies } = await relays.compare([{ kinds: [1] }]);
    expect(ids(events)).toEqual(ids(all));
    expect(copies.map((r) => r.missing?.length)).toEqual([0, 241, undefined]);
    expect(copies[2].problem).toBeTruthy();
    expect(cache.read).not.toHaveBeenCalled();
  });

  it("counts an older version of something as missing", async () => {
    const [a, b] = [await relay(), await relay()];
    const [old, now] = [event(32302, [["d", "x"]]), event(32302, [["d", "x"]])];
    a.events.push(old);
    b.events.push(now);
    const { events, relays: copies } = await shared({ relays: [a.url, b.url] }).compare([
      { kinds: [32302] },
    ]);
    expect(ids(events)).toEqual([now.id]);
    expect(copies.map((r) => r.missing?.length)).toEqual([1, 0]);
  });

  it("sends each relay what it's missing, and says why one didn't take it", async () => {
    const [a, b, c] = [await relay(), await relay(), await relay("too old")];
    a.events.push(event(), event(), event());
    const relays = shared({ relays: [a.url, b.url, c.url] });
    const progress = vi.fn();
    const problems = await relays.resend(await relays.compare([{ kinds: [1] }]), progress);
    expect(ids(b.events)).toEqual(ids(a.events));
    expect(c.offered).toBe(1); // the others are older still
    expect([...problems]).toEqual([[c.url, expect.stringMatching(/in the past/)]]);
    expect(progress).toHaveBeenLastCalledWith(6, 6);
    const after = await relays.compare([{ kinds: [1] }]);
    expect(after.relays.map((r) => r.missing?.length)).toEqual([0, 0, 3]);
  });
});
