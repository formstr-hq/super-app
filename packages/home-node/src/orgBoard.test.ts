/**
 * Organizations end to end, over a real relay connection: every person and
 * computer here has its own key and its own connection, and knows only what
 * the relay gave it.
 */
import { banlistAt, Org, RemovedError, VSK, type Relays } from "@formstr/concord";
import { KanbanSDK, LocalSigner } from "@formstr/kanban-sdk";
import { generateSecretKey, SimplePool, type Event, type Filter } from "nostr-tools";
import { useWebSocketImplementation as setWebSocket } from "nostr-tools/pool";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";

import { boardOf, removeFromOrg } from "./orgBoard.js";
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
  const byKey = await Org.create("Acme", key.signer, key.net, [relay.url]);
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
      renewKeys(): Promise<void>;
    };
    ben.keys.controlRoot = o.ashaOrg.membership().controlRoot;
    const before = relay.events.size;
    await ben.edit(VSK.BANLIST, banlistAt(o.benOrg.cid), [o.cara.pubkey]);
    await ben.edit(VSK.CHANNEL, o.benOrg.projects()[0].id, { name: "Taken over", private: false });
    await ben.renewKeys().catch(() => {});
    expect(relay.events.size).toBeGreaterThan(before + 2);
    for (const org of [o.caraOrg, o.caraPcOrg, o.ashaOrg]) {
      await org.sync();
      expect(org.epoch).toBe(0);
      expect(org.projects().map((p) => p.name)).toEqual(["Website"]);
      expect(org.members().map((m) => m.pubkey)).toContain(o.cara.pubkey);
    }
  });

  it("shows the relay nothing readable", async () => {
    await acme();
    const all = JSON.stringify([...relay.events.values()]);
    for (const word of ["Acme", "Website", "Admin", "ben-laptop", "Old card"])
      expect(all).not.toContain(word);
  });
});
