/** Organizations end to end, over a real relay connection. */
import { banlistAt, Org, RemovedError, VSK, type Relays } from "@formstr/concord";
import { boardOf, keepWork, readBoard, withoutLate } from "@formstr/concord/board";
import { describe, expect, it, vi } from "vitest";

import { acme, add, another, joinLatest, relay, somebody, titles } from "./orgWorld.js";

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

    await o.ashaOrg.remove([o.ben.pubkey]);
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
    // And what it writes counts for nobody. Dates are in whole seconds.
    await new Promise((r) => setTimeout(r, 1100));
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
    await o.ashaOrg.remove([o.ben.pubkey]);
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
      await Promise.all([o.ashaOrg.remove([o.ben.pubkey]), danOrg.remove([o.cara.pubkey])]);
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
    await o.ashaOrg.remove([o.ben.pubkey]);
    await o.caraOrg.sync();
    const now = await readBoard(o.cara.sdk, board(o.caraOrg));
    expect(now.comments.map((c) => [c.content, c.authorPubkey]).sort()).toEqual([
      ["By Ben's agent", o.ben.pubkey],
      ["By Ben", o.ben.pubkey],
    ]);
  });

  it("signs nobody's cards or comments again, and newcomers see them too", async () => {
    const o = await acme();
    await add(o.benPcOrg, o.benPc, "By Ben's agent");
    await add(o.caraOrg, o.cara, "By Cara");
    const board = (org: Org) => boardOf(org, org.projects()[0]);
    const [card] = await o.cara.sdk.fetchCards(board(o.caraOrg));
    await o.ben.sdk.createComment(board(o.benOrg), card.id, { content: "By Ben" });
    const signed = vi.spyOn(o.asha.signer, "signEvent");
    // Only the computer, then its owner, then somebody else: each under newer keys.
    await o.ashaOrg.remove([o.benPc.pubkey]);
    await o.ashaOrg.remove([o.ben.pubkey]);
    await o.ashaOrg.remove([o.cara.pubkey]);
    const kinds = new Set(signed.mock.calls.map(([e]) => e.kind));
    expect([...kinds].sort()).toEqual([20013, 20014]);

    const { who: dan, org: danOrg } = await another(o, [o.admin]);
    await o.ashaOrg.sync();
    for (const [who, org] of [
      [o.asha, o.ashaOrg],
      [dan, danOrg],
    ] as const) {
      const { cards, comments } = await readBoard(who.sdk, board(org));
      expect(cards.map((c) => [c.title, c.authorPubkey]).sort()).toEqual([
        ["By Ben's agent", o.ben.pubkey],
        ["By Cara", o.cara.pubkey],
      ]);
      expect(comments.map((c) => [c.content, c.authorPubkey])).toEqual([["By Ben", o.ben.pubkey]]);
      // They're not on the project any more.
      expect(board(org).participants).not.toContain(o.ben.pubkey);
    }
    // Their cards can still be worked on, and stay theirs.
    const old = (await readBoard(dan.sdk, board(danOrg))).cards.find((c) => c.title === "By Cara")!;
    await dan.sdk.updateCard(board(danOrg), old, { title: "Changed by Dan" });
    const after = (await readBoard(o.asha.sdk, board(o.ashaOrg))).cards;
    expect(after.find((c) => c.id === old.id)).toMatchObject({
      title: "Changed by Dan",
      authorPubkey: o.cara.pubkey,
    });
  }, 30_000);

  it("keeps the work of somebody removed or gone whose app saves it again later", async () => {
    const o = await acme();
    await add(o.benOrg, o.ben, "By Ben");
    await add(o.caraOrg, o.cara, "By Cara");
    const late = [
      [o.ben, boardOf(o.benOrg, o.benOrg.projects()[0])],
      [o.cara, boardOf(o.caraOrg, o.caraOrg.projects()[0])],
    ] as const;
    for (const [who, board] of late) {
      const mine = (await who.sdk.fetchCards(board)).find((c) => c.authorPubkey === who.pubkey)!;
      await who.sdk.createComment(board, mine.id, { content: mine.title });
    }
    const signed = vi.spyOn(o.asha.signer, "signEvent");
    await o.ashaOrg.remove([o.ben.pubkey]);
    await o.caraOrg.sync();
    await o.caraOrg.leave();
    await o.ashaOrg.shutOutLeavers();
    expect([...new Set(signed.mock.calls.map(([e]) => e.kind))].sort()).toEqual([20013, 20014]);

    await new Promise((r) => setTimeout(r, 1100));
    const theirs = { kinds: [32302, 32304], authors: [o.ben.pubkey, o.cara.pubkey] };
    const old = new Set((await o.ben.net.query(theirs)).map((e) => e.id));
    for (const [who, board] of late) {
      const mine = (await who.sdk.fetchCards(board)).find((c) => c.authorPubkey === who.pubkey)!;
      await who.sdk.updateCard(board, mine, { title: "Too late" });
      const [comment] = (await who.sdk.fetchComments(board)).filter(
        (c) => c.authorPubkey === who.pubkey,
      );
      await who.sdk.updateComment(board, comment, { content: "Too late" });
    }
    // The relay has none of what they signed in time.
    const now = await o.ben.net.query(theirs);
    expect(now).toHaveLength(4);
    expect(now.filter((e) => old.has(e.id))).toEqual([]);

    const { who: dan, org: danOrg } = await another(o);
    for (const [who, org] of [
      [o.asha, o.ashaOrg],
      [dan, danOrg],
    ] as const) {
      const { cards, comments } = await readBoard(who.sdk, boardOf(org, org.projects()[0]));
      const all = [
        ["By Ben", o.ben.pubkey],
        ["By Cara", o.cara.pubkey],
      ];
      expect(cards.map((c) => [c.title, c.authorPubkey]).sort()).toEqual(all);
      expect(comments.map((c) => [c.content, c.authorPubkey]).sort()).toEqual(all);
    }
  }, 30_000);

  it("doesn't count what somebody saved while they were out once they're back, each time", async () => {
    const o = await acme();
    await add(o.benOrg, o.ben, "By Ben");
    const board = (org: Org) => boardOf(org, org.projects()[0]);
    const pause = () => new Promise((r) => setTimeout(r, 1100));
    const read = async () => {
      await o.caraOrg.sync();
      const { cards } = await readBoard(o.cara.sdk, board(o.caraOrg));
      return cards.map((c) => [c.title, c.description, c.authorPubkey]);
    };
    let benOrg = o.benOrg;
    for (const round of ["1", "2"]) {
      const old = board(benOrg);
      const [mine] = await o.ben.sdk.fetchCards(old);
      await o.ashaOrg.remove([o.ben.pubkey]);
      await pause();
      await o.ben.sdk.updateCard(old, mine, { title: "Too late" });
      const before = round === "1" ? ["By Ben", ""] : ["By Ben 1", "By Cara 1"];
      expect(await read()).toEqual([[...before, o.ben.pubkey]]);
      await o.ashaOrg.letBackIn([o.ben.pubkey]);
      await o.ashaOrg.invite(o.ben.pubkey);
      benOrg = await joinLatest(o.ben);
      expect(await read()).toEqual([[...before, o.ben.pubkey]]);

      // Nor does it come back with what others, or they, change now.
      const change = async (who: typeof o.ben, org: Org, to: object) => {
        await org.sync();
        const [card] = (await readBoard(who.sdk, board(org))).cards;
        await (await withoutLate(who.sdk, board(org))).updateCard(board(org), card, to);
      };
      await change(o.cara, o.caraOrg, { description: `By Cara ${round}` });
      expect(await read()).toEqual([[before[0], `By Cara ${round}`, o.ben.pubkey]]);
      await change(o.ben, benOrg, { title: `By Ben ${round}` });
      expect(await read()).toEqual([[`By Ben ${round}`, `By Cara ${round}`, o.ben.pubkey]]);
      await pause();
    }
  }, 60_000);

  it("keeps their work also when going on with a removal an older Karm began", async () => {
    const o = await acme();
    await add(o.benOrg, o.ben, "By Ben");
    const old = boardOf(o.benOrg, o.benOrg.projects()[0]);
    let kept = o.ashaOrg.membership();
    const keep = (m: typeof kept) => void (kept = structuredClone(m));
    let left = 1;
    const flaky: Relays = {
      query: o.asha.net.query,
      publish: async (e) => {
        if (left-- <= 0) throw new Error("closed");
        await o.asha.net.publish(e);
      },
    };
    const before = await Org.open(kept, o.asha.signer, flaky, keep);
    await expect(before.remove([o.ben.pubkey])).rejects.toThrow("closed");
    const org = await Org.open(kept, o.asha.signer, o.asha.net, keep);
    keepWork(org, o.asha.sdk);
    await org.sync();
    await new Promise((r) => setTimeout(r, 1100));
    const [mine] = await o.ben.sdk.fetchCards(old);
    await o.ben.sdk.updateCard(old, mine, { title: "Too late" });
    expect(await titles(org, o.asha)).toEqual(["By Ben"]);
  }, 30_000);

  it("keeps the cards of somebody who leaves, and shuts out their computers", async () => {
    const o = await acme();
    await add(o.benOrg, o.ben, "By Ben");
    await add(o.benPcOrg, o.benPc, "By Ben's agent");
    await o.benOrg.leave();
    await o.caraOrg.sync();
    expect(o.caraOrg.members().map((m) => m.pubkey)).not.toContain(o.benPc.pubkey);
    expect(await titles(o.caraOrg, o.cara)).toEqual(["By Ben", "By Ben's agent"]);
    await o.ashaOrg.shutOutLeavers();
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
    await o.ashaOrg.remove([o.ben.pubkey]);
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
      await o.ashaOrg.remove([o.ben.pubkey]);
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
    await o.ashaOrg.remove([o.ben.pubkey]);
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

  it("deletes a project for everyone, for good, and only an admin can", async () => {
    const o = await acme();
    const [{ id }] = o.ashaOrg.projects();
    await o.ashaOrg.addProject("App");
    await expect(o.benOrg.deleteProject(id)).rejects.toThrow("Only an owner or an admin");
    await o.ashaOrg.deleteProject(id);
    await o.ashaOrg.deleteProject(id);
    const names = (org: Org) => org.projects().map((p) => p.name);
    // Also with new keys, and for somebody who comes later.
    await o.ashaOrg.remove([o.ben.pubkey]);
    await o.caraPcOrg.sync();
    const { org: later } = await another(o);
    for (const org of [o.ashaOrg, o.caraPcOrg, later]) {
      expect(names(org)).toEqual(["App"]);
      expect(org.roster.isDeleted(id)).toBe(true);
    }
  });
});
