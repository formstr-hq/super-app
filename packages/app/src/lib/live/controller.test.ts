import type { Event, Filter } from "nostr-tools";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const subscribe = vi.fn();
const refreshProfile = vi.fn(async () => {});

vi.mock("@formstr/core", () => ({
  nostrRuntime: {
    subscribe: (relays: string[], filters: Filter[], options?: unknown) =>
      subscribe(relays, filters, options),
  },
  relayManager: {
    getRelaysForModule: (m: string) => [`wss://${m}.test`],
    getAllRelays: () => ["wss://all.test"],
  },
}));

vi.mock("./bindings", () => ({
  refetchFor: (module: string) => (module === "profile" ? refreshProfile : undefined),
}));

import { retargetLiveSync } from "./controller";

interface Handlers {
  onEvent?: (event: Event) => void;
  onEose?: () => void;
}

const unsubs: ReturnType<typeof vi.fn>[] = [];

/** Drive the subscription opened for the profile scope. */
function driveScope() {
  const call = subscribe.mock.calls.find((c) => (c[0] as string[])[0] === "wss://all.test");
  const handlers = call?.[2] as Handlers;
  handlers.onEose?.();
  handlers.onEvent?.({ id: "live" } as Event);
}

beforeEach(() => {
  vi.clearAllMocks();
  unsubs.length = 0;
  vi.useFakeTimers();
  subscribe.mockImplementation(() => {
    const unsub = vi.fn();
    unsubs.push(unsub);
    return { unsub };
  });
});

afterEach(() => {
  retargetLiveSync(null);
  vi.useRealTimers();
});

describe("retargetLiveSync", () => {
  it("watches only the scopes that have a binding", () => {
    retargetLiveSync("abc");
    // Profile is watched and bound; deletions is warm-only.
    expect(subscribe).toHaveBeenCalledTimes(1);
    expect(subscribe.mock.calls[0][0]).toEqual(["wss://all.test"]);
  });

  it("refetches the bound store when a watched scope changes", () => {
    retargetLiveSync("abc");
    driveScope();
    vi.advanceTimersByTime(250);
    expect(refreshProfile).toHaveBeenCalledTimes(1);
  });

  it("collapses a burst into one refetch", () => {
    retargetLiveSync("abc");
    for (let i = 0; i < 5; i++) {
      driveScope();
      vi.advanceTimersByTime(50);
    }
    vi.advanceTimersByTime(250);
    expect(refreshProfile).toHaveBeenCalledTimes(1);
  });

  it("drops the previous account's scopes on a switch", () => {
    retargetLiveSync("abc");
    retargetLiveSync("def");
    expect(unsubs[0]).toHaveBeenCalledTimes(1);
    expect(subscribe).toHaveBeenCalledTimes(2);
  });

  it("stops watching on sign-out", () => {
    retargetLiveSync("abc");
    retargetLiveSync(null);
    expect(unsubs[0]).toHaveBeenCalledTimes(1);
  });

  it("does not resubscribe when retargeted to the same account", () => {
    retargetLiveSync("abc");
    retargetLiveSync("abc");
    expect(subscribe).toHaveBeenCalledTimes(1);
  });
});
