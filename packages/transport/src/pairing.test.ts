import { LocalSigner } from "@formstr/core";
import type { NostrRuntimeContract, SubscribeOptions, SubscriptionHandle } from "@formstr/core";
import { generateSecretKey, getPublicKey, nip19, type Event, type Filter } from "nostr-tools";
import { describe, expect, it } from "vitest";

import {
  PAIR_KIND,
  buildPairLink,
  newPairSecret,
  openPairEvent,
  pairPictures,
  parsePairLink,
  requestPairing,
  sendPairResult,
  type PairRequest,
} from "./pairing";

/** In-memory relay: fans published events out to matching subscriptions. */
class FakeRelay implements NostrRuntimeContract {
  private subs = new Set<{ filters: Filter[]; onEvent: (e: Event) => void }>();
  subscribe(_r: string[], filters: Filter[], options?: SubscribeOptions): SubscriptionHandle {
    const entry = { filters, onEvent: options?.onEvent ?? (() => {}) };
    this.subs.add(entry);
    return { unsub: () => this.subs.delete(entry) };
  }
  async publish(_r: string[], event: Event): Promise<void> {
    for (const s of this.subs)
      if (s.filters.some((f) => this.matches(f, event))) queueMicrotask(() => s.onEvent(event));
  }
  async fetchOne(): Promise<Event | null> {
    return null;
  }
  async querySync(): Promise<Event[]> {
    return [];
  }
  dispose(): void {
    this.subs.clear();
  }
  private matches(f: Filter, e: Event): boolean {
    if (f.kinds && !f.kinds.includes(e.kind)) return false;
    if (f.authors && !f.authors.includes(e.pubkey)) return false;
    const p = f["#p"];
    return !p || e.tags.some((t) => t[0] === "p" && p.includes(t[1]));
  }
}

describe("pair links", () => {
  it("round-trips through build and parse", () => {
    const pubkey = getPublicKey(generateSecretKey());
    const link = {
      pubkey,
      relays: ["ws://127.0.0.1:4578", "wss://relay.formstr.app"],
      secret: newPairSecret(),
    };
    const text = buildPairLink(link);
    expect(text.startsWith("karm://pair?")).toBe(true);
    expect(parsePairLink(text)).toEqual(link);
  });

  it("rejects text that isn't a pair link", () => {
    expect(parsePairLink("hello")).toBeNull();
    expect(parsePairLink("karm://pair?s=x&r=wss://a")).toBeNull(); // no npub
    const npub = nip19.npubEncode(getPublicKey(generateSecretKey()));
    expect(parsePairLink(`karm://pair?n=${npub}&s=x`)).toBeNull(); // no relay
    expect(parsePairLink(`karm://pair?n=${npub}&s=x&r=http://not-a-relay`)).toBeNull();
  });
});

describe("pair pictures", () => {
  it("are the same for the same inputs and differ for another device", async () => {
    const node = getPublicKey(generateSecretKey());
    const phone = getPublicKey(generateSecretKey());
    const other = getPublicKey(generateSecretKey());
    const a = await pairPictures("s3cret", phone, node);
    expect(a).toHaveLength(3);
    expect(await pairPictures("s3cret", phone, node)).toEqual(a);
    expect(await pairPictures("s3cret", other, node)).not.toEqual(a);
  });

  it("never repeats a picture", async () => {
    const node = getPublicKey(generateSecretKey());
    for (let i = 0; i < 200; i++) {
      const pics = await pairPictures(`s${i}`, getPublicKey(generateSecretKey()), node);
      expect(new Set(pics.map((p) => p.name)).size).toBe(3);
    }
  });
});

describe("requestPairing", () => {
  it("delivers the request and resolves with the node's answer", async () => {
    const relay = new FakeRelay();
    const nodeSk = generateSecretKey();
    const node = new LocalSigner(nodeSk);
    const phone = new LocalSigner(generateSecretKey());
    const link = { pubkey: getPublicKey(nodeSk), relays: ["ws://fake"], secret: newPairSecret() };

    // The node: accept any request with the right secret.
    const seen: PairRequest[] = [];
    relay.subscribe([], [{ kinds: [PAIR_KIND], "#p": [link.pubkey] }], {
      onEvent: (e) =>
        void openPairEvent<PairRequest>(node, e, "pair-request").then(async (req) => {
          if (!req || seen.length) return;
          seen.push(req);
          await sendPairResult({ runtime: relay, signer: node, relays: [] }, e.pubkey, {
            ok: req.secret === link.secret,
            nodeName: "drogon-desktop",
          });
        }),
    });

    let shown: unknown = null;
    const result = await requestPairing({
      runtime: relay,
      signer: phone,
      link,
      name: "Pixel 9",
      platform: "android",
      onWaiting: (p) => (shown = p),
    });

    expect(result).toMatchObject({ ok: true, nodeName: "drogon-desktop" });
    expect(seen[0]).toMatchObject({ name: "Pixel 9", platform: "android", secret: link.secret });
    expect(shown).toEqual(await pairPictures(link.secret, await phone.getPublicKey(), link.pubkey));
  });

  it("times out when nobody answers", async () => {
    const result = await requestPairing({
      runtime: new FakeRelay(),
      signer: new LocalSigner(generateSecretKey()),
      link: { pubkey: getPublicKey(generateSecretKey()), relays: ["ws://fake"], secret: "x" },
      name: "Pixel 9",
      timeoutMs: 50,
    });
    expect(result).toMatchObject({ ok: false, reason: "timeout" });
  });
});
