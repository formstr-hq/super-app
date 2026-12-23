import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { generateSecretKey, getPublicKey, nip19 } from "nostr-tools";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { DevicesPage } from "./DevicesPage";

const OWNER_HEX = getPublicKey(generateSecretKey());
const OWNER_NPUB = nip19.npubEncode(OWNER_HEX);
const OTHER_HEX = getPublicKey(generateSecretKey());
const OTHER_NPUB = nip19.npubEncode(OTHER_HEX);
const DEVICE_NPUB = nip19.npubEncode(getPublicKey(generateSecretKey()));

const { adminApi, adminApiRaw, connectToOwnNode, signOwnerRequest, openAuthModal, auth } =
  vi.hoisted(() => ({
    adminApi: vi.fn(),
    adminApiRaw: vi.fn(),
    connectToOwnNode: vi.fn(),
    signOwnerRequest: vi.fn(),
    openAuthModal: vi.fn(),
    auth: { pubkey: "", profile: null as { displayName?: string } | null },
  }));

vi.mock("./desktopNode", () => ({ adminApi, adminApiRaw, connectToOwnNode }));
vi.mock("./ownerRequest", () => ({ signOwnerRequest }));
vi.mock("./platform", () => ({ isDesktopApp: () => true, webPairLink: (l: string) => l }));
vi.mock("../ai/acp/transportIdentity", () => ({ getTransportNpub: () => DEVICE_NPUB }));
vi.mock("../lib/profileCache", () => ({
  useProfileName: (pk: string | null) =>
    pk === OWNER_HEX ? "Alice" : pk === OTHER_HEX ? "Bob" : "",
}));
vi.mock("../stores", () => ({
  useAuthStore: (
    selector: (s: {
      pubkey: string;
      profile: { displayName?: string } | null;
      openAuthModal: typeof openAuthModal;
    }) => unknown,
  ) => selector({ pubkey: auth.pubkey, profile: auth.profile, openAuthModal }),
}));

const status = (extra: Record<string, unknown> = {}) => ({
  node: {
    npub: "npub1node",
    name: "My computer",
    cwd: "/work",
    localRelay: "ws://127.0.0.1:4578",
    exposed: [],
  },
  owner: OWNER_NPUB,
  ownerPending: null,
  devices: [{ npub: DEVICE_NPUB, name: "This computer", platform: "desktop" }],
  sessions: [],
  ...extra,
});

beforeEach(() => {
  adminApi.mockReset();
  adminApiRaw.mockReset();
  connectToOwnNode.mockReset();
  signOwnerRequest.mockReset();
  openAuthModal.mockReset();
  auth.pubkey = OWNER_HEX;
  auth.profile = { displayName: "Alice" };
});

describe("DevicesPage owner", () => {
  it("shows the owner account on the computer", async () => {
    connectToOwnNode.mockResolvedValue(status());
    render(<DevicesPage />);
    expect(await screen.findByText("Owner: Alice")).toBeInTheDocument();
    expect(screen.getByText("This account owns this computer.")).toBeInTheDocument();
    expect(adminApiRaw).not.toHaveBeenCalled();
  });

  it("asks to sign in when there is no account, then sets an owner after confirmation", async () => {
    auth.pubkey = "";
    auth.profile = null;
    connectToOwnNode.mockResolvedValue(status({ owner: null }));
    render(<DevicesPage />);
    const signIn = await screen.findByRole("button", { name: "Sign in" });
    fireEvent.click(signIn);
    expect(openAuthModal).toHaveBeenCalledWith("login");
  });

  it("signs a change request and confirms it on the computer", async () => {
    auth.pubkey = OTHER_HEX;
    auth.profile = { displayName: "Bob" };
    connectToOwnNode.mockResolvedValue(status());
    signOwnerRequest.mockResolvedValue({ id: "ev", pubkey: OTHER_HEX, sig: "sig" });
    adminApiRaw.mockImplementation(async (path: string) => {
      if (path === "/api/owner")
        return {
          ok: true,
          owner: OWNER_NPUB,
          pending: { npub: OTHER_NPUB, requestedAt: 1 },
          needsConfirmation: true,
        };
      if (path === "/api/owner/confirm") return { ok: true, owner: OTHER_NPUB, pending: null };
      return { ok: false };
    });
    adminApi.mockResolvedValue(status({ owner: OTHER_NPUB }));

    render(<DevicesPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Change owner" }));
    expect(screen.getByText("Bob")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Change owner" }));

    await waitFor(() => expect(signOwnerRequest).toHaveBeenCalledWith("npub1node"));
    expect(adminApiRaw).toHaveBeenCalledWith("/api/owner", {
      event: { id: "ev", pubkey: OTHER_HEX, sig: "sig" },
    });
    await waitFor(() =>
      expect(adminApiRaw).toHaveBeenCalledWith("/api/owner/confirm", { accept: true }),
    );
  });

  it("shows a pending owner change and can decline it", async () => {
    auth.pubkey = OTHER_HEX;
    auth.profile = { displayName: "Bob" };
    connectToOwnNode.mockResolvedValue(
      status({ ownerPending: { npub: OTHER_NPUB, requestedAt: 1 } }),
    );
    adminApiRaw.mockResolvedValue({ ok: true, owner: OWNER_NPUB, pending: null });
    adminApi.mockResolvedValue(status());

    render(<DevicesPage />);
    expect(await screen.findByText("Confirm new owner")).toBeInTheDocument();
    expect(screen.getByText(OTHER_NPUB)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Keep current owner" }));
    await waitFor(() =>
      expect(adminApiRaw).toHaveBeenCalledWith("/api/owner/confirm", { accept: false }),
    );
  });
});
