import { generateSecretKey, getPublicKey, nip19 } from "nostr-tools";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { invoke, signer, fetchMock } = vi.hoisted(() => ({
  invoke: vi.fn(async () => ({ adminUrl: "http://x", adminToken: "t", localRelay: "" })),
  signer: {
    getPublicKey: async () => "",
    signEvent: async (e: object) => ({ ...e, id: "i", pubkey: "", sig: "s" }),
  },
  fetchMock: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@formstr/core", () => ({
  signerManager: { getSignerIfAvailable: () => signer, getSigner: async () => signer },
}));
vi.mock("../ai/acp/transportIdentity", () => ({ getTransportNpub: () => "npub1device" }));
vi.mock("./homeNodeLink", () => ({ rememberHomeNode: vi.fn(), savedHomeNode: () => null }));
vi.mock("./ownerRequest", () => ({ signOwnerRequest: async () => ({ kind: 27235, id: "i" }) }));
vi.mock("./platform", () => ({ isDesktopApp: () => true }));

import { ensureOwnNodeHasAccount } from "./desktopNode";
import { clearOwnerRemoved, markOwnerRemoved } from "./ownerRemoval";

const nodeNpub = nip19.npubEncode(getPublicKey(generateSecretKey()));
const accountHex = getPublicKey(generateSecretKey());
const accountNpub = nip19.npubEncode(accountHex);
let owners: string[];

beforeEach(() => {
  localStorage.clear();
  owners = [];
  signer.getPublicKey = async () => accountHex;
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (url: string) => {
    const u = String(url);
    if (u.endsWith("/api/status"))
      return {
        ok: true,
        json: async () => ({
          node: { npub: nodeNpub, name: "PC", cwd: ".", exposed: [], relays: [] },
          owner: owners,
          devices: [],
          sessions: [],
        }),
      };
    if (u.endsWith("/api/owner"))
      return {
        ok: true,
        json: async () => ({
          ok: true,
          owner: owners,
          pending: { npub: accountNpub, requestedAt: 1 },
          changed: false,
          needsConfirmation: true,
        }),
      };
    if (u.endsWith("/api/owner/confirm")) {
      owners = [accountNpub];
      return { ok: true, json: async () => ({ ok: true, owner: owners, pending: null }) };
    }
    throw new Error("unexpected " + u);
  });
  (globalThis as { fetch: unknown }).fetch = fetchMock;
});

describe("adding the signed-in account to this desktop's own computer", () => {
  it("adds it once, but doesn't add it back after it was removed under Devices", async () => {
    expect(await ensureOwnNodeHasAccount(accountHex)).toBe(true);
    expect(owners).toEqual([accountNpub]);
    expect(fetchMock.mock.calls.filter((c) => String(c[0]).endsWith("/api/owner"))).toHaveLength(1);

    owners = [];
    markOwnerRemoved(nodeNpub, accountHex);
    fetchMock.mockClear();
    expect(await ensureOwnNodeHasAccount(accountHex)).toBe(false);
    expect(fetchMock.mock.calls.map((c) => String(c[0]))).toEqual(["http://x/api/status"]);

    clearOwnerRemoved(nodeNpub, accountHex);
    expect(await ensureOwnNodeHasAccount(accountHex)).toBe(true);
    expect(owners).toEqual([accountNpub]);
  });
});
