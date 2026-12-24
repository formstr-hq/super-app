import type { RelayLinkStatus } from "@formstr/nostr-transport";
import { describe, expect, it } from "vitest";

import { reachability } from "./relayStatus";

const now = 1_800_000_000_000;
const link = (s: Partial<RelayLinkStatus>): RelayLinkStatus => ({
  connected: true,
  listening: false,
  lastHeardAt: null,
  lastError: null,
  limitedUntil: null,
  clockProblem: null,
  ...s,
});

describe("reachability", () => {
  it("names only the relays that brought back our test message", () => {
    const r = reachability(
      {
        "wss://a.example": link({ listening: true, lastHeardAt: now - 130_000 }),
        "wss://b.example": link({
          lastError: "the relay accepts messages but doesn't deliver them",
        }),
        "ws://127.0.0.1:4578": link({ listening: true }),
      },
      now,
    )!;
    expect(r.ok).toBe(true);
    expect(r.text).toBe("Listening on a.example.");
    expect(r.relays).toEqual([
      { host: "a.example", listening: true, note: "Listening, checked 2 min ago" },
      { host: "b.example", listening: false, note: expect.stringContaining("doesn't deliver") },
    ]);
  });

  it("being connected isn't enough, and neither is the relay on this computer", () => {
    const r = reachability(
      { "wss://a.example": link({}), "ws://127.0.0.1:4578": link({ listening: true }) },
      now,
    )!;
    expect(r).toMatchObject({ ok: false, text: "Checking that messages arrive…" });
  });

  it("says why nothing works: a wrong clock, or no internet", () => {
    const clock = "rejected: created_at is more than 900 seconds in the future";
    expect(
      reachability({ "wss://a.example": link({ lastError: clock, clockProblem: clock }) }, now)!
        .text,
    ).toMatch(/clock is wrong/);
    expect(
      reachability({ "wss://a.example": link({ connected: false, lastError: "ENOTFOUND" }) }, now)!
        .text,
    ).toMatch(/Check this computer's internet/);
  });

  it("says nothing for an older home node", () => {
    expect(reachability(undefined, now)).toBeNull();
    expect(
      reachability({ "wss://a.example": true } as unknown as Record<string, RelayLinkStatus>, now),
    ).toBeNull();
  });
});
