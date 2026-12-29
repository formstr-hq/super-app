import { describe, expect, it, vi } from "vitest";

const refreshProfile = vi.fn(async () => {});

vi.mock("../../stores/authStore", () => ({
  useAuthStore: { getState: () => ({ refreshProfile }) },
}));
vi.mock("@formstr/core", () => ({
  relayManager: {
    getRelaysForModule: (m: string) => [`wss://${m}.test`],
    getAllRelays: () => ["wss://all.test"],
  },
}));

import { refetchFor } from "./bindings";
import { scopesFor } from "./scopes";

describe("refetchFor", () => {
  it("binds every watched scope to a store fetch", () => {
    // A watched scope with no binding would subscribe to a relay and then throw
    // away everything it heard.
    for (const scope of scopesFor("abc").filter((s) => s.watch)) {
      expect(refetchFor(scope.module), scope.module).toBeTypeOf("function");
    }
  });

  it("routes the profile scope to the auth store", async () => {
    await refetchFor("profile")!();
    expect(refreshProfile).toHaveBeenCalledTimes(1);
  });

  it("has no binding for a scope that is not watched", () => {
    expect(refetchFor("deletions")).toBeUndefined();
  });

  it("resolves the store on call, not at import", async () => {
    // Bindings are built at module load, long before a store has any state.
    // Capturing getState() then would freeze the first snapshot forever.
    refreshProfile.mockClear();
    const refetch = refetchFor("profile")!;
    await refetch();
    await refetch();
    expect(refreshProfile).toHaveBeenCalledTimes(2);
  });
});
