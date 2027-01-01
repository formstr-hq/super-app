/**
 * For the tests of organizations end to end, over a real relay connection: every
 * person and computer has its own key and its own connection, and knows only
 * what the relay gave it.
 */
import { Org, RemovedError, type Relays } from "@formstr/concord";
import { boardOf, keepWork, readBoard } from "@formstr/concord/board";
import { KanbanSDK, LocalSigner } from "@formstr/kanban-sdk";
import { generateSecretKey, type Event, type Filter, type VerifiedEvent } from "nostr-tools";
import { AbstractSimplePool } from "nostr-tools/abstract-pool";
import { afterAll, beforeAll, expect, it } from "vitest";
import WebSocket from "ws";

import { testRelay } from "./testRelay.js";

export let relay: Awaited<ReturnType<typeof testRelay>>;
const pools: AbstractSimplePool[] = [];
beforeAll(async () => void (relay = await testRelay()));
afterAll(async () => {
  pools.forEach((p) => p.close([relay.url]));
  await relay.stop();
});

/** Someone with a key and a connection of their own. */
export async function somebody() {
  // The test relay checks every signature; doing that again for everybody takes most of the time.
  const pool = new AbstractSimplePool({
    verifyEvent: (e): e is VerifiedEvent => !!e.sig,
    websocketImplementation: WebSocket as never,
    maxWaitForConnection: 3000,
  });
  pools.push(pool);
  const signer = new LocalSigner(generateSecretKey());
  const publish = async (e: Event) => void (await Promise.all(pool.publish([relay.url], e)));
  const net: Relays = { query: (f: Filter) => pool.querySync([relay.url], f), publish };
  const sdk = new KanbanSDK({
    signer,
    relays: [relay.url],
    runtime: {
      querySync: (_, f) => pool.querySync([relay.url], f),
      subscribe: () => ({ unsub() {} }),
      publish: (_, e) => publish(e),
    },
  });
  return { signer, net, sdk, pubkey: await signer.getPublicKey() };
}
export type Somebody = Awaited<ReturnType<typeof somebody>>;

export const joinLatest = async (who: Somebody) => {
  const [invitation] = await Org.invitations(who.signer, who.net);
  return Org.join(invitation, who.signer, who.net);
};
export const titles = async (org: Org, who: Somebody) =>
  (await readBoard(who.sdk, boardOf(org, org.projects()[0]))).cards.map((c) => c.title).sort();
export const add = (org: Org, who: Somebody, title: string) =>
  who.sdk.createCard(boardOf(org, org.projects()[0]), {
    title,
    description: "",
    status: "todo",
  } as never);

export async function acme() {
  const [key, asha, ben, benPc, cara, caraPc] = await Promise.all(
    Array.from({ length: 6 }, somebody),
  );
  const byKey = await Org.create("Acme Ltd", key.signer, key.net, [relay.url]);
  const admin = await byKey.addAdminRole();
  await byKey.invite(asha.pubkey);
  const ashaOrg = await joinLatest(asha);
  await byKey.giveRoles(asha.pubkey, [admin]);
  keepWork(ashaOrg, asha.sdk);
  await ashaOrg.sync();
  await ashaOrg.addProject("Website", { columns: [{ id: "todo", name: "To do", order: 0 }] });
  await ashaOrg.invite(ben.pubkey);
  await ashaOrg.invite(cara.pubkey);
  const benOrg = await joinLatest(ben);
  const caraOrg = await joinLatest(cara);
  // Neither of them is an admin, and nobody has to approve it.
  await benOrg.inviteComputer(benPc.pubkey, "ben-laptop");
  await caraOrg.inviteComputer(caraPc.pubkey, "cara-desktop");
  const benPcOrg = await joinLatest(benPc);
  const caraPcOrg = await joinLatest(caraPc);
  return {
    key,
    asha,
    ben,
    benPc,
    cara,
    caraPc,
    byKey,
    admin,
    ashaOrg,
    benOrg,
    caraOrg,
    benPcOrg,
    caraPcOrg,
  };
}

/** One more member, with roles only the owner can give. */
export async function another(
  o: { ashaOrg: Org; byKey: Org },
  roles: string[] = [],
): Promise<{ who: Somebody; org: Org }> {
  const who = await somebody();
  await o.ashaOrg.invite(who.pubkey);
  const org = await joinLatest(who);
  if (roles.length) await o.byKey.giveRoles(who.pubkey, roles);
  await org.sync();
  return { who, org };
}

/** Stopping at every single thing it sends, one after the other. Slow, so each way to go on has a file of its own. */
export const stopsAnywhere = (resume: "again" | "restart" | "owner") =>
  it(`an organization can stop anywhere in a removal, and goes on without losing anyone else (${resume})`, async () => {
    const stops = async (after: number) => {
      const o = await acme();
      await add(o.caraPcOrg, o.caraPc, "From Cara's agent");
      let left = after;
      let kept = o.ashaOrg.membership();
      const flaky: Relays = {
        query: o.asha.net.query,
        publish: async (e) => {
          if (left-- <= 0) throw new Error("closed");
          await o.asha.net.publish(e);
        },
      };
      const keep = (m: typeof kept) => void (kept = structuredClone(m));
      const asha = await Org.open(kept, o.asha.signer, flaky, keep);
      const stopped = await asha.remove([o.ben.pubkey]).then(
        () => false,
        () => true,
      );
      left = Infinity;
      let org = asha;
      if (resume === "restart") {
        org = await Org.open(kept, o.asha.signer, o.asha.net, keep);
        await org.sync();
      } else if (resume === "owner") {
        await o.byKey.remove([o.ben.pubkey]);
        await org.sync();
      } else await org.remove([o.ben.pubkey]);
      const label = `${resume} after ${after}`;
      for (const other of [o.caraOrg, o.caraPcOrg, o.byKey]) {
        await other.sync();
        expect(other.membership().root, label).toBe(org.membership().root);
      }
      await expect(o.benOrg.sync(), label).rejects.toThrow(RemovedError);
      await expect(o.benPcOrg.sync(), label).rejects.toThrow(RemovedError);
      const inside = [o.key, o.asha, o.cara, o.caraPc].map((p) => p.pubkey).sort();
      expect(
        org
          .members()
          .map((m) => m.pubkey)
          .sort(),
        label,
      ).toEqual(inside);
      // Somebody new sees everyone, and whose computer is whose.
      const { who, org: newcomer } = await another({ ...o, ashaOrg: org });
      expect(await titles(newcomer, who), label).toEqual(["From Cara's agent"]);
      expect(newcomer.members().length, label).toBe(5);
      expect(newcomer.members().find((m) => m.pubkey === o.caraPc.pubkey)?.computerOf).toBe(
        o.cara.pubkey,
      );
      return stopped;
    };
    const all: boolean[] = [];
    while (all.at(-1) !== false && all.length < 40)
      all.push(...(await Promise.all([0, 1, 2, 3].map((i) => stops(all.length + i)))));
    // It did stop early on, and the last ones had room to finish.
    expect(all[0]).toBe(true);
    expect(all.at(-1)).toBe(false);
  }, 240_000);
