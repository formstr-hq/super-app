import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  finalizeEvent,
  generateSecretKey,
  getPublicKey,
  nip19,
  type Event,
  type EventTemplate,
} from "nostr-tools";
import { afterEach, describe, expect, it, vi } from "vitest";

import { startAdminServer, type AdminServer } from "./admin/server.js";
import { resolveConfig, type HomeNodeConfig, type ResolvedConfig } from "./config.js";
import {
  DEVICE_ACCESS_ACTION,
  DEVICE_ACCESS_PATH,
  Owner,
  ownerRequestTemplate,
  verifyDeviceGrant,
  verifyOwnerRequest,
} from "./owner.js";
import { HomeNodeState } from "./state.js";

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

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

function sign(sk: Uint8Array, template: EventTemplate = ownerRequestTemplate("")): Event {
  return finalizeEvent(template, sk) as Event;
}

function makeNode() {
  const dir = mkdtempSync(join(tmpdir(), "karm-owner-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const nodeSk = generateSecretKey();
  const nodePubkey = getPublicKey(nodeSk);
  const deviceSk = generateSecretKey();
  const deviceHex = getPublicKey(deviceSk);
  const deviceNpub = nip19.npubEncode(deviceHex);
  const raw: HomeNodeConfig = {
    nsec: nip19.nsecEncode(nodeSk),
    relays: ["wss://relay.example"],
    whitelist: [deviceNpub],
    owner: [],
    devices: {
      [deviceNpub]: { name: "Phone", platform: "android", addedAt: "2026-12-23T00:00:00.000Z" },
    },
    admin: { port: 0, host: "127.0.0.1", token: "token" },
  };
  const path = join(dir, "home-node.json");
  writeFileSync(path, JSON.stringify(raw, null, 2));
  const cfg: ResolvedConfig = {
    secretKey: nodeSk,
    relays: raw.relays,
    whitelist: new Set([deviceHex]),
    owners: new Set(),
    harness: { command: "true" },
    exposed: [],
    harnessAuto: false,
    model: null,
    privacy: "nip44",
    admin: { port: 0, host: "127.0.0.1", token: "token" },
    relay: null,
    path,
    raw,
  };
  const state = new HomeNodeState();
  const owner = new Owner({ cfg, nodePubkey, state });
  return { dir, path, raw, cfg, state, owner, nodePubkey, deviceHex, deviceNpub };
}

function account() {
  const sk = generateSecretKey();
  const pubkey = getPublicKey(sk);
  return { sk, pubkey, npub: nip19.npubEncode(pubkey) };
}

describe("accounts on this computer", () => {
  it("adds the first account only after a signed request and a yes on the computer", () => {
    const { cfg, owner, nodePubkey, raw, path, deviceNpub } = makeNode();
    const alice = account();

    expect(() => owner.request({})).toThrow(/signed request/i);
    expect(cfg.owners?.size).toBe(0);

    const event = sign(alice.sk, ownerRequestTemplate(nodePubkey));
    const result = owner.request(event);
    expect(result).toMatchObject({
      ok: true,
      owner: [],
      changed: false,
      needsConfirmation: true,
      pending: { npub: alice.npub },
    });
    // Still not added until confirmed on the computer.
    expect(cfg.owners?.size).toBe(0);
    expect(owner.status()).toMatchObject({ owner: [], pending: { npub: alice.npub } });

    owner.confirm(false, alice.npub);
    expect(cfg.owners?.size).toBe(0);
    expect(owner.status().pending).toBeNull();

    owner.request(sign(alice.sk, ownerRequestTemplate(nodePubkey)));
    expect(owner.confirm(true, alice.npub)).toMatchObject({
      owner: [alice.npub],
      pending: null,
    });
    expect(cfg.owners?.has(alice.pubkey)).toBe(true);
    expect(raw.owner).toEqual([alice.npub]);
    expect(typeof raw.owner?.[0]).toBe("string");

    const saved = JSON.parse(readFileSync(path, "utf8")) as HomeNodeConfig;
    expect(saved.owner).toEqual([alice.npub]);
    // Paired devices and their names are untouched.
    expect(saved.whitelist).toEqual([deviceNpub]);
    expect(saved.devices?.[deviceNpub]?.name).toBe("Phone");
    expect(cfg.whitelist.has(nip19.decode(deviceNpub).data as string)).toBe(true);
  });

  it("rejects a tampered signature or a request for another node", () => {
    const { owner, nodePubkey, cfg } = makeNode();
    const alice = account();
    const event = sign(alice.sk, ownerRequestTemplate(nodePubkey));
    const bad = { ...event, sig: (event.sig[0] === "0" ? "1" : "0") + event.sig.slice(1) };
    expect(() => owner.request(bad)).toThrow(/signature/i);
    expect(cfg.owners?.size).toBe(0);

    const wrongNode = sign(account().sk, ownerRequestTemplate(getPublicKey(generateSecretKey())));
    expect(() => owner.request(wrongNode)).toThrow(/different node|signature/i);
    expect(cfg.owners?.size).toBe(0);
  });

  it("rejects stale requests and requests for another action", () => {
    const { owner, nodePubkey, cfg } = makeNode();
    const alice = account();
    const stale = sign(
      alice.sk,
      ownerRequestTemplate(nodePubkey, Math.floor(Date.now() / 1000) - 60 * 60),
    );
    expect(() => owner.request(stale)).toThrow(/expired/i);

    const wrongAction: EventTemplate = {
      ...ownerRequestTemplate(nodePubkey),
      tags: [
        ["u", "/api/owner"],
        ["method", "POST"],
        ["action", "something-else"],
        ["p", nodePubkey],
      ],
    };
    expect(() => owner.request(sign(alice.sk, wrongAction))).toThrow(/different node or action/i);
    expect(cfg.owners?.size).toBe(0);
  });

  it("handles several accounts, ignores duplicates, and removes one on the computer", () => {
    const { cfg, owner, nodePubkey, raw, path, deviceHex, deviceNpub } = makeNode();
    const alice = account();
    const bob = account();

    for (const who of [alice, bob]) {
      owner.request(sign(who.sk, ownerRequestTemplate(nodePubkey)));
      owner.confirm(true, who.npub);
    }
    expect(owner.status()).toMatchObject({ owner: [alice.npub, bob.npub], pending: null });
    expect(raw.owner).toEqual([alice.npub, bob.npub]);

    // Asking again for an account that's already there does nothing.
    expect(owner.request(sign(alice.sk, ownerRequestTemplate(nodePubkey)))).toMatchObject({
      ok: true,
      owner: [alice.npub, bob.npub],
      changed: false,
      needsConfirmation: false,
      pending: null,
    });
    expect(raw.owner).toEqual([alice.npub, bob.npub]);

    // Removing happens on the computer without touching paired devices.
    expect(owner.remove(alice.npub)).toMatchObject({ owner: [bob.npub], pending: null });
    expect(cfg.owners?.has(alice.pubkey)).toBe(false);
    expect(cfg.owners?.has(bob.pubkey)).toBe(true);
    expect(JSON.parse(readFileSync(path, "utf8")).owner).toEqual([bob.npub]);
    expect(raw.whitelist).toEqual([deviceNpub]);
    expect(cfg.whitelist.has(deviceHex)).toBe(true);

    // Removing one that isn't listed is refused.
    expect(() => owner.remove(alice.npub)).toThrow(/isn't on this computer/i);
  });

  it("refuses a yes for an account other than the one waiting", () => {
    const { cfg, owner, nodePubkey } = makeNode();
    const bob = account();
    const carol = account();

    owner.request(sign(bob.sk, ownerRequestTemplate(nodePubkey)));
    // A newer request replaces the waiting one, but the dialog still names Bob.
    owner.request(sign(carol.sk, ownerRequestTemplate(nodePubkey)));

    expect(() => owner.confirm(true, bob.npub)).toThrow(/different account/i);
    expect(cfg.owners?.size).toBe(0);
    expect(owner.status().pending?.npub).toBe(carol.npub);

    expect(owner.confirm(true, carol.npub)).toMatchObject({
      owner: [carol.npub],
      pending: null,
    });
  });

  it("accepts npubs and hex public keys in signed requests", () => {
    const { nodePubkey } = makeNode();
    const alice = account();
    const event = sign(alice.sk, ownerRequestTemplate(nodePubkey));
    expect(verifyOwnerRequest(event, nodePubkey)).toEqual({ pubkey: alice.pubkey });
    expect(() => verifyOwnerRequest(event, getPublicKey(generateSecretKey()))).toThrow(
      /different node|signature/i,
    );
  });

  it("accepts an older string owner and skips bad config entries without stopping", () => {
    const { raw, path } = makeNode();
    const alice = account();
    const bob = account();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const single = resolveConfig({ ...raw, owner: alice.npub }, path);
      expect(single.owners?.has(alice.pubkey)).toBe(true);

      const mixed = resolveConfig(
        { ...raw, owner: [bob.npub, "npub1mistyped", "", 42 as unknown as string] },
        path,
      );
      expect(mixed.owners?.has(bob.pubkey)).toBe(true);
      expect(mixed.owners?.size).toBe(1);
      expect(warn).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });
});

describe("accounts admin API", () => {
  async function setup() {
    const node = makeNode();
    const port = await freePort();
    node.cfg.admin.port = port;
    node.raw.admin = { ...node.raw.admin, port };
    const admin: AdminServer = startAdminServer({
      cfg: node.cfg,
      state: node.state,
      myPubkey: node.nodePubkey,
      relayStatus: () => ({}),
      owner: node.owner,
    });
    cleanups.push(() => admin.close());
    const base = `http://127.0.0.1:${port}`;
    const headers = {
      authorization: "Bearer token",
      "content-type": "application/json",
      connection: "close",
    };
    const post = (path: string, body: unknown, withToken = true) =>
      fetch(base + path, {
        method: "POST",
        headers: withToken ? headers : { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    const status = async () =>
      (await (await fetch(base + "/api/status", { headers })).json()) as {
        owner: string[];
        ownerPending: { npub: string } | null;
        whitelist: string[];
        devices: Array<{ npub: string }>;
      };
    return { ...node, base, headers, post, status };
  }

  it("refuses unsigned/wrongly signed adds, confirms adds on the computer, and removes locally", async () => {
    const { cfg, nodePubkey, deviceNpub, post, status } = await setup();
    const alice = account();
    const bob = account();

    // Unsigned (just a claimed npub) cannot add an account.
    expect((await post("/api/owner", { npub: alice.npub })).status).toBe(400);
    expect(cfg.owners?.size).toBe(0);

    // A tampered event cannot add one either.
    const validA = sign(alice.sk, ownerRequestTemplate(nodePubkey));
    const tampered = { ...validA, sig: (validA.sig[0] === "0" ? "1" : "0") + validA.sig.slice(1) };
    expect((await post("/api/owner", { event: tampered, npub: alice.npub })).status).toBe(400);
    expect(cfg.owners?.size).toBe(0);

    // A valid signature from A only makes a pending request, even for the first account.
    const requested = await post("/api/owner", { event: validA });
    expect(requested.status).toBe(200);
    expect(await requested.json()).toMatchObject({
      ok: true,
      owner: [],
      changed: false,
      needsConfirmation: true,
      pending: { npub: alice.npub },
    });
    expect((await status()).owner).toEqual([]);
    expect((await status()).ownerPending?.npub).toBe(alice.npub);

    // A signed request claiming a different account is rejected.
    expect(
      (
        await post("/api/owner", {
          event: sign(bob.sk, ownerRequestTemplate(nodePubkey)),
          npub: alice.npub,
        })
      ).status,
    ).toBe(400);

    // Confirmation itself is admin-token protected and must name the account.
    expect(
      (await post("/api/owner/confirm", { accept: true, npub: alice.npub }, false)).status,
    ).toBe(401);
    expect((await post("/api/owner/confirm", { accept: true })).status).toBe(400);
    expect((await post("/api/owner/confirm", { accept: true, npub: bob.npub })).status).toBe(400);
    expect((await status()).owner).toEqual([]);
    expect((await status()).ownerPending?.npub).toBe(alice.npub);

    const confirmed = await post("/api/owner/confirm", { accept: true, npub: alice.npub });
    expect(confirmed.status).toBe(200);
    expect(await confirmed.json()).toMatchObject({ ok: true, owner: [alice.npub], pending: null });
    expect((await status()).owner).toEqual([alice.npub]);

    // A newer request replaces the waiting one; a stale yes for Bob must not add Carol.
    const carol = account();
    await post("/api/owner", { event: sign(bob.sk, ownerRequestTemplate(nodePubkey)) });
    await post("/api/owner", { event: sign(carol.sk, ownerRequestTemplate(nodePubkey)) });
    expect((await post("/api/owner/confirm", { accept: true, npub: bob.npub })).status).toBe(400);
    expect((await status()).owner).toEqual([alice.npub]);
    expect((await status()).ownerPending?.npub).toBe(carol.npub);
    await post("/api/owner/confirm", { accept: true, npub: carol.npub });
    expect((await status()).owner).toEqual([alice.npub, carol.npub]);

    // Removing needs the admin token and leaves paired devices alone.
    expect((await post("/api/owner/remove", { npub: alice.npub }, false)).status).toBe(401);
    expect((await post("/api/owner/remove", { npub: bob.npub })).status).toBe(400);
    const removed = await post("/api/owner/remove", { npub: alice.npub });
    expect(removed.status).toBe(200);
    expect(await removed.json()).toMatchObject({ ok: true, owner: [carol.npub], pending: null });
    expect((await status()).owner).toEqual([carol.npub]);
    expect((await status()).devices.map((d) => d.npub)).toEqual([deviceNpub]);
    expect((await status()).whitelist).toEqual([deviceNpub]);
    expect(cfg.whitelist.has(nip19.decode(deviceNpub).data as string)).toBe(true);
  });
});

describe("device access grants", () => {
  const grantTemplate = (
    nodePubkey: string,
    devicePubkey: string,
    createdAt = Math.floor(Date.now() / 1000),
  ): EventTemplate => ({
    kind: 27235,
    created_at: createdAt,
    tags: [
      ["u", DEVICE_ACCESS_PATH],
      ["method", "POST"],
      ["action", DEVICE_ACCESS_ACTION],
      ["p", nodePubkey],
      ["d", devicePubkey],
    ],
    content: "",
  });

  it("accepts a fresh grant bound to this node, device and action", () => {
    const { nodePubkey, deviceHex } = makeNode();
    const alice = account();
    const event = sign(alice.sk, grantTemplate(nodePubkey, deviceHex));
    expect(verifyDeviceGrant(event, nodePubkey, deviceHex)).toEqual({ pubkey: alice.pubkey });
  });

  it("rejects grants for another node, another device, a wrong action, or a bad signature", () => {
    const { nodePubkey, deviceHex } = makeNode();
    const alice = account();
    const otherNode = getPublicKey(generateSecretKey());
    const otherDevice = getPublicKey(generateSecretKey());
    expect(() =>
      verifyDeviceGrant(sign(alice.sk, grantTemplate(otherNode, deviceHex)), nodePubkey, deviceHex),
    ).toThrow(/different node, device or action/i);
    expect(() =>
      verifyDeviceGrant(
        sign(alice.sk, grantTemplate(nodePubkey, otherDevice)),
        nodePubkey,
        deviceHex,
      ),
    ).toThrow(/different node, device or action/i);
    const wrongAction = {
      ...grantTemplate(nodePubkey, deviceHex),
      tags: [
        ["u", DEVICE_ACCESS_PATH],
        ["method", "POST"],
        ["action", "something-else"],
        ["p", nodePubkey],
        ["d", deviceHex],
      ],
    };
    expect(() => verifyDeviceGrant(sign(alice.sk, wrongAction), nodePubkey, deviceHex)).toThrow(
      /different node, device or action/i,
    );
    const valid = sign(alice.sk, grantTemplate(nodePubkey, deviceHex));
    const bad = { ...valid, sig: (valid.sig[0] === "0" ? "1" : "0") + valid.sig.slice(1) };
    expect(() => verifyDeviceGrant(bad, nodePubkey, deviceHex)).toThrow(/signature/i);
  });

  it("rejects expired grants", () => {
    const { nodePubkey, deviceHex } = makeNode();
    const alice = account();
    const old = sign(alice.sk, {
      ...grantTemplate(nodePubkey, deviceHex),
      created_at: Math.floor(Date.now() / 1000) - 60 * 60,
    });
    expect(() => verifyDeviceGrant(old, nodePubkey, deviceHex)).toThrow(/expired/i);
  });
});
