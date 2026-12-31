/**
 * Organizations end to end, over a real relay connection: every person and
 * computer here has its own key and its own connection, and knows only what
 * the relay gave it.
 */
import { banlistAt, Org, RemovedError, VSK, type Relays } from "@formstr/concord";
import { boardOf, removeFromOrg, shutOutLeavers } from "@formstr/concord/board";
import { KanbanSDK, LocalSigner } from "@formstr/kanban-sdk";
import { generateSecretKey, SimplePool, type Event, type Filter } from "nostr-tools";
import { useWebSocketImplementation as setWebSocket } from "nostr-tools/pool";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";

import { testRelay } from "./testRelay.js";

setWebSocket(WebSocket);

let relay: Awaited<ReturnType<typeof testRelay>>;
const pools: SimplePool[] = [];
beforeAll(async () => void (relay = await testRelay()));
afterAll(async () => {
  pools.forEach((p) => p.close([relay.url]));
  await relay.stop();
});

/** Someone with a key and a connection of their own. */
async function somebody() {
  const pool = new SimplePool();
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
type Somebody = Awaited<ReturnType<typeof somebody>>;

const joinLatest = async (who: Somebody) => {
  const [invitation] = await Org.invitations(who.signer, who.net);
  return Org.join(invitation, who.signer, who.net);
};
const titles = async (org: Org, who: Somebody) =>
  (await who.sdk.fetchCards(boardOf(org, org.projects()[0]))).map((c) => c.title).sort();
const add = (org: Org, who: Somebody, title: string) =>
  who.sdk.createCard(boardOf(org, org.projects()[0]), {
    title,
    description: "",
    status: "todo",
  } as never);

async function acme() {
  const [key, asha, ben, benPc, cara, caraPc] = await Promise.all(
    Array.from({ length: 6 }, somebody),
  );
  const byKey = await Org.create("Acme Ltd", key.signer, key.net, [relay.url]);
  const admin = await byKey.addAdminRole();
  await byKey.invite(asha.pubkey);
  const ashaOrg = await joinLatest(asha);
  await byKey.giveRoles(asha.pubkey, [admin]);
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
async function another(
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

describe("an organization", () => {
  it("keeps working for everyone else when somebody is removed, with every computer left on", async () => {
    const o = await acme();
    await add(o.benPcOrg, o.benPc, "From Ben's agent");
    await add(o.caraPcOrg, o.caraPc, "From Cara's agent");
    await o.ashaOrg.sync();
    const all = ["From Ben's agent", "From Cara's agent"];
    expect(await titles(o.ashaOrg, o.asha)).toEqual(all);
    await o.benPcOrg.sync();
    expect(await titles(o.benPcOrg, o.benPc)).toEqual(all);
    // Before the removal, Ben's computer keeps a copy of all its keys.
    const stolen = boardOf(o.benPcOrg, o.benPcOrg.projects()[0]);

    await removeFromOrg(o.ashaOrg, o.asha.sdk, [o.ben.pubkey]);
    await add(o.ashaOrg, o.asha, "After Ben left");

    // Cara's computer goes on by itself: neither Cara nor the owner did anything.
    await o.caraPcOrg.sync();
    expect(o.caraPcOrg.epoch).toBe(1);
    await add(o.caraPcOrg, o.caraPc, "Cara's agent, later");
    const now = [...all, "After Ben left", "Cara's agent, later"].sort();
    expect(await titles(o.caraPcOrg, o.caraPc)).toEqual(now);
    await o.caraOrg.sync();
    expect(await titles(o.caraOrg, o.cara)).toEqual(now);

    // Ben and his computer are told, both at once.
    await expect(o.benPcOrg.sync()).rejects.toThrow(RemovedError);
    await expect(o.benOrg.sync()).rejects.toThrow(RemovedError);
    // A computer that ignores that still gets nothing new with the keys it kept.
    const seen = (await o.benPc.sdk.fetchCards(stolen)).map((c) => c.title);
    expect(seen).not.toContain("After Ben left");
    expect(seen).not.toContain("Cara's agent, later");
    // And what it writes counts for nobody.
    await o.benPc.sdk.createCard(stolen, {
      title: "Sneaked in",
      description: "",
      status: "todo",
    } as never);
    // The relay did take it.
    expect((await o.benPc.sdk.fetchCards(stolen)).map((c) => c.title)).toContain("Sneaked in");
    expect(await titles(o.caraPcOrg, o.caraPc)).toEqual(now);
  });

  it("lets somebody who joins later read what was there before", async () => {
    const o = await acme();
    await add(o.ashaOrg, o.asha, "Old card");
    await removeFromOrg(o.ashaOrg, o.asha.sdk, [o.ben.pubkey]);
    const dev = await somebody();
    await o.ashaOrg.invite(dev.pubkey);
    const devOrg = await joinLatest(dev);
    expect(devOrg.epoch).toBe(1);
    expect(await titles(devOrg, dev)).toEqual(["Old card"]);
  });

  it("only lets people do what their role allows", async () => {
    const o = await acme();
    await expect(o.benOrg.addProject("Mine")).rejects.toThrow("Only an owner or an admin");
    await expect(o.benOrg.remove([o.cara.pubkey])).rejects.toThrow("Only an owner or an admin");
    await expect(o.ashaOrg.remove([o.key.pubkey])).rejects.toThrow("can't remove an owner");
    // An extra role for some members, as Concord has it.
    const manager = await o.ashaOrg.addRole("Project manager", "W", 4186112n | 2n);
    await o.ashaOrg.giveRoles(o.cara.pubkey, [manager]);
    await o.caraOrg.sync();
    await o.caraOrg.addProject("App");
    await expect(o.caraOrg.remove([o.ben.pubkey])).rejects.toThrow("Only an owner or an admin");
    await o.benOrg.sync();
    expect(
      o.benOrg
        .projects()
        .map((p) => p.name)
        .sort(),
    ).toEqual(["App", "Website"]);
  });

  it("ignores someone without the right, even with the admins' key to write with", async () => {
    const o = await acme();
    // Reaching past the checks in the app, as somebody's own version of it could.
    const ben = o.benOrg as unknown as {
      keys: { controlRoot?: string };
      edit(vsk: number, eid: string, content: unknown): Promise<void>;
      renewKeys(without: Set<string>): Promise<void>;
    };
    ben.keys.controlRoot = o.ashaOrg.membership().controlRoot;
    const before = relay.events.size;
    await ben.edit(VSK.BANLIST, banlistAt(o.benOrg.cid), [o.cara.pubkey]);
    await ben.edit(VSK.CHANNEL, o.benOrg.projects()[0].id, { name: "Taken over", private: false });
    await ben.renewKeys(new Set()).catch(() => {});
    expect(relay.events.size).toBeGreaterThan(before + 2);
    for (const org of [o.caraOrg, o.caraPcOrg, o.ashaOrg]) {
      await org.sync();
      expect(org.epoch).toBe(0);
      expect(org.projects().map((p) => p.name)).toEqual(["Website"]);
      expect(org.members().map((m) => m.pubkey)).toContain(o.cara.pubkey);
    }
  });

  it("shows the relay nothing readable", async () => {
    const o = await acme();
    await add(o.ashaOrg, o.asha, "Old card");
    expect(await titles(o.benOrg, o.ben)).toEqual(["Old card"]);
    const all = JSON.stringify([...relay.events.values()]);
    for (const word of ["Acme Ltd", "Website", "Admin", "ben-laptop", "Old card"])
      expect(all).not.toContain(word);
  });

  // Repeated, because which of the two wins is down to chance.
  it.each([1, 2, 3, 4])(
    "removes both when two admins each remove somebody at once (%i)",
    async () => {
      const o = await acme();
      const { who: dan, org: danOrg } = await another(o, [o.admin]);
      const { who: eve, org: eveOrg } = await another(o);
      await add(o.benPcOrg, o.benPc, "From Ben's agent");
      await add(o.caraPcOrg, o.caraPc, "From Cara's agent");
      await o.ashaOrg.sync();
      await Promise.all([
        removeFromOrg(o.ashaOrg, o.asha.sdk, [o.ben.pubkey]),
        removeFromOrg(danOrg, dan.sdk, [o.cara.pubkey]),
      ]);
      // Whoever lost finds out the next time they look.
      const staying = [o.ashaOrg, danOrg, o.byKey, eveOrg];
      for (let i = 0; i < 2; i++) for (const org of staying) await org.sync();
      expect(new Set(staying.map((org) => org.membership().root)).size).toBe(1);

      await add(eveOrg, eve, "New secret");
      const out = [o.benOrg, o.benPcOrg, o.caraOrg, o.caraPcOrg];
      for (const org of out) {
        await org.sync().catch(() => {});
        expect(org.membership().root).not.toBe(eveOrg.membership().root);
        expect(eveOrg.members().map((m) => m.pubkey)).not.toContain(
          await org.signer.getPublicKey(),
        );
      }
      const seen = await o.ben.sdk.fetchCards(boardOf(o.benOrg, o.benOrg.projects()[0]));
      expect(seen.map((c) => c.title)).not.toContain("New secret");
      const all = ["From Ben's agent", "From Cara's agent", "New secret"];
      expect(await titles(o.ashaOrg, o.asha)).toEqual(all);
      expect(await titles(danOrg, dan)).toEqual(all);
    },
    30_000,
  );

  // Stopping at every single thing it sends, one after the other.
  it.each(["again", "restart", "owner"] as const)(
    "can stop anywhere in a removal, and goes on without losing anyone else (%s)",
    async (resume) => {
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
    },
    60_000,
  );

  it("keeps comments, under their writer's name, when that person is removed", async () => {
    const o = await acme();
    await add(o.ashaOrg, o.asha, "Card");
    await o.benOrg.sync();
    const board = (org: Org) => boardOf(org, org.projects()[0]);
    const [card] = await o.ben.sdk.fetchCards(board(o.benOrg));
    await o.ben.sdk.createComment(board(o.benOrg), card.id, { content: "By Ben" });
    await o.benPc.sdk.createComment(board(o.benPcOrg), card.id, { content: "By Ben's agent" });
    await removeFromOrg(o.ashaOrg, o.asha.sdk, [o.ben.pubkey]);
    await o.caraOrg.sync();
    const now = await o.cara.sdk.fetchComments(board(o.caraOrg), card.id);
    expect(now.map((c) => [c.content, c.authorPubkey]).sort()).toEqual([
      ["By Ben's agent", o.ben.pubkey],
      ["By Ben", o.ben.pubkey],
    ]);
  });

  it("keeps the cards of somebody who leaves, and shuts out their computers", async () => {
    const o = await acme();
    await add(o.benOrg, o.ben, "By Ben");
    await add(o.benPcOrg, o.benPc, "By Ben's agent");
    await o.benOrg.leave();
    await o.caraOrg.sync();
    expect(o.caraOrg.members().map((m) => m.pubkey)).not.toContain(o.benPc.pubkey);
    expect(await titles(o.caraOrg, o.cara)).toEqual(["By Ben", "By Ben's agent"]);
    await shutOutLeavers(o.ashaOrg, o.asha.sdk);
    await o.caraOrg.sync();
    expect(o.caraOrg.left()).toEqual([]);
    expect(await titles(o.caraOrg, o.cara)).toEqual(["By Ben", "By Ben's agent"]);
    await expect(o.benPcOrg.sync()).rejects.toThrow(RemovedError);
    // It was their own choice, so nothing keeps them out.
    await o.ashaOrg.invite(o.ben.pubkey);
    expect((await joinLatest(o.ben)).members().map((m) => m.pubkey)).toContain(o.ben.pubkey);
  });

  it("invites again when the keys changed before somebody came in", async () => {
    const o = await acme();
    const dev = await somebody();
    await o.caraOrg.invite(dev.pubkey);
    const [old] = await Org.invitations(dev.signer, dev.net);
    await removeFromOrg(o.ashaOrg, o.asha.sdk, [o.ben.pubkey]);
    await expect(Org.join(old, dev.signer, dev.net)).rejects.toThrow("too old");
    await o.caraOrg.sync();
    expect((await joinLatest(dev)).epoch).toBe(1);
  });

  it("can renew the keys on a relay that refuses old events", async () => {
    const o = await acme();
    const now = Date.now();
    // As relay.formstr.app does after an hour. Everything here was made two hours ago.
    relay.refuses = (e) => e.created_at * 1000 < now + 3_600_000;
    vi.useFakeTimers({ toFake: ["Date"], now: now + 7_200_000 });
    try {
      await removeFromOrg(o.ashaOrg, o.asha.sdk, [o.ben.pubkey]);
      await o.caraOrg.sync();
      expect(o.caraOrg.epoch).toBe(1);
      expect(o.caraOrg.projects().map((p) => p.name)).toEqual(["Website"]);
      const { org } = await another(o);
      expect(org.projects().map((p) => p.name)).toEqual(["Website"]);
    } finally {
      vi.useRealTimers();
      relay.refuses = () => false;
    }
  });

  it("can let somebody removed back in", async () => {
    const o = await acme();
    await removeFromOrg(o.ashaOrg, o.asha.sdk, [o.ben.pubkey]);
    await expect(o.ashaOrg.invite(o.ben.pubkey)).rejects.toThrow("Let them back in first");
    await o.ashaOrg.letBackIn([o.ben.pubkey]);
    await o.ashaOrg.invite(o.ben.pubkey);
    const back = await joinLatest(o.ben);
    await add(back, o.ben, "Back");
    await o.caraOrg.sync();
    expect(await titles(o.caraOrg, o.cara)).toEqual(["Back"]);
    expect(o.caraOrg.members().map((m) => m.pubkey)).not.toContain(o.benPc.pubkey);
  });

  it("gives the admins' key only to who can use it, and says when a role can't be given", async () => {
    const o = await acme();
    const guest = await o.ashaOrg.addRole("Designer", "X", 0n);
    await o.ashaOrg.giveRoles(o.cara.pubkey, [guest]);
    await o.caraOrg.sync();
    expect(o.caraOrg.membership().controlRoot).toBeUndefined();
    await expect(o.ashaOrg.giveRoles(o.ben.pubkey, [o.admin])).rejects.toThrow("below your own");
    await expect(o.ashaOrg.addAdminRole()).rejects.toThrow("below your own");
    await o.byKey.giveRoles(o.ben.pubkey, [o.admin]);
    await o.benOrg.sync();
    expect(o.benOrg.membership().controlRoot).toBeDefined();
  });

  it("doesn't take a computer's word for whose it is", async () => {
    const o = await acme();
    const pc = await somebody();
    await o.benOrg.invite(pc.pubkey);
    const [i] = await Org.invitations(pc.signer, pc.net);
    // Says it's Cara's, who never heard of it.
    const lie = { ...i, bundle: { ...i.bundle, creator: o.cara.pubkey, label: "karm-computer:x" } };
    const org = await Org.join(lie, pc.signer, pc.net);
    await o.ashaOrg.sync();
    expect(o.ashaOrg.members().map((m) => m.pubkey)).not.toContain(pc.pubkey);
    await o.ashaOrg.remove([o.ben.pubkey]);
    await expect(org.sync()).rejects.toThrow(RemovedError);
  });

  it("reads everything when a relay only gives part at a time", async () => {
    const o = await acme();
    const general = o.ashaOrg.roster.channels().find((c) => c.name === "general")!.id;
    for (let i = 0; i < 620; i += 62)
      await Promise.all(Array.from({ length: 62 }, (_, n) => o.ashaOrg.post(general, `${i + n}`)));
    expect((await o.ashaOrg.messages(general)).length).toBe(620);
  }, 60_000);
});
