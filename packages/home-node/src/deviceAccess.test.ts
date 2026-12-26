import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { LocalSigner } from "@formstr/core";
import { PAIR_KIND, requestDeviceAccess, type TransportRuntime } from "@formstr/nostr-transport";
import { generateSecretKey, getPublicKey, nip19, type Event, type Filter } from "nostr-tools";
import { matchFilter } from "nostr-tools";
import { afterEach, describe, expect, it } from "vitest";

import { resolveConfig, type HomeNodeConfig, type ResolvedConfig } from "./config.js";
import { DEVICE_ACCESS_ACTION, DEVICE_ACCESS_PATH } from "./owner.js";
import { Pairing } from "./pairing.js";
import { HomeNodeState } from "./state.js";

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

/** An in-memory relay: delivers published events to matching subscribers. */
function memoryRuntime(): TransportRuntime & { published: Event[] } {
  const subs = new Set<{ filters: Filter[]; onEvent?: (event: Event) => void }>();
  const published: Event[] = [];
  return {
    published,
    subscribe(_relays: string[], filters: Filter[], opts?: { onEvent?: (event: Event) => void }) {
      const sub = { filters, onEvent: opts?.onEvent };
      subs.add(sub);
      return { unsub: () => void subs.delete(sub) };
    },
    async publish(_relays: string[], event: Event) {
      published.push(event);
      for (const sub of subs)
        if (sub.filters.some((f) => matchFilter(f, event))) sub.onEvent?.(event);
    },
  };
}

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "karm-access-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const nodeSk = generateSecretKey();
  const nodePub = getPublicKey(nodeSk);
  const ownerSk = generateSecretKey();
  const ownerPub = getPublicKey(ownerSk);
  const otherSk = generateSecretKey();
  const raw: HomeNodeConfig = {
    nsec: nip19.nsecEncode(nodeSk),
    relays: ["wss://relay.example"],
    whitelist: [],
    owner: [nip19.npubEncode(ownerPub)],
    admin: { port: 0, host: "127.0.0.1", token: "token" },
  };
  const cfg: ResolvedConfig = resolveConfig(raw, join(dir, "home-node.json"));
  const runtime = memoryRuntime();
  const state = new HomeNodeState();
  const nodeSigner = new LocalSigner(nodeSk);
  const pairing = new Pairing({
    cfg,
    runtime,
    signer: nodeSigner,
    myPubkey: nodePub,
    relays: ["wss://relay.example"],
    state,
  });
  pairing.start();
  return { cfg, runtime, nodePub, ownerSk, otherSk, nodeSigner };
}

function grant(accountSk: Uint8Array, nodePub: string, devicePub: string): Promise<Event> {
  const signer = new LocalSigner(accountSk);
  return signer.signEvent({
    kind: 27235,
    created_at: Math.floor(Date.now() / 1000),
    tags: [
      ["u", DEVICE_ACCESS_PATH],
      ["method", "POST"],
      ["action", DEVICE_ACCESS_ACTION],
      ["p", nodePub],
      ["d", devicePub],
    ],
    content: "",
  });
}

describe("connecting a signed-in device without a QR code", () => {
  it("allows the owner's device and refuses a stranger's", async () => {
    const { cfg, runtime, nodePub, ownerSk, otherSk } = setup();

    const strangerSk = generateSecretKey();
    const strangerPub = getPublicKey(strangerSk);
    const refused = await requestDeviceAccess({
      runtime,
      signer: new LocalSigner(strangerSk),
      link: { pubkey: nodePub, relays: ["wss://relay.example"] },
      grant: await grant(otherSk, nodePub, strangerPub),
      name: "Stranger",
      timeoutMs: 1000,
    });
    expect(refused).toMatchObject({ ok: false, reason: "not-owner" });
    expect(cfg.whitelist.has(strangerPub)).toBe(false);

    const deviceSk = generateSecretKey();
    const devicePub = getPublicKey(deviceSk);
    const allowed = await requestDeviceAccess({
      runtime,
      signer: new LocalSigner(deviceSk),
      link: { pubkey: nodePub, relays: ["wss://relay.example"] },
      grant: await grant(ownerSk, nodePub, devicePub),
      name: "Laptop",
      platform: "linux",
      timeoutMs: 1000,
    });
    expect(allowed).toMatchObject({ ok: true, nodeName: expect.any(String) });
    expect(cfg.whitelist.has(devicePub)).toBe(true);
    const deviceNpub = nip19.npubEncode(devicePub);
    expect(cfg.raw.whitelist).toContain(deviceNpub);
    expect(cfg.raw.devices?.[deviceNpub]).toMatchObject({ name: "Laptop", platform: "linux" });
    // Only the pair/access kind was used on the wire.
    expect(runtime.published.every((e: Event) => e.kind === PAIR_KIND)).toBe(true);
  });

  it("does not allow a device when the computer has no accounts yet", async () => {
    const { cfg, runtime, nodePub, ownerSk } = setup();
    cfg.owners = new Set();
    const deviceSk = generateSecretKey();
    const devicePub = getPublicKey(deviceSk);
    const result = await requestDeviceAccess({
      runtime,
      signer: new LocalSigner(deviceSk),
      link: { pubkey: nodePub, relays: ["wss://relay.example"] },
      grant: await grant(ownerSk, nodePub, devicePub),
      name: "Laptop",
      timeoutMs: 1000,
    });
    expect(result).toMatchObject({ ok: false, reason: "not-owner" });
    expect(cfg.whitelist.size).toBe(0);
  });
});
