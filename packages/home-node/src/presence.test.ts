import type { NostrSigner } from "@formstr/core";
import {
  NODE_PRESENCE_DTAG,
  NODE_PRESENCE_KIND,
  type TransportRuntime,
} from "@formstr/nostr-transport";
import { afterEach, describe, expect, it, vi } from "vitest";

import { startNodePresence } from "./presence.js";

afterEach(() => vi.useRealTimers());

describe("home-node presence", () => {
  it("publishes a signed heartbeat on start and on an interval, and stops when told", async () => {
    vi.useFakeTimers();
    const publish = vi.fn(async (_relays: string[], _event: unknown, _timeout?: number) => {});
    const signEvent = vi.fn(async (template: Record<string, unknown>) => ({
      ...template,
      id: "i",
      pubkey: "aa",
      sig: "s",
    }));
    const presence = startNodePresence({
      runtime: { subscribe: vi.fn(), publish } as unknown as TransportRuntime,
      signer: { signEvent } as unknown as NostrSigner,
      relays: ["wss://relay.example", "wss://relay.example", "not-a-relay"],
      intervalMs: 1_000,
      now: () => 12_345_000,
    });

    await vi.advanceTimersByTimeAsync(0);
    expect(publish).toHaveBeenCalledTimes(1);
    expect(publish.mock.calls[0][0]).toEqual(["wss://relay.example"]);
    expect(signEvent.mock.calls[0][0]).toMatchObject({
      kind: NODE_PRESENCE_KIND,
      created_at: 12_345,
      tags: [["d", NODE_PRESENCE_DTAG]],
    });

    await vi.advanceTimersByTimeAsync(3_000);
    expect(publish).toHaveBeenCalledTimes(4);

    presence.stop();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(publish).toHaveBeenCalledTimes(4);
  });

  it("keeps trying after a heartbeat fails", async () => {
    vi.useFakeTimers();
    const publish = vi
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue(undefined);
    const signEvent = vi.fn(async (template: Record<string, unknown>) => ({
      ...template,
      id: "i",
      pubkey: "aa",
      sig: "s",
    }));
    const presence = startNodePresence({
      runtime: { subscribe: vi.fn(), publish } as unknown as TransportRuntime,
      signer: { signEvent } as unknown as NostrSigner,
      relays: ["wss://relay.example"],
      intervalMs: 1_000,
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(publish).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(publish).toHaveBeenCalledTimes(2);
    presence.stop();
  });
});
