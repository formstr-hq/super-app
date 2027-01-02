import {
  finalizeEvent,
  generateSecretKey,
  getPublicKey,
  matchFilter,
  nip44,
  type Event,
  type Filter,
} from "nostr-tools";
import { beforeEach, describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({
  events: [] as Event[],
  sk: null as unknown as ReturnType<typeof generateSecretKey>,
  down: false,
  /** Nothing can be sent from this event on. */
  sends: Infinity,
  /** Kinds the signer was asked to sign. */
  asked: [] as number[],
  refuses: false,
}));

/** One relay for everyone, and whoever is signed in signs. */
vi.mock("./sharing", async () => {
  const { KanbanSDK } = await import("@formstr/kanban-team");
  const key = (p: string) => nip44.v2.utils.getConversationKey(world.sk, p);
  const signer = {
    getPublicKey: async () => getPublicKey(world.sk),
    signEvent: async (e: Parameters<typeof finalizeEvent>[0]) => {
      world.asked.push(e.kind);
      if (world.refuses) throw new Error("Refused");
      return finalizeEvent(e, world.sk);
    },
    nip44Encrypt: async (p: string, t: string) => nip44.v2.encrypt(t, key(p)),
    nip44Decrypt: async (p: string, t: string) => nip44.v2.decrypt(t, key(p)),
  };
  const d = (e: Event) => e.tags.find((t) => t[0] === "d")?.[1];
  const teamRelays = {
    querySync: async (_: string[], f: Filter) => {
      if (world.down) throw new Error("Can't reach any of the relays right now.");
      return world.events.filter((e) => matchFilter(f, e));
    },
    publish: async (_: string[], e: Event) => {
      if (world.down || world.sends-- <= 0) throw new Error("No relay accepted the change");
      if (e.kind >= 30000)
        world.events = world.events.filter(
          (x) => x.kind !== e.kind || x.pubkey !== e.pubkey || d(x) !== d(e),
        );
      world.events.push(e);
    },
    subscribe: () => ({ unsub() {} }),
    wake: () => {},
  };
  const teamSdk = new KanbanSDK({ signer, relays: ["wss://r"], runtime: teamRelays as never });
  return {
    signer,
    teamRelays,
    teamSdk,
    NotOnProjectError: class extends Error {},
    meIn: signer.getPublicKey,
    setAccount: async () => {},
    openShared: async ({ shared }: { shared: { coordinate: string; key: string } }) => ({
      board: await teamSdk.openTeam(shared.coordinate, shared.key),
    }),
    coordinateOf: (b: { pubkey: string; id: string }) => `32301:${b.pubkey}:${b.id}`,
    attachProject: async (_: unknown, _link: unknown, connect: (id: string) => Promise<void>) => {
      await connect("local");
      return "local";
    },
  };
});
vi.mock("./agentStore", () => ({
  karmRequest: vi.fn(),
  useAgentStore: { getState: () => ({ projects: [] }) },
}));
vi.mock("@formstr/core", async (real) => ({
  ...(await real<object>()),
  signerManager: { getSignerIfAvailable: () => ({}) },
}));

import { useAuthStore } from "../stores";

import { karmRequest } from "./agentStore";
import {
  addProjectTo,
  attachOrgProject,
  chooseOrg,
  createOrg,
  declineOrg,
  deleteOrgProject,
  inviteTo,
  joinOrg,
  leaveOrg,
  letComputerIn,
  loadOrgs,
  makeAdmin,
  movedTo,
  moveProject,
  removeBot,
  newOrgKey,
  orgBoards,
  PERSONAL,
  removeMember,
  roleIn,
  useOrgsStore,
} from "./orgs";
import type { Project } from "./projects";
import { fetchShared } from "./sharedBoard";
import { teamSdk } from "./sharing";

const person = () => {
  const sk = generateSecretKey();
  return { sk, pubkey: getPublicKey(sk) };
};
type Person = ReturnType<typeof person>;
const state = () => useOrgsStore.getState();
/** Someone opens Karm, on a new device unless it's theirs already. */
async function as(who: Person, device: "new" | "same" = "same") {
  world.sk = who.sk;
  useAuthStore.setState({ pubkey: who.pubkey, locked: false });
  if (device === "new")
    for (const k of Object.keys(localStorage))
      if (k.includes(who.pubkey)) localStorage.removeItem(k);
  useOrgsStore.setState({ account: null });
  await loadOrgs(who.pubkey);
  return state().orgs[0];
}

let asha: Person;
let ben: Person;
let key: string;
beforeEach(async () => {
  world.events = [];
  world.down = false;
  world.sends = Infinity;
  world.refuses = false;
  localStorage.clear();
  chooseOrg(PERSONAL);
  asha = person();
  ben = person();
  await as(asha);
  const made = newOrgKey("correct horse");
  key = made.locked;
  await createOrg("Acme", made.secret);
});
const join = async (who: Person) => {
  await inviteTo(state().orgs[0], who.pubkey);
  await as(who);
  await joinOrg(state().invitations[0]);
};

describe("organizations in the app", () => {
  it("makes one, opens it, and is there on another device", async () => {
    expect(state().chosen).toBe(state().orgs[0].id);
    expect(roleIn(state().orgs[0], asha.pubkey).role).toBe("admin");
    await addProjectTo(state().orgs[0], "Website", "Live");
    const elsewhere = await as(asha, "new");
    expect(elsewhere.projects().map((p) => p.name)).toEqual(["Website"]);
    // Still able to change things there.
    await addProjectTo(elsewhere, "App", "");
    expect(elsewhere.projects()).toHaveLength(2);
  });

  it("keeps neither the organization's key nor any other key readable on the device", async () => {
    const kept = JSON.stringify({ ...localStorage });
    expect(kept).not.toContain(key);
    expect(kept).not.toContain(state().orgs[0].membership().root);
  });

  it("invites, joins, and removes again", async () => {
    await join(ben);
    expect(state().orgs[0].name).toBe("Acme");
    expect(state().invitations).toEqual([]);
    const org = await as(asha);
    expect(org.members().map((m) => m.pubkey)).toContain(ben.pubkey);
    await removeMember(org, ben.pubkey);
    await as(ben);
    expect(state().orgs).toEqual([]);
    expect(state().removedFrom).toEqual(["Acme"]);
    expect(state().chosen).toBe(PERSONAL);
    // Told once, not every time it's opened.
    await as(ben);
    expect(state().removedFrom).toEqual([]);
    // Inviting somebody who was removed lets them back in.
    await inviteTo(await as(asha), ben.pubkey);
    await as(ben);
    await joinOrg(state().invitations[0]);
    expect(state().orgs).toHaveLength(1);
  });

  it("doesn't show a declined invitation again", async () => {
    await inviteTo(state().orgs[0], ben.pubkey);
    await as(ben);
    declineOrg(state().invitations[0]);
    await as(ben);
    expect(state().invitations).toEqual([]);
  });

  it("leaves, on every device", async () => {
    await join(ben);
    await leaveOrg(state().orgs[0]);
    expect(state().chosen).toBe(PERSONAL);
    expect(state().removedFrom).toEqual([]);
    await as(ben, "new");
    expect(state().orgs).toEqual([]);
  });

  it("only makes someone an admin with the organization's key and its passphrase", async () => {
    await join(ben);
    const org = await as(asha);
    await expect(makeAdmin(org, ben.pubkey, key, "wrong")).rejects.toThrow("don’t belong together");
    // A typo isn't a problem with the organization.
    expect(state().behind).toEqual({});
    await makeAdmin(org, ben.pubkey, key, "correct horse");
    expect(roleIn(org, ben.pubkey).role).toBe("admin");
    await addProjectTo(await as(ben), "By Ben", "");
  });

  it("opens a project's board, with cards and columns everyone sees", async () => {
    const { id } = await addProjectTo(state().orgs[0], "Website", "Live");
    const source = orgBoards(state().orgs[0].id)(id);
    const board = await source.open();
    await teamSdk.createCard(board, { title: "Card", description: "", status: "todo" } as never);
    const columns = board.columns.map((c) => ({ id: c.id, name: c.name }));
    await source.changeColumns(board, [{ id: "ideas", name: "Ideas" }, ...columns], columns);
    await join(ben);
    const his = await orgBoards(state().orgs[0].id)(id).open();
    expect(his.columns.map((c) => c.name)).toEqual(["Ideas", "To do", "Doing", "Review", "Done"]);
    expect((await teamSdk.fetchCards(his)).map((c) => c.title)).toEqual(["Card"]);
  });

  it("gives a computer the cards of a project, and doesn't let it in", async () => {
    const calls: [string, unknown][] = [];
    vi.mocked(karmRequest).mockImplementation(async (what: string, params) => {
      calls.push([what, params]);
      if (what === "share/bot")
        throw new Error("This computer's Karm doesn't know how to do that.");
      return {};
    });
    const { id } = await addProjectTo(state().orgs[0], "Website", "Live");
    await join(ben);
    const org = state().orgs[0];
    const before = org.members();
    const sent = world.events.length;
    expect(await attachOrgProject(org.id, await orgBoards(org.id)(id).open())).toBe("local");
    // This computer's Karm can't have bots: the app goes on asking.
    expect(calls.map(([what]) => what)).toEqual(["share/bring", "share/bot"]);
    expect(calls[0][1]).toMatchObject({ projectId: "local", account: ben.pubkey, cards: [] });
    expect(JSON.stringify(calls)).not.toMatch(/nsec|viewKey/);
    await org.sync();
    expect(org.members()).toEqual(before);
    expect(world.events).toHaveLength(sent);
  });

  it("lets the account's bot in with the project, and an admin's app leaves it there", async () => {
    const computer = person();
    vi.mocked(karmRequest).mockImplementation(async (what: string) => {
      if (what === "share/bot") return { pubkey: computer.pubkey, name: "laptop" };
      if (what !== "share/bot-start") return {};
      // The computer comes in with its own key, and the app goes on as Ben.
      await as(computer);
      await joinOrg(state().invitations[0]);
      await as(ben);
      return {};
    });
    const { id } = await addProjectTo(state().orgs[0], "Website", "Live");
    await join(ben);
    const { id: orgId } = state().orgs[0];
    await attachOrgProject(orgId, await orgBoards(orgId)(id).open());
    const random = vi.spyOn(Math, "random").mockReturnValue(0);
    const org = await as(asha);
    const bots = () => org.members().filter((m) => m.bot);
    expect(bots()).toEqual([
      { pubkey: computer.pubkey, computerOf: ben.pubkey, computerName: "laptop", bot: true },
    ]);
    // Longer than it takes to tidy up what doesn't belong.
    await new Promise((r) => setTimeout(r, 2500));
    random.mockRestore();
    await org.sync();
    expect(bots()).toHaveLength(1);
    await removeBot(org, bots()[0]);
    expect(bots()).toEqual([]);
    expect(org.removedBots()).toHaveLength(1);
  }, 30_000);

  it("lets the account's computer into an organization without a project", async () => {
    const computer = person();
    const calls: [string, unknown][] = [];
    vi.mocked(karmRequest).mockImplementation(async (what: string, params) => {
      calls.push([what, params]);
      if (what === "share/org-bot") return { pubkey: computer.pubkey, name: "laptop" };
      if (what !== "share/org-bot-start") return {};
      await as(computer);
      await joinOrg(state().invitations[0]);
      await as(ben);
      return { projects: [] };
    });
    await join(ben);
    const org = state().orgs[0];
    await letComputerIn(org);
    expect(calls.map(([what]) => what)).toEqual(["share/org-bot", "share/org-bot-start"]);
    expect(calls[0][1]).toEqual({ org: org.id, account: ben.pubkey });
    const ashaOrg = await as(asha);
    await ashaOrg.sync();
    expect(ashaOrg.members().find((m) => m.pubkey === computer.pubkey)).toMatchObject({
      bot: true,
      computerOf: ben.pubkey,
      computerName: "laptop",
    });
  }, 30_000);

  it("takes out computers that came in as members before, and keeps their cards", async () => {
    const computer = person();
    const { id } = await addProjectTo(state().orgs[0], "Website", "Live");
    await join(ben);
    await state().orgs[0].inviteComputer(computer.pubkey, "laptop");
    await as(computer);
    await joinOrg(state().invitations[0]);
    const card = { title: "By Ben's agent", description: "", status: "todo" };
    await teamSdk.createCard(await orgBoards(state().orgs[0].id)(id).open(), card);

    const random = vi.spyOn(Math, "random").mockReturnValue(0);
    const org = await as(asha);
    expect(org.members().some((m) => m.computerOf)).toBe(true);
    await vi.waitFor(() => expect(org.members().some((m) => m.computerOf)).toBe(false), 15_000);
    random.mockRestore();
    const { raw } = await fetchShared(await orgBoards(org.id)(id).open(), teamSdk);
    expect(raw.map((c) => [c.title, c.authorPubkey])).toEqual([[card.title, ben.pubkey]]);
    await as(computer);
    expect(state().orgs).toEqual([]);
    expect((await as(ben)).projects()).toHaveLength(1);
  }, 30_000);

  it("asks an admin who refuses to take out a computer once, not every minute, and signs no comments", async () => {
    const computer = person();
    const { id } = await addProjectTo(state().orgs[0], "Website", "Live");
    await join(ben);
    await state().orgs[0].inviteComputer(computer.pubkey, "laptop");
    await as(computer);
    await joinOrg(state().invitations[0]);
    const board = await orgBoards(state().orgs[0].id)(id).open();
    const card = await teamSdk.createCard(board, { title: "T", description: "", status: "todo" });
    for (const content of ["One", "Two"]) await teamSdk.createComment(board, card.id, { content });

    const random = vi.spyOn(Math, "random").mockReturnValue(0);
    const wait = () => new Promise((r) => setTimeout(r, 2500));
    world.refuses = true;
    world.asked = [];
    await as(asha);
    await wait();
    expect(world.asked).toHaveLength(1);
    await loadOrgs(asha.pubkey);
    await wait();
    expect(world.asked).toHaveLength(1);

    // An hour later.
    world.refuses = false;
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now + 3_700_000);
    const [org] = state().orgs;
    await loadOrgs(asha.pubkey);
    await vi.waitFor(() => expect(org.members().some((m) => m.computerOf)).toBe(false), 10_000);
    clock.mockRestore();
    random.mockRestore();
    expect(world.asked).not.toContain(32302);
    expect(world.asked).not.toContain(32304);
    const { cards, comments } = await fetchShared(await orgBoards(org.id)(id).open(), teamSdk);
    expect(cards.map((c) => c.author?.account?.pubkey)).toEqual([ben.pubkey]);
    expect(comments.map((c) => c.content).sort()).toEqual(["One", "Two"]);
  }, 40_000);

  it("goes on soon when it was the connection that failed, not the signer", async () => {
    const computer = person();
    await addProjectTo(state().orgs[0], "Website", "Live");
    await join(ben);
    await state().orgs[0].inviteComputer(computer.pubkey, "laptop");
    await as(computer);
    await joinOrg(state().invitations[0]);
    const random = vi.spyOn(Math, "random").mockReturnValue(0);
    const wait = () => new Promise((r) => setTimeout(r, 2500));
    await as(asha);
    world.sends = 0;
    await wait();
    const [org] = state().orgs;
    expect(org.members().some((m) => m.computerOf)).toBe(true);
    world.sends = Infinity;
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now + 310_000);
    await loadOrgs(asha.pubkey);
    await vi.waitFor(() => expect(org.members().some((m) => m.computerOf)).toBe(false), 10_000);
    clock.mockRestore();
    random.mockRestore();
  }, 30_000);

  it("never leaves an organization nobody can manage when making it stops halfway", async () => {
    let made = false;
    for (let sends = 0; !made; sends++) {
      await as(person());
      world.sends = sends;
      made = await createOrg("Half", generateSecretKey()).then(
        () => true,
        () => false,
      );
      world.sends = Infinity;
      const pubkey = state().account!;
      useOrgsStore.setState({ account: null });
      await loadOrgs(pubkey);
      for (const org of state().orgs)
        expect([sends, roleIn(org, pubkey).role]).toEqual([sends, "admin"]);
    }
  });

  it("doesn't show a used invitation again after leaving, or being removed", async () => {
    await join(ben);
    await leaveOrg(state().orgs[0]);
    for (const device of ["same", "new"] as const) {
      await as(ben, device);
      expect([device, state().invitations]).toEqual([device, []]);
    }
    // Invitations are dated in whole seconds.
    await new Promise((r) => setTimeout(r, 1000));
    await inviteTo(await as(asha), ben.pubkey);
    await as(ben);
    await joinOrg(state().invitations[0]);
    await removeMember(await as(asha), ben.pubkey);
    for (const device of ["same", "same", "new"] as const) {
      await as(ben, device);
      expect([device, state().invitations]).toEqual([device, []]);
    }
  });

  it("shows a new invitation, also one sent before the old membership was seen to end", async () => {
    await join(ben);
    await removeMember(await as(asha), ben.pubkey);
    await inviteTo(state().orgs[0], ben.pubkey);
    await as(ben);
    expect(state().removedFrom).toEqual(["Acme"]);
    expect(state().invitations).toHaveLength(1);
    await joinOrg(state().invitations[0]);
    expect(state().orgs).toHaveLength(1);
  });

  it("leaves groups made by other Concord apps to those apps", async () => {
    const { signer, teamRelays } = await import("./sharing");
    const { Org, OrgList } = await import("@formstr/concord");
    const net = {
      query: (f: Filter) => teamRelays.querySync([], f),
      publish: (e: Event) => teamRelays.publish([], e),
    };
    const chat = await Org.create("Chat", signer, net, ["wss://r"]);
    const raw = chat as unknown as { edit(vsk: number, id: string, c: unknown): Promise<void> };
    await raw.edit(0, chat.id, { name: "Chat", relays: ["wss://r"] });
    await chat.invite(ben.pubkey);
    await as(ben);
    expect(state().invitations).toEqual([]);
    // Joined in the other app, which uses the same list.
    await new OrgList(signer, net).save(chat.membership(), true);
    for (const device of ["same", "new"] as const) {
      await as(ben, device);
      expect(state().orgs.map((o) => o.name)).toEqual([]);
    }
    expect((await new OrgList(signer, net).load()).orgs).toHaveLength(1);
  });

  it("keeps an organization's keys when the account's list can't be found", async () => {
    world.events = world.events.filter((e) => e.kind !== 33302);
    for (let i = 0; i < 2; i++) {
      await as(asha);
      expect(state().orgs.map((o) => o.name)).toEqual(["Acme"]);
    }
  });

  it("keeps showing organizations when no relay can be reached", async () => {
    world.down = true;
    await as(asha);
    expect(state().orgs.map((o) => o.name)).toEqual(["Acme"]);
    expect(state().problem).toMatch(/reach/);
    expect(state().chosen).not.toBe(PERSONAL);
  });
});

describe("moving a project into an organization", () => {
  const asked = () => vi.mocked(karmRequest).mock.calls.map(([what]) => what);
  beforeEach(() => {
    vi.mocked(karmRequest).mockReset();
    vi.mocked(karmRequest).mockImplementation(async (what) =>
      what === "share/refresh" ? { waiting: false } : {},
    );
  });
  const local = { id: "p1", name: "Website", goal: "Live" } as Project;
  /** Asha's, with Ben on it and a card and a comment of his. */
  async function sharedWithBen() {
    let board = await teamSdk.createTeamBoard({
      title: "Website",
      columns: [{ id: "todo", name: "To do", order: 0 }],
    });
    board = await teamSdk.changeTeam(board, { add: [{ pubkey: ben.pubkey, role: "participant" }] });
    world.sk = ben.sk;
    const card = await teamSdk.createCard(board, {
      title: "Ben's",
      description: "",
      status: "todo",
    });
    await teamSdk.createComment(board, card.id, { content: "By Ben" });
    world.sk = asha.sk;
    const shared = {
      coordinate: `32301:${board.pubkey}:${board.id}`,
      key: board.team!.firstKey,
      waiting: false,
    };
    return { board, project: { ...local, shared } as Project };
  }

  it("makes the project there, and has the computer switch to it", async () => {
    const [org] = state().orgs;
    await moveProject(local, org);
    const [project] = org.projects();
    expect(project.name).toBe("Website");
    const moved = vi.mocked(karmRequest).mock.calls.find(([what]) => what === "share/move");
    expect(moved).toMatchObject([
      "share/move",
      {
        account: asha.pubkey,
        cards: [],
        projectId: "p1",
        org: org.id,
        coordinate: `32301:${org.membership().owner}:${project.id}`,
        moving: true,
      },
    ]);
    // Nothing the computer gets opens the board.
    expect(JSON.stringify(vi.mocked(karmRequest).mock.calls)).not.toMatch(/nsec|viewKey/);
  });

  it("copies a shared one under everyone's names, and only people from it learn where it went", async () => {
    const { board, project } = await sharedWithBen();
    const before = await teamSdk.fetchCards(board);
    const [org] = state().orgs;
    await moveProject(project, org);
    const there = await orgBoards(org.id)(org.projects()[0].id).open();
    expect((await teamSdk.fetchCards(there)).map((c) => [c.title, c.authorPubkey])).toEqual([
      ["Ben's", ben.pubkey],
    ]);
    expect((await teamSdk.fetchComments(there)).map((c) => [c.content, c.authorPubkey])).toEqual([
      ["By Ben", ben.pubkey],
    ]);
    // The old one is as it was.
    expect(await teamSdk.fetchCards(board)).toEqual(before);

    const { coordinate, key: firstKey } = project.shared as unknown as {
      coordinate: string;
      key: string;
    };
    expect(movedTo([org], coordinate, firstKey)).toMatchObject({ id: org.projects()[0].id });
    expect(movedTo([org], coordinate, "nsec1another")).toBeUndefined();
    expect(JSON.stringify(org.projects()[0].custom)).not.toContain(coordinate);
  });

  it("keeps what belongs together in a shared one", async () => {
    const { board, project } = await sharedWithBen();
    const tags = [
      ["karm-after", "first"],
      ["karm-parent", "epic"],
    ];
    const made = { description: "", status: "todo" };
    await teamSdk.createCard(board, {
      ...made,
      id: "epic",
      title: "E",
      extraTags: [["karm-kind", "epic"]],
    });
    await teamSdk.createCard(board, { ...made, id: "plan", title: "P", extraTags: tags });
    const [org] = state().orgs;
    await moveProject(project, org);
    const there = await teamSdk.fetchCards(await orgBoards(org.id)(org.projects()[0].id).open());
    const kept = (id: string) =>
      there.find((c) => c.id === id)!.rawTags.filter((t) => t[0].startsWith("karm-"));
    expect(kept("epic")).toEqual([["karm-kind", "epic"]]);
    expect(kept("plan").sort()).toEqual(tags);
  });

  it("goes on where it stopped, wherever that was, with one project in the end", async () => {
    const { project } = await sharedWithBen();
    const [org] = state().orgs;
    let stops = 0;
    for (let after = 0; ; after++) {
      world.sends = after;
      const done = await moveProject(project, org).then(
        () => true,
        () => false,
      );
      world.sends = Infinity;
      if (done) break;
      if (++stops > 30) throw new Error("never finishes");
    }
    // The project, its cards, and the word that it moved.
    expect(stops).toBeGreaterThanOrEqual(3);
    expect(org.projects()).toHaveLength(1);
    const there = await orgBoards(org.id)(org.projects()[0].id).open();
    expect(await teamSdk.fetchCards(there)).toHaveLength(1);
    expect(await teamSdk.fetchComments(there)).toHaveLength(1);
  });

  it("doesn't begin with changes unsent, for somebody else's board, or with an older computer", async () => {
    const { project } = await sharedWithBen();
    const [org] = state().orgs;
    vi.mocked(karmRequest).mockResolvedValueOnce({}).mockResolvedValueOnce({ waiting: true });
    await expect(moveProject(project, org)).rejects.toThrow("Not everything is on");
    vi.mocked(karmRequest).mockRejectedValueOnce(new Error("Update it there."));
    await expect(moveProject(local, org)).rejects.toThrow("Update it there");
    const theirs = {
      ...local,
      shared: { coordinate: `32301:${ben.pubkey}:x`, waiting: false },
    } as Project;
    await expect(moveProject(theirs, org)).rejects.toThrow("Only the owner");
    expect(org.projects()).toHaveLength(0);
    expect(asked()).not.toContain("share/move");
  });

  it("doesn't make a second one from another computer, which still has the old board", async () => {
    const { project } = await sharedWithBen();
    const [org] = state().orgs;
    await moveProject(project, org);
    // Another computer's app knows nothing of the first one's.
    for (const k of Object.keys(localStorage))
      if (k.startsWith("karm-moving")) localStorage.removeItem(k);
    await moveProject({ ...project, id: "p2" }, org);
    expect(org.projects()).toHaveLength(1);
    expect(
      vi
        .mocked(karmRequest)
        .mock.calls.filter(([what]) => what === "share/move")
        .at(-1)![1],
    ).toMatchObject({
      projectId: "p2",
      coordinate: expect.stringContaining(org.projects()[0].id),
    });
  });

  it("isn't moved into a second organization from another computer", async () => {
    const { project } = await sharedWithBen();
    const [org] = state().orgs;
    await moveProject(project, org);
    await createOrg("Other", newOrgKey("correct horse").secret);
    const other = state().orgs.find((o) => o.id !== org.id)!;
    await expect(moveProject({ ...project, id: "p2" }, other)).rejects.toThrow("already in Acme");
    expect(other.projects()).toHaveLength(0);
  });

  it("isn't called moved while changes keep arriving on the old board", async () => {
    const { board, project } = await sharedWithBen();
    const [org] = state().orgs;
    const real = teamSdk.fetchComments.bind(teamSdk);
    let n = 0;
    const busy = vi.spyOn(teamSdk, "fetchComments").mockImplementation(async (b, card) => {
      if (b.id === board.id)
        await teamSdk.createCard(board, { title: `New ${n++}`, description: "", status: "todo" });
      return real(b, card);
    });
    await expect(moveProject(project, org)).rejects.toThrow("keeps changing");
    busy.mockRestore();
    const { coordinate, key } = project.shared as unknown as { coordinate: string; key: string };
    expect(movedTo([org], coordinate, key)).toBeUndefined();
    await moveProject(project, org);
    const there = await orgBoards(org.id)(org.projects()[0].id).open();
    expect(await teamSdk.fetchCards(there)).toHaveLength(n + 1);
  });

  it("says a project was deleted to who has it open", async () => {
    const [org] = state().orgs;
    const { id } = await addProjectTo(org, "Website", "");
    const open = orgBoards(org.id)(id);
    await open.open();
    await deleteOrgProject(org, id);
    await expect(open.open()).rejects.toThrow("This project was deleted");
  });
});
