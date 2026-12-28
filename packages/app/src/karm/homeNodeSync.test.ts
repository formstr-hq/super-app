import { generateSecretKey, getPublicKey, nip19 } from "nostr-tools";
import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  publishNodeRecord,
  publishDeviceRecord,
  fetchAccountDirectory,
  ensureOwnNodeHasAccount,
  signer,
} = vi.hoisted(() => ({
  publishNodeRecord: vi.fn(async (_link: unknown) => true),
  publishDeviceRecord: vi.fn(async (_device: unknown) => true),
  fetchAccountDirectory: vi.fn(async () => ({ nodes: [], devices: [] })),
  ensureOwnNodeHasAccount: vi.fn(async () => true),
  signer: {
    getPublicKey: async () => "aa".repeat(32),
    nip44Encrypt: async () => "x",
  },
}));
vi.mock("./homeNodeDirectory", async (orig) => ({
  ...(await orig<object>()),
  publishNodeRecord,
  publishDeviceRecord,
  fetchAccountDirectory,
}));
vi.mock("../ai/acp/transportIdentity", () => ({ getTransportNpub: () => "npub1device" }));
vi.mock("./desktopNode", () => ({ ensureOwnNodeHasAccount }));
vi.mock("./agentStore", () => ({
  useAgentStore: { getState: () => ({ status: "ready", connect: vi.fn() }) },
}));
vi.mock("../stores/authStore", () => ({
  useAuthStore: {
    getState: () => ({ pubkey: null, locked: false, isLoggedIn: false }),
    subscribe: () => () => {},
  },
}));
vi.mock("@formstr/core", async (orig) => ({
  ...(await orig<object>()),
  signerManager: { getSignerIfAvailable: () => signer },
}));
vi.mock("./platform", () => ({
  isDesktopApp: () => false,
  deviceName: async () => "Test phone",
  devicePlatform: () => "web",
}));

import { useSettingsStore } from "../stores/settingsStore";

import { forgetHomeNode, listHomeNodes, saveHomeNode } from "./homeNodeLink";
import {
  mergeAccountDevices,
  mergeAccountNodes,
  publishOwnDevice,
  publishOwnNodes,
  publishPairedNode,
} from "./homeNodeSync";

const npub = () => nip19.npubEncode(getPublicKey(generateSecretKey()));

beforeEach(() => {
  localStorage.clear();
  publishNodeRecord.mockClear();
  publishDeviceRecord.mockClear();
  fetchAccountDirectory.mockClear();
  ensureOwnNodeHasAccount.mockClear();
  signer.getPublicKey = async () => "aa".repeat(32);
  useSettingsStore.setState({
    homeNodes: [],
    activeHomeNodeNpub: null,
    homeNodeEnabled: false,
    accountDevices: [],
  });
});

describe("the account's computer directory", () => {
  it("keeps the newest record of a computer, and never brings a forgotten one back", () => {
    const pc = npub();
    mergeAccountNodes([
      { npub: pc, relays: ["wss://old"], name: "Old", cwd: "/old", updatedAt: 100 },
      { npub: pc, relays: ["wss://new"], name: "New", cwd: "/new", updatedAt: 200 },
      { npub: pc, relays: ["wss://stale"], name: "Stale", cwd: "/stale", updatedAt: 50 },
    ]);
    expect(listHomeNodes()[0]).toMatchObject({ name: "New", cwd: "/new" });
    forgetHomeNode(pc);
    expect(listHomeNodes()).toEqual([]);
    mergeAccountNodes([
      { npub: pc, relays: ["wss://new"], name: "New", cwd: "/new", updatedAt: 300 },
    ]);
    expect(listHomeNodes()).toEqual([]);
  });

  it("publishes the same computer separately for each signed-in account", async () => {
    const pc = npub();
    saveHomeNode({ npub: pc, relays: ["wss://x"], name: "PC", cwd: ".", own: true });
    expect(await publishOwnNodes()).toBe(true);
    expect(publishNodeRecord).toHaveBeenCalledTimes(1);
    signer.getPublicKey = async () => "bb".repeat(32);
    expect(await publishOwnNodes()).toBe(true);
    expect(publishNodeRecord).toHaveBeenCalledTimes(2);
    expect(await publishOwnNodes()).toBe(true);
    expect(publishNodeRecord).toHaveBeenCalledTimes(2);
  });

  it("only remembers a computer as published when a relay really took it", async () => {
    const pc = npub();
    saveHomeNode({ npub: pc, relays: ["wss://x"], name: "PC", cwd: ".", own: true });
    publishNodeRecord.mockResolvedValueOnce(false);
    expect(await publishOwnNodes()).toBe(false);
    publishNodeRecord.mockResolvedValueOnce(true);
    expect(await publishOwnNodes()).toBe(true);
    expect(publishNodeRecord).toHaveBeenCalledTimes(2);
  });

  it("QR-pairing a known computer updates its existing directory record", async () => {
    const pc = npub();
    saveHomeNode({
      npub: pc,
      relays: ["wss://x"],
      name: "PC",
      cwd: ".",
      directorySlot: "known-slot",
    });
    await publishPairedNode({
      npub: pc,
      relays: ["wss://x"],
      name: "PC",
      cwd: ".",
      trusted: true,
      updatedAt: 5,
    });
    expect(publishNodeRecord).toHaveBeenCalledTimes(1);
    expect(publishNodeRecord.mock.calls[0][0]).toMatchObject({ directorySlot: "known-slot" });
  });

  it("keeps each home node's device list when syncing it from the account", () => {
    const pc = npub();
    const phone = npub();
    mergeAccountNodes([
      {
        npub: pc,
        relays: ["wss://x"],
        name: "PC",
        cwd: ".",
        devices: [{ npub: phone, name: "Pixel", platform: "android" }],
        updatedAt: 100,
      },
    ]);
    expect(listHomeNodes()[0].devices).toEqual([
      { npub: phone, name: "Pixel", platform: "android" },
    ]);
  });
});

describe("the account's device directory", () => {
  it("merges devices from the account, keeping the newest copy of each", () => {
    const phone = npub();
    const laptop = npub();
    mergeAccountDevices([
      { npub: phone, name: "Old phone", platform: "android", updatedAt: 100 },
      { npub: phone, name: "New phone", platform: "android", updatedAt: 200 },
      { npub: laptop, name: "Laptop", platform: "desktop", updatedAt: 150 },
    ]);
    expect(useSettingsStore.getState().accountDevices).toEqual([
      { npub: phone, name: "New phone", platform: "android", updatedAt: 200 },
      { npub: laptop, name: "Laptop", platform: "desktop", updatedAt: 150 },
    ]);
  });

  it("publishes this device separately for each signed-in account, once per change", async () => {
    expect(await publishOwnDevice()).toBe(true);
    expect(publishDeviceRecord).toHaveBeenCalledTimes(1);
    expect(publishDeviceRecord.mock.calls[0][0]).toMatchObject({
      npub: "npub1device",
      name: "Test phone",
      platform: "web",
    });
    expect(await publishOwnDevice()).toBe(true);
    expect(publishDeviceRecord).toHaveBeenCalledTimes(1);

    signer.getPublicKey = async () => "bb".repeat(32);
    expect(await publishOwnDevice()).toBe(true);
    expect(publishDeviceRecord).toHaveBeenCalledTimes(2);
  });

  it("only remembers a device publish when a relay took it", async () => {
    publishDeviceRecord.mockResolvedValueOnce(false);
    expect(await publishOwnDevice()).toBe(false);
    expect(await publishOwnDevice()).toBe(true);
    expect(publishDeviceRecord).toHaveBeenCalledTimes(2);
  });
});
