import {
  finalizeEvent,
  generateSecretKey,
  getPublicKey,
  matchFilter,
  nip44,
  type Event,
} from "nostr-tools";
import { beforeEach, expect, it } from "vitest";

import { OrgList } from "./list.js";
import { Org, type Membership } from "./org.js";
import type { Relays, Signer } from "./stream.js";

const signerOf = (sk = generateSecretKey()): Signer => {
  const key = (p: string) => nip44.v2.utils.getConversationKey(sk, p);
  return {
    getPublicKey: async () => getPublicKey(sk),
    signEvent: async (e) => finalizeEvent(e, sk),
    nip44Encrypt: async (p, t) => nip44.v2.encrypt(t, key(p)),
    nip44Decrypt: async (p, t) => nip44.v2.decrypt(t, key(p)),
  };
};
let events: Event[];
let net: Relays;
let me: Signer;
let acme: Membership;
beforeEach(async () => {
  events = [];
  net = {
    query: async (f) => events.filter((e) => matchFilter(f, e)),
    publish: async (e) => {
      const d = (x: Event) => x.tags.find((t) => t[0] === "d")?.[1];
      if (e.kind === 33302) events = events.filter((x) => x.kind !== e.kind || d(x) !== d(e));
      events.push(e);
    },
  };
  me = signerOf();
  acme = (await Org.create("Acme", signerOf(), net, ["wss://r.example"])).membership();
});
const names = async () => (await new OrgList(me, net).load()).orgs.map((m) => m.name);

it("has the same organizations on another device, with their newest keys", async () => {
  const list = new OrgList(me, net);
  await list.save(acme, true);
  expect((await new OrgList(me, net).load()).orgs).toEqual([acme]);
  await list.save({ ...acme, root: "ab".repeat(32), epoch: 1 });
  // A device that's behind doesn't undo it.
  await list.save(acme);
  expect((await list.load()).orgs[0]).toMatchObject({ epoch: 1, root: "ab".repeat(32) });
});

it("doesn't write when nothing changed", async () => {
  const list = new OrgList(me, net);
  await list.save(acme, true);
  const [before] = events.filter((e) => e.kind === 33302);
  await list.save(acme);
  expect(events).toContain(before);
});

it("forgets one that was left, until it's joined again", async () => {
  const list = new OrgList(me, net);
  await list.save(acme, true);
  const id = (await Org.open(acme, me, net)).id;
  await list.leave(id);
  await list.save({ ...acme, epoch: 1 });
  expect(await names()).toEqual([]);
  await list.save(acme, true);
  expect(await names()).toEqual(["Acme"]);
});

it("keeps what another app wrote", async () => {
  const list = new OrgList(me, net);
  await list.save(acme, true);
  const pk = await me.getPublicKey();
  const mine = () => events.find((e) => e.kind === 33302)!;
  const doc = JSON.parse(await me.nip44Decrypt(pk, mine().content));
  doc.theirs = 1;
  doc.entries[0].theirs = 2;
  doc.entries[0].current.channels = [{ id: "x", key: "secret" }];
  await net.publish(
    await me.signEvent({
      ...mine(),
      created_at: mine().created_at + 1,
      content: await me.nip44Encrypt(pk, JSON.stringify(doc)),
    }),
  );
  await list.save({ ...acme, name: "Acme Inc" });
  const now = JSON.parse(await me.nip44Decrypt(pk, mine().content));
  expect(now.theirs).toBe(1);
  expect(now.entries[0].theirs).toBe(2);
  expect(now.entries[0].current).toMatchObject({ name: "Acme Inc", channels: [{ key: "secret" }] });
});

it("stops rather than writing over a list it can't read", async () => {
  await net.publish(
    await me.signEvent({ kind: 33302, created_at: 1, tags: [["d", "0"]], content: "?" }),
  );
  await expect(new OrgList(me, net).save(acme, true)).rejects.toThrow();
  expect(events.filter((e) => e.kind === 33302)[0].content).toBe("?");
});
