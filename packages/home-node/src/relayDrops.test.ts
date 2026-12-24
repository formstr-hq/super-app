/** The home node's own runtime, relay and pairing, with the connection breaking in between. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { LocalSigner } from "@formstr/core";
import { RelayLinks, parsePairLink, requestPairing } from "@formstr/nostr-transport";
import { generateSecretKey, getPublicKey, nip19 } from "nostr-tools";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";

import { LocalRelay, until } from "../../transport/test/localRelay.js";

import type { ResolvedConfig } from "./config.js";
import { Pairing } from "./pairing.js";
import { startEmbeddedRelay } from "./relay.js";
import { createNodeRuntime } from "./runtime.js";
import { HomeNodeState } from "./state.js";

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

function node(privacy: "nip44" | "nip59" = "nip44") {
  const secretKey = generateSecretKey();
  const signer = new LocalSigner(secretKey);
  const myPubkey = getPublicKey(secretKey);
  const runtime = createNodeRuntime({ signer, myPubkey, privacy });
  cleanups.push(() => runtime.close());
  return { secretKey, signer, myPubkey, runtime };
}

describe("a drop during pairing", () => {
  it(
    "still pairs, with the computer confirming while the relay is down",
    { timeout: 20_000 },
    async () => {
      const relay = await new LocalRelay().start();
      cleanups.push(() => relay.stop());
      const dir = mkdtempSync(join(tmpdir(), "karm-pair-"));
      cleanups.push(() => rmSync(dir, { recursive: true, force: true }));

      const n = node();
      const cfg = {
        secretKey: n.secretKey,
        relays: [relay.url],
        whitelist: new Set<string>(),
        harness: { command: "true", cwd: dir },
        relay: null,
        path: join(dir, "home-node.json"),
        raw: { nsec: nip19.nsecEncode(n.secretKey), relays: [relay.url], whitelist: [] },
      } as unknown as ResolvedConfig;
      const pairing = new Pairing({ cfg, ...n, relays: [relay.url], state: new HomeNodeState() });
      cleanups.push(pairing.start());
      const link = parsePairLink(pairing.newOffer().link)!;

      const phoneLinks = new RelayLinks({ WebSocket });
      cleanups.push(() => phoneLinks.close());
      const phone = new LocalSigner();
      const result = requestPairing({
        runtime: phoneLinks,
        signer: phone,
        link,
        name: "Pixel 9",
        timeoutMs: 18_000,
      });
      await until(() => pairing.status().pending !== null);

      await relay.stop();
      const confirmed = pairing.confirm(true);
      await new Promise((r) => setTimeout(r, 300));
      await relay.start();

      expect(await confirmed).toEqual({ ok: true });
      expect((await result).ok).toBe(true);
      expect(cfg.whitelist.has(await phone.getPublicKey())).toBe(true);
    },
  );
});

describe("the self-test", () => {
  for (const privacy of ["nip44", "nip59"] as const)
    it(`passes the home node's own relay (${privacy})`, async () => {
      const probe = await new LocalRelay().start(); // borrow a free port
      const { port, url } = probe;
      await probe.stop();
      const n = node(privacy);
      const relay = startEmbeddedRelay({
        port,
        host: "127.0.0.1",
        nodePubkey: n.myPubkey,
        isDevice: () => false,
      });
      cleanups.push(() => relay.close());
      n.runtime.subscribe([url], [{ kinds: [20050, 21059], "#p": [n.myPubkey] }]);
      await until(() => n.runtime.status()[url].listening);
    });
});
