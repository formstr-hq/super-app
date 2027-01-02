import type { Event, Filter } from "nostr-tools";
import type { SimplePool } from "nostr-tools/pool";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { keepListening } from "./keepListening";

type Params = Parameters<SimplePool["subscribeMany"]>[2];

describe("listening to relays", () => {
  let asked: Array<{ relay: string; filter: Filter; params: Params }>;
  const pool = {
    subscribeMany: (relays: string[], filter: Filter, params: Params) => {
      asked.push({ relay: relays[0], filter, params });
      return { close: () => params.onclose?.([]) };
    },
  };
  beforeEach(() => {
    asked = [];
    vi.useFakeTimers();
  });
  afterEach(() => vi.useRealTimers());

  it("asks again after a drop, from where that relay was", () => {
    const caughtUp: Record<string, number> = {};
    const got: string[] = [];
    const stop = keepListening(pool, ["a", "b"], {
      filter: (relay) => ({ since: caughtUp[relay] }),
      onEvent: (e) => got.push(e.id),
      onCaughtUp: (relay) => (caughtUp[relay] = 7),
    });
    asked[0].params.oneose?.();
    vi.advanceTimersByTime(1);
    // "b" can't be reached: finished and closed at once, which isn't caught up.
    asked[1].params.oneose?.();
    asked[1].params.onclose?.([]);
    vi.advanceTimersByTime(1);
    expect(caughtUp).toEqual({ a: 7 });

    asked[0].params.onclose?.([]);
    vi.advanceTimersByTime(60_000);
    const again = asked.slice(2).map(({ relay, filter }) => [relay, filter.since]);
    expect(again).toContainEqual(["a", 7]);
    expect(again).toContainEqual(["b", undefined]);
    asked.at(-1)!.params.onevent?.({ id: "x" } as Event);
    expect(got).toEqual(["x"]);

    stop();
    const count = asked.length;
    vi.advanceTimersByTime(300_000);
    expect(asked).toHaveLength(count);
  });

  it("asks at once when the network is back", () => {
    const stop = keepListening(pool, ["a"], { filter: () => ({}), onEvent: () => {} });
    asked[0].params.onclose?.([]);
    window.dispatchEvent(new globalThis.Event("online"));
    expect(asked).toHaveLength(2);
    stop();
  });
});
