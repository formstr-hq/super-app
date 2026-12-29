import { describe, expect, it, vi } from "vitest";

vi.mock("@formstr/core", () => ({
  relayManager: {
    getRelaysForModule: (m: string) => [`wss://${m}.test`],
    getAllRelays: () => ["wss://all.test"],
  },
}));

import { isCoveredBy } from "../localRelay/coverage";

import { scopesFor } from "./scopes";

const PUBKEY = "abc123";
const scopes = () => scopesFor(PUBKEY);
const byModule = (m: string) => scopes().find((s) => s.module === m);

describe("scopesFor", () => {
  it("keeps only the profile and deletion scopes", () => {
    expect(scopes().map((s) => s.module)).toEqual(["profile", "deletions"]);
  });

  it("gives every scope somewhere to read from", () => {
    for (const scope of scopes()) {
      expect(scope.relays.length, scope.module).toBeGreaterThan(0);
    }
  });

  it("pins every filter to the user", () => {
    for (const scope of scopes()) {
      for (const filter of scope.filters) {
        const pinned =
          filter.authors?.includes(PUBKEY) ||
          (filter as Record<string, string[] | undefined>)["#p"]?.includes(PUBKEY);
        expect(pinned, `${scope.module}: ${JSON.stringify(filter)}`).toBe(true);
      }
    }
  });

  it("covers the deletion query every SDK read pairs itself with", () => {
    const declared = scopes().flatMap((s) => s.filters);
    const deletions = { kinds: [5], authors: [PUBKEY] };
    expect(declared.some((d) => isCoveredBy(deletions, d))).toBe(true);
  });

  it("routes profile reads to all relays and does not watch deletions", () => {
    expect(byModule("profile")!.relays).toEqual(["wss://all.test"]);
    expect(byModule("profile")!.watch).toBe(true);
    expect(byModule("deletions")!.watch).toBe(false);
  });
});
