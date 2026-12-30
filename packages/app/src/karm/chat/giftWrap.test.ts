import { LocalSigner, type NostrSigner } from "@formstr/core";
import {
  finalizeEvent,
  generateSecretKey,
  getEventHash,
  getPublicKey,
  type Event,
} from "nostr-tools";
import * as nip44 from "nostr-tools/nip44";
import { describe, expect, it } from "vitest";

import { newMessage, unwrap, WRAP_KIND, wrapFor } from "./giftWrap";

const person = () => {
  const key = generateSecretKey();
  const signer: NostrSigner = new LocalSigner(key);
  return { key, pubkey: getPublicKey(key), signer };
};

const seal = (by: Uint8Array, reader: string, inside: unknown, kind = 13) =>
  finalizeEvent(
    {
      ...{ kind, created_at: 1, tags: [] },
      content: nip44.v2.encrypt(
        JSON.stringify(inside),
        nip44.v2.utils.getConversationKey(by, reader),
      ),
    },
    by,
  );
const wrapped = (reader: string, inside: Event) =>
  seal(generateSecretKey(), reader, inside, WRAP_KIND);

describe("private messages", () => {
  it("reach everyone in a group, with its name", async () => {
    const [a, b, c] = [person(), person(), person()];
    const message = newMessage(a.pubkey, [b.pubkey, c.pubkey], "hello\nthere", "Team");
    for (const reader of [a, b, c]) {
      const wrap = await wrapFor(message, reader.pubkey, a.signer);
      expect(await unwrap(wrap, reader.pubkey, reader.signer)).toEqual(message);
    }
  });

  it("don't show relays who wrote them, or a time in the future", async () => {
    const [a, b] = [person(), person()];
    const wrap = await wrapFor(newMessage(a.pubkey, [b.pubkey], "secret"), b.pubkey, a.signer);
    expect(JSON.stringify(wrap)).not.toContain(a.pubkey);
    expect(wrap.created_at).toBeLessThanOrEqual(Math.floor(Date.now() / 1000));
  });

  it("can't be opened by anyone else", async () => {
    const [a, b, c] = [person(), person(), person()];
    const wrap = await wrapFor(newMessage(a.pubkey, [b.pubkey], "secret"), b.pubkey, a.signer);
    await expect(unwrap(wrap, c.pubkey, c.signer)).rejects.toThrow();
  });

  it("are ignored when signed by someone other than their sender", async () => {
    const [a, b, liar] = [person(), person(), person()];
    const rumor = newMessage(a.pubkey, [b.pubkey], "send money");
    const inside = {
      ...{ kind: 14, pubkey: a.pubkey, created_at: rumor.at, content: rumor.text },
      ...{ tags: [["p", b.pubkey]], id: rumor.id },
    };
    const forged = wrapped(b.pubkey, seal(liar.key, b.pubkey, inside));
    expect(await unwrap(forged, b.pubkey, b.signer)).toBeNull();
    const broken = { ...seal(liar.key, b.pubkey, inside), pubkey: a.pubkey };
    expect(
      await unwrap(wrapped(b.pubkey, broken), b.pubkey, b.signer).catch(() => null),
    ).toBeNull();
  });

  it("leaves other apps' wraps alone, and doesn't trust what's inside", async () => {
    const [a, b] = [person(), person()];
    const open = (inside: object) =>
      unwrap(wrapped(b.pubkey, seal(a.key, b.pubkey, inside)), b.pubkey, b.signer);
    const good = {
      ...{ kind: 14, pubkey: a.pubkey, created_at: 5, content: "hi" },
      tags: [["p", b.pubkey]],
    };
    expect(await open({ ...good, kind: 18 })).toBeNull();
    expect(await open({ ...good, tags: [] })).toBeNull();
    expect(await open({ ...good, tags: null })).toBeNull();
    expect(await open({ ...good, content: 7 })).toBeNull();
    expect(await open({ ...good, created_at: "x" })).toBeNull();
    const later = await open({ ...good, created_at: 99_999_999_999, id: "made up" });
    expect(later?.at).toBeLessThanOrEqual(Math.floor(Date.now() / 1000));
    expect(later?.id).toBe(getEventHash({ ...good, created_at: 99_999_999_999 }));
  });
});
