import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { generateSecretKey, getPublicKey, nip19 } from "nostr-tools";
import { beforeEach, describe, expect, it, vi } from "vitest";

const OWNER_HEX = getPublicKey(generateSecretKey());
const OWNER_NPUB = nip19.npubEncode(OWNER_HEX);
const OTHER_HEX = getPublicKey(generateSecretKey());
const OTHER_NPUB = nip19.npubEncode(OTHER_HEX);
const DEVICE_NPUB = nip19.npubEncode(getPublicKey(generateSecretKey()));

const { adminApi, adminApiRaw, connectToOwnNode, signOwnerRequest, openAuthModal, auth, native } =
  vi.hoisted(() => ({
    adminApi: vi.fn(),
    adminApiRaw: vi.fn(),
    connectToOwnNode: vi.fn(),
    signOwnerRequest: vi.fn(),
    openAuthModal: vi.fn(),
    auth: { pubkey: "", profile: null as { displayName?: string } | null },
    native: { desktop: true },
  }));

vi.mock("./desktopNode", () => ({ adminApi, adminApiRaw, connectToOwnNode }));
vi.mock("./ownerRequest", () => ({ signOwnerRequest }));
vi.mock("./RunAccess", () => ({ RunAccess: () => null }));
vi.mock("./KarmAccount", () => ({ KarmAccount: () => null }));
vi.mock("./platform", () => ({
  isDesktopApp: () => native.desktop,
  webPairLink: (l: string) => l,
}));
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

import { useSettingsStore } from "../stores/settingsStore";

import { DevicesPage } from "./DevicesPage";

const link = { lastError: null, limitedUntil: null, clockProblem: null };
const relayStatus = (busy = false) => ({
  node: {
    npub: "npub1node",
    name: "My computer",
    cwd: "/work",
    localRelay: "ws://127.0.0.1:4578",
    exposed: [],
  },
  owner: [] as string[],
  ownerPending: null as { npub: string; requestedAt: number } | null,
  busy,
  devices: [{ npub: DEVICE_NPUB, name: "This computer", platform: "desktop" }],
  sessions: [],
  relayStatus: {
    "wss://a.example": { ...link, connected: true, listening: true, lastHeardAt: Date.now() },
    "wss://b.example": { ...link, connected: true, listening: false, lastHeardAt: null },
  },
});

const status = (extra: Record<string, unknown> = {}) => ({
  ...relayStatus(),
  owner: [OWNER_NPUB],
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
  native.desktop = true;
  useSettingsStore.setState({
    homeNodes: [],
    activeHomeNodeNpub: null,
    homeNodeEnabled: false,
    accountDevices: [],
  });
});

describe("DevicesPage", () => {
  it("says listening only for relays that delivered the computer's test message", async () => {
    connectToOwnNode.mockResolvedValue(relayStatus());
    adminApi.mockResolvedValue(relayStatus());
    render(<DevicesPage />);
    expect(await screen.findByText("Reachable away from home")).toBeTruthy();
    expect(screen.getByText("Listening on a.example.")).toBeTruthy();
    fireEvent.click(screen.getByText("Details"));
    expect(screen.getByText("Listening, checked just now")).toBeTruthy();
    expect(screen.getByText("Connected, checking that messages arrive…")).toBeTruthy();
  });

  it("shows the accounts on this computer", async () => {
    connectToOwnNode.mockResolvedValue(status({ owner: [OWNER_NPUB, OTHER_NPUB] }));
    adminApi.mockResolvedValue(status({ owner: [OWNER_NPUB, OTHER_NPUB] }));
    render(<DevicesPage />);
    expect(await screen.findByText("Alice (this account)")).toBeInTheDocument();
    expect(screen.getByText("Accounts on this computer")).toBeInTheDocument();
    expect(screen.getByText("Bob")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Remove" })).toHaveLength(2);
  });

  it("says accounts on the list can connect their devices without a QR code", async () => {
    auth.pubkey = OTHER_HEX;
    auth.profile = { displayName: "Bob" };
    connectToOwnNode.mockResolvedValue(status({ owner: [OWNER_NPUB] }));
    adminApi.mockResolvedValue(status({ owner: [OWNER_NPUB] }));
    render(<DevicesPage />);
    expect(
      await screen.findByText(/connect their own devices without a QR code/i),
    ).toBeInTheDocument();
    expect(screen.queryByText(/gives no device access/i)).toBeNull();
  });

  it("asks to sign in when there is no account", async () => {
    auth.pubkey = "";
    auth.profile = null;
    connectToOwnNode.mockResolvedValue(status({ owner: [] }));
    adminApi.mockResolvedValue(status({ owner: [] }));
    render(<DevicesPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Add account" }));
    expect(openAuthModal).toHaveBeenCalledWith("login");
  });

  it("signs an add request and confirms it on the computer", async () => {
    auth.pubkey = OTHER_HEX;
    auth.profile = { displayName: "Bob" };
    connectToOwnNode.mockResolvedValue(status());
    signOwnerRequest.mockResolvedValue({ id: "ev", pubkey: OTHER_HEX, sig: "sig" });
    adminApiRaw.mockImplementation(async (path: string) => {
      if (path === "/api/owner")
        return {
          ok: true,
          owner: [OWNER_NPUB],
          pending: { npub: OTHER_NPUB, requestedAt: 1 },
          needsConfirmation: true,
        };
      if (path === "/api/owner/confirm")
        return { ok: true, owner: [OWNER_NPUB, OTHER_NPUB], pending: null };
      return { ok: false };
    });
    adminApi.mockResolvedValue(status({ owner: [OWNER_NPUB, OTHER_NPUB] }));

    render(<DevicesPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Add account" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Bob")).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Add account" }));

    await waitFor(() => expect(signOwnerRequest).toHaveBeenCalledWith("npub1node"));
    expect(adminApiRaw).toHaveBeenCalledWith("/api/owner", {
      event: { id: "ev", pubkey: OTHER_HEX, sig: "sig" },
    });
    await waitFor(() =>
      expect(adminApiRaw).toHaveBeenCalledWith("/api/owner/confirm", {
        accept: true,
        npub: OTHER_NPUB,
      }),
    );
  });

  it("explains why Add account is unavailable when this account is already listed", async () => {
    connectToOwnNode.mockResolvedValue(status({ owner: [OWNER_NPUB] }));
    adminApi.mockResolvedValue(status({ owner: [OWNER_NPUB] }));
    render(<DevicesPage />);
    expect(
      await screen.findByText(
        "This account is already on the list. Switch to the account you want to add.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add account" })).toBeDisabled();
  });

  it("shows a pending account request and can decline it", async () => {
    connectToOwnNode.mockResolvedValue(
      status({ owner: [OWNER_NPUB], ownerPending: { npub: OTHER_NPUB, requestedAt: 1 } }),
    );
    adminApi.mockResolvedValue(status());
    adminApiRaw.mockResolvedValue({ ok: true, owner: [OWNER_NPUB], pending: null });

    render(<DevicesPage />);
    expect(await screen.findByText("Confirm account")).toBeInTheDocument();
    expect(screen.getByText(OTHER_NPUB)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Don't add" }));
    await waitFor(() =>
      expect(adminApiRaw).toHaveBeenCalledWith("/api/owner/confirm", {
        accept: false,
        npub: OTHER_NPUB,
      }),
    );
  });

  it("removes an account after confirming on the computer", async () => {
    connectToOwnNode.mockResolvedValue(status({ owner: [OWNER_NPUB, OTHER_NPUB] }));
    adminApi.mockResolvedValue(status({ owner: [OWNER_NPUB] }));
    adminApiRaw.mockResolvedValue({ ok: true, owner: [OWNER_NPUB], pending: null });

    render(<DevicesPage />);
    const removes = await screen.findAllByRole("button", { name: "Remove" });
    fireEvent.click(removes[1]);
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Remove account")).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
    await waitFor(() =>
      expect(adminApiRaw).toHaveBeenCalledWith("/api/owner/remove", { npub: OTHER_NPUB }),
    );
  });
});

describe("all devices and home nodes under the account", () => {
  const nodeNpub = nip19.npubEncode(getPublicKey(generateSecretKey()));
  const otherNodeNpub = nip19.npubEncode(getPublicKey(generateSecretKey()));
  const phoneNpub = nip19.npubEncode(getPublicKey(generateSecretKey()));
  const laptopNpub = nip19.npubEncode(getPublicKey(generateSecretKey()));

  it("shows every home node and every device, not only this computer's node", async () => {
    const local = status({
      devices: [{ npub: DEVICE_NPUB, name: "This computer", platform: "desktop" }],
    });
    local.node.npub = nodeNpub;
    local.node.name = "drogon";
    connectToOwnNode.mockResolvedValue(local);
    adminApi.mockResolvedValue(local);
    useSettingsStore.setState({
      homeNodes: [
        {
          npub: nodeNpub,
          relays: ["ws://127.0.0.1:4578"],
          name: "drogon",
          cwd: "/work",
          own: true,
          devices: [
            { npub: DEVICE_NPUB, name: "This computer", platform: "desktop" },
            { npub: phoneNpub, name: "Pixel 9", platform: "android" },
          ],
        },
        {
          npub: otherNodeNpub,
          relays: ["wss://relay.example"],
          name: "steam-deck",
          cwd: "/home/deck",
          agents: [{ id: "opencode", name: "opencode" }],
          devices: [{ npub: laptopNpub, name: "Work laptop", platform: "desktop" }],
        },
      ],
      activeHomeNodeNpub: nodeNpub,
      homeNodeEnabled: true,
      accountDevices: [
        { npub: phoneNpub, name: "Pixel 9", platform: "android", updatedAt: 10 },
        { npub: laptopNpub, name: "Work laptop", platform: "desktop", updatedAt: 20 },
      ],
    });

    render(<DevicesPage />);
    expect(await screen.findByText("Home nodes")).toBeInTheDocument();
    expect(screen.getAllByText(/drogon/).length).toBeGreaterThan(0);
    expect(screen.getByText(/^steam-deck$/)).toBeInTheDocument();
    expect(screen.getByText("Devices on this account")).toBeInTheDocument();
    expect(screen.getByText("Pixel 9")).toBeInTheDocument();
    expect(screen.getByText("Work laptop")).toBeInTheDocument();
    expect(screen.getAllByText("This computer").length).toBeGreaterThan(0);
    expect(screen.getByText(/3 devices/)).toBeInTheDocument();
  });

  it("can be opened on a phone or the web, not only on the computer", async () => {
    native.desktop = false;
    useSettingsStore.setState({
      homeNodes: [
        {
          npub: otherNodeNpub,
          relays: ["wss://relay.example"],
          name: "studio-pc",
          cwd: "/work",
          devices: [{ npub: laptopNpub, name: "Work laptop", platform: "desktop" }],
        },
      ],
      activeHomeNodeNpub: otherNodeNpub,
      homeNodeEnabled: true,
      accountDevices: [{ npub: phoneNpub, name: "Pixel 9", platform: "android", updatedAt: 10 }],
    });

    render(<DevicesPage />);
    expect(screen.getByText("Devices & home nodes")).toBeInTheDocument();
    expect(screen.queryByText("Devices are managed from your computer")).not.toBeInTheDocument();
    expect(screen.getAllByText(/studio-pc/).length).toBeGreaterThan(0);
    expect(screen.getByText("Pixel 9")).toBeInTheDocument();
    expect(screen.getByText("Work laptop")).toBeInTheDocument();
    expect(screen.getByText("Connect to a home node")).toBeInTheDocument();
  });
});
