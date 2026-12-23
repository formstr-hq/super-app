import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { NostrDuplex } from "@formstr/nostr-transport";
import { generateSecretKey, getPublicKey, nip19 } from "nostr-tools";
import { afterEach, describe, expect, it } from "vitest";

import type { HomeNodeConfig, ResolvedConfig } from "../config";
import type { AgentHub, HubDevice } from "../hub";
import { connectDevice } from "../hubBridge";
import { HomeNodeState } from "../state";

import { startAdminServer, type AdminServer } from "./server";

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") return reject(new Error("no port"));
      const port = address.port;
      server.close(() => resolve(port));
    });
  });
}

function fakeDuplex(peer: string) {
  let readable!: ReadableStreamDefaultController<Uint8Array>;
  let markClosed!: () => void;
  const closed = new Promise<void>((resolve) => (markClosed = resolve));
  const written: Uint8Array[] = [];
  let closeCalls = 0;
  const duplex: NostrDuplex = {
    peer,
    readable: new ReadableStream<Uint8Array>({
      start(controller) {
        readable = controller;
      },
    }),
    writable: new WritableStream<Uint8Array>({
      write(chunk) {
        written.push(chunk);
      },
    }),
    closed,
    async close() {
      closeCalls++;
      try {
        readable.close();
      } catch {
        /* already closed */
      }
      markClosed();
    },
  };
  return {
    duplex,
    written,
    get closeCalls() {
      return closeCalls;
    },
  };
}

function fakeHub() {
  const devices = new Map<string, HubDevice>();
  const detached = new Set<string>();
  const hub = {
    attach(device: HubDevice) {
      devices.set(device.name, device);
      return {
        receive() {},
        detach() {
          detached.add(device.name);
        },
      };
    },
  } as unknown as AgentHub;
  return { hub, devices, detached };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const cleanups: Array<() => void> = [];

afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

describe("POST /api/whitelist remove", () => {
  it("closes the removed device's open connection and sends it nothing more", async () => {
    const secretKey = generateSecretKey();
    const peerHex = getPublicKey(secretKey);
    const npub = nip19.npubEncode(peerHex);
    const otherHex = getPublicKey(generateSecretKey());
    const otherNpub = nip19.npubEncode(otherHex);
    const dir = mkdtempSync(join(tmpdir(), "karm-admin-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));

    const port = await freePort();
    const token = "test-admin-token";
    const raw: HomeNodeConfig = {
      nsec: nip19.nsecEncode(secretKey),
      relays: ["wss://relay.example"],
      whitelist: [npub, otherNpub],
      admin: { port, host: "127.0.0.1", token },
    };
    const cfg: ResolvedConfig = {
      secretKey,
      relays: raw.relays,
      whitelist: new Set([peerHex, otherHex]),
      harness: { command: "true" },
      exposed: [],
      harnessAuto: false,
      model: null,
      privacy: "nip44",
      admin: { port, host: "127.0.0.1", token },
      relay: null,
      path: join(dir, "home-node.json"),
      raw,
    };
    const state = new HomeNodeState();
    const { hub, devices, detached } = fakeHub();

    const removed = fakeDuplex(peerHex);
    const kept = fakeDuplex(otherHex);
    connectDevice(removed.duplex, hub, state, "Phone");
    connectDevice(kept.duplex, hub, state, "Laptop");
    const [removedInfo, keptInfo] = state.snapshot().sessions;

    devices.get("Phone")!.send({ jsonrpc: "2.0", id: 1, result: {} });
    await tick();
    expect(removed.written).toHaveLength(1);

    const admin: AdminServer = startAdminServer({
      cfg,
      state,
      myPubkey: getPublicKey(secretKey),
      relayStatus: () => ({}),
    });
    cleanups.push(() => admin.close());

    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/whitelist`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          connection: "close",
        },
        body: JSON.stringify({ npub, action: "remove" }),
      });
      expect(res.status).toBe(200);
    } finally {
      await tick();
    }

    expect(cfg.whitelist.has(peerHex)).toBe(false);
    expect(cfg.whitelist.has(otherHex)).toBe(true);
    expect(removed.closeCalls).toBeGreaterThan(0);
    expect(kept.closeCalls).toBe(0);
    expect(detached.has("Phone")).toBe(true);
    expect(detached.has("Laptop")).toBe(false);

    const snapshot = state.snapshot().sessions;
    expect(snapshot.find((s) => s.id === removedInfo.id)?.status).toBe("closed");
    expect(snapshot.find((s) => s.id === keptInfo.id)?.status).toBe("active");

    // Nothing more reaches the removed device after it was cut off.
    const before = removed.written.length;
    devices.get("Phone")!.send({ jsonrpc: "2.0", id: 2, result: {} });
    await tick();
    expect(removed.written).toHaveLength(before);
  });
});
