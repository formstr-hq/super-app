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
import { afterEach, describe, expect, it } from "vitest";

import { startAdminServer, type AdminServer } from "./admin/server.js";
import type { HomeNodeConfig, ResolvedConfig } from "./config.js";
import { Owner, ownerRequestTemplate, verifyOwnerRequest } from "./owner.js";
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
    owner: null,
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

describe("home node owner", () => {
  it("sets the first owner from a request signed by the account, public key only", () => {
    const { cfg, owner, nodePubkey, raw, path, deviceHex, deviceNpub } = makeNode();
    const accountSk = generateSecretKey();
    const accountPubkey = getPublicKey(accountSk);
    const accountNpub = nip19.npubEncode(accountPubkey);

    expect(() => owner.request({})).toThrow(/signed request/i);
    expect(cfg.owner).toBeNull();

    const event = sign(accountSk, ownerRequestTemplate(nodePubkey));
    const result = owner.request(event);
    expect(result).toMatchObject({ ok: true, owner: accountNpub, changed: true });
    expect(cfg.owner).toBe(accountPubkey);
    expect(raw.owner).toBe(accountNpub);
    expect(typeof raw.owner).toBe("string");

    const saved = JSON.parse(readFileSync(path, "utf8")) as HomeNodeConfig;
    expect(saved.owner).toBe(accountNpub);
    // Paired devices and their names are untouched.
    expect(saved.whitelist).toEqual([deviceNpub]);
    expect(saved.devices?.[deviceNpub]?.name).toBe("Phone");
    expect(cfg.whitelist.has(deviceHex)).toBe(true);
  });

  it("rejects a tampered signature or a request for another node", () => {
    const { owner, nodePubkey, cfg } = makeNode();
    const accountSk = generateSecretKey();
    const event = sign(accountSk, ownerRequestTemplate(nodePubkey));
    const bad = { ...event, sig: (event.sig[0] === "0" ? "1" : "0") + event.sig.slice(1) };
    expect(() => owner.request(bad)).toThrow(/signature/i);
    expect(cfg.owner).toBeNull();

    const wrongNode = sign(
      generateSecretKey(),
      ownerRequestTemplate(getPublicKey(generateSecretKey())),
    );
    expect(() => owner.request(wrongNode)).toThrow(/different node|signature/i);
    expect(cfg.owner).toBeNull();
  });

  it("rejects stale requests and requests for another action", () => {
    const { owner, nodePubkey, cfg } = makeNode();
    const accountSk = generateSecretKey();
    const stale = sign(
      accountSk,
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
    expect(() => owner.request(sign(accountSk, wrongAction))).toThrow(/different node or action/i);
    expect(cfg.owner).toBeNull();
  });

  it("keeps one owner: a change waits for confirmation on the computer", () => {
    const { cfg, owner, nodePubkey, raw, path, deviceHex, deviceNpub } = makeNode();
    const aSk = generateSecretKey();
    const aNpub = nip19.npubEncode(getPublicKey(aSk));
    const bSk = generateSecretKey();
    const bPubkey = getPublicKey(bSk);
    const bNpub = nip19.npubEncode(bPubkey);

    owner.request(sign(aSk, ownerRequestTemplate(nodePubkey)));
    expect(cfg.owner).toBe(nip19.decode(aNpub).data);

    const requested = owner.request(sign(bSk, ownerRequestTemplate(nodePubkey)));
    expect(requested).toMatchObject({
      ok: true,
      owner: aNpub,
      changed: false,
      needsConfirmation: true,
    });
    expect(requested.pending?.npub).toBe(bNpub);
    expect(cfg.owner).toBe(nip19.decode(aNpub).data);
    expect(owner.status()).toMatchObject({ owner: aNpub, pending: { npub: bNpub } });

    expect(owner.confirm(false)).toMatchObject({ owner: aNpub, pending: null });
    expect(owner.status().pending).toBeNull();
    expect(cfg.owner).toBe(nip19.decode(aNpub).data);

    owner.request(sign(bSk, ownerRequestTemplate(nodePubkey)));
    expect(owner.confirm(true)).toMatchObject({ owner: bNpub, pending: null });
    expect(cfg.owner).toBe(bPubkey);
    expect(JSON.parse(readFileSync(path, "utf8")).owner).toBe(bNpub);
    expect(raw.whitelist).toEqual([deviceNpub]);
    expect(cfg.whitelist.has(deviceHex)).toBe(true);
  });

  it("accepts a manually configured npub or hex public key", () => {
    const { nodePubkey } = makeNode();
    const accountSk = generateSecretKey();
    const accountPubkey = getPublicKey(accountSk);
    const event = sign(accountSk, ownerRequestTemplate(nodePubkey));
    expect(verifyOwnerRequest(event, nodePubkey)).toEqual({ pubkey: accountPubkey });
    expect(() => verifyOwnerRequest(event, getPublicKey(generateSecretKey()))).toThrow(
      /different node|signature/i,
    );
  });
});

describe("owner admin API", () => {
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
        owner: string | null;
        ownerPending: { npub: string } | null;
        whitelist: string[];
        devices: Array<{ npub: string }>;
      };
    return { ...node, base, headers, post, status };
  }

  it("refuses unsigned and wrongly signed requests, then sets and changes with a signature", async () => {
    const { cfg, nodePubkey, deviceNpub, post, status } = await setup();
    const aSk = generateSecretKey();
    const aNpub = nip19.npubEncode(getPublicKey(aSk));
    const bSk = generateSecretKey();
    const bNpub = nip19.npubEncode(getPublicKey(bSk));

    // Unsigned (just a claimed npub) cannot set it.
    expect((await post("/api/owner", { npub: aNpub })).status).toBe(400);
    expect(cfg.owner).toBeNull();

    // A tampered event cannot set it either.
    const validA = sign(aSk, ownerRequestTemplate(nodePubkey));
    const tampered = { ...validA, sig: (validA.sig[0] === "0" ? "1" : "0") + validA.sig.slice(1) };
    expect((await post("/api/owner", { event: tampered, npub: aNpub })).status).toBe(400);
    expect(cfg.owner).toBeNull();

    // A valid signature from A sets the first owner.
    const set = await post("/api/owner", { event: validA });
    expect(set.status).toBe(200);
    expect(await set.json()).toMatchObject({ ok: true, owner: aNpub, changed: true });
    expect(await status()).toMatchObject({ owner: aNpub, ownerPending: null });
    // Existing paired devices are still listed and allowed.
    const afterSet = await status();
    expect(afterSet.devices.map((d) => d.npub)).toEqual([deviceNpub]);
    expect(afterSet.whitelist).toEqual([deviceNpub]);

    // A signed request claiming a different account is rejected.
    expect(
      (
        await post("/api/owner", {
          event: sign(bSk, ownerRequestTemplate(nodePubkey)),
          npub: aNpub,
        })
      ).status,
    ).toBe(400);

    // B's signed request waits for confirmation on the computer.
    const pendingRes = await post("/api/owner", {
      event: sign(bSk, ownerRequestTemplate(nodePubkey)),
    });
    expect(pendingRes.status).toBe(200);
    expect(await pendingRes.json()).toMatchObject({
      ok: true,
      owner: aNpub,
      needsConfirmation: true,
      pending: { npub: bNpub },
    });
    expect((await status()).owner).toBe(aNpub);
    expect((await status()).ownerPending?.npub).toBe(bNpub);
    expect(cfg.owner).toBe(nip19.decode(aNpub).data);

    // Confirmation itself is admin-token protected.
    expect((await post("/api/owner/confirm", { accept: true }, false)).status).toBe(401);
    expect(cfg.owner).toBe(nip19.decode(aNpub).data);

    const confirmed = await post("/api/owner/confirm", { accept: true });
    expect(confirmed.status).toBe(200);
    expect(await confirmed.json()).toMatchObject({ ok: true, owner: bNpub, pending: null });
    expect((await status()).owner).toBe(bNpub);
    expect((await status()).ownerPending).toBeNull();
    expect((await status()).whitelist).toEqual([deviceNpub]);
  });
});
