import type { Event } from "nostr-tools";
import { afterEach, describe, expect, it, vi } from "vitest";

import { localCache, setCacheStore } from "./cache";

type Handlers = { onEvent: (e: Event) => void; onEose?: () => void };
const event = (id: string) => ({ id }) as Event;
afterEach(() => {
  setCacheStore(null);
  vi.useRealTimers();
});

describe("localCache", () => {
  it("is empty while signed out", async () => {
    localCache.write([event("a")]);
    expect(await localCache.read({ kinds: [1] })).toEqual([]);
  });

  it("reads the store without asking relays, and lets go of it", async () => {
    const unobserve = vi.fn();
    const observe = vi.fn((_: unknown, h: Handlers) => {
      setTimeout(() => {
        h.onEvent(event("a"));
        h.onEvent(event("b"));
        h.onEose?.();
      });
      return { id: "1", update: vi.fn(), unobserve };
    });
    setCacheStore({ observe, addEvents: vi.fn() } as never);
    expect((await localCache.read({ kinds: [1] })).map((e) => e.id)).toEqual(["a", "b"]);
    expect(observe.mock.calls[0]).toContainEqual({ localOnly: true });
    expect(unobserve).toHaveBeenCalledTimes(1);
  });

  it("doesn't wait forever for a store that is empty", async () => {
    vi.useFakeTimers();
    const observe = (_: unknown, h: Handlers) => {
      setTimeout(() => h.onEose?.(), 1);
      return { id: "1", update: vi.fn(), unobserve: vi.fn() };
    };
    setCacheStore({ observe, addEvents: vi.fn() } as never);
    const read = localCache.read({ kinds: [1] });
    await vi.advanceTimersByTimeAsync(900);
    expect(await read).toEqual([]);
  });

  it("waits for a store that is still loading, but not for one that has nothing", async () => {
    vi.useFakeTimers();
    let handlers!: Handlers;
    const observe = (_: unknown, h: Handlers) => {
      handlers = h;
      setTimeout(() => h.onEose?.(), 1);
      return { id: "1", update: vi.fn(), unobserve: vi.fn() };
    };
    setCacheStore({ observe, addEvents: vi.fn() } as never);
    const early = localCache.read({ kinds: [1] });
    await vi.advanceTimersByTimeAsync(300);
    handlers.onEvent(event("late"));
    await vi.advanceTimersByTimeAsync(100);
    expect(await early).toHaveLength(1);

    // It all loads at once, so from here on nothing means nothing.
    const done = vi.fn();
    void localCache.read({ kinds: [1] }).then(done);
    await vi.advanceTimersByTimeAsync(50);
    expect(done).toHaveBeenCalledWith([]);
  });
});
