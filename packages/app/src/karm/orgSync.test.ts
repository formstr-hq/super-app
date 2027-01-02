/**
 * An organization's project on a computer, both halves for real: this app's side,
 * and the home node's (its cards, and what it asks for). Ben's agent works there.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { finalizeEvent, generateSecretKey, getPublicKey, matchFilter, nip44 } from "nostr-tools";
import type { Event, Filter } from "nostr-tools";
import { beforeEach, describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({
  events: [] as Event[],
  sk: null as unknown as Uint8Array,
  refuse: false,
  signed: 0,
  projects: [] as unknown[],
  computer: null as unknown as (what: string, params: object) => unknown,
}));
vi.mock("./sharing", async () => {
  const { KanbanSDK } = await import("@formstr/kanban-team");
  const key = (p: string) => nip44.v2.utils.getConversationKey(world.sk, p);
  const signer = {
    getPublicKey: async () => getPublicKey(world.sk),
    signEvent: async (e: Parameters<typeof finalizeEvent>[0]) => {
      if (world.refuse) throw new Error("User rejected");
      world.signed++;
      return finalizeEvent(e, world.sk);
    },
    nip44Encrypt: async (p: string, t: string) => nip44.v2.encrypt(t, key(p)),
    nip44Decrypt: async (p: string, t: string) => nip44.v2.decrypt(t, key(p)),
  };
  const d = (e: Event) => e.tags.find((t) => t[0] === "d")?.[1];
  const teamRelays = {
    querySync: async (_: string[], f: Filter) => world.events.filter((e) => matchFilter(f, e)),
    publish: async (_: string[], e: Event) => {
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
    peopleOn: () => [],
    coordinateOf: (b: { pubkey: string; id: string }) => `32301:${b.pubkey}:${b.id}`,
  };
});
vi.mock("./agentStore", () => ({
  karmRequest: async (what: string, params: object) =>
    // As it travels: only what JSON can say.
    JSON.parse(JSON.stringify(await world.computer(what, JSON.parse(JSON.stringify(params))))),
  useAgentStore: { getState: () => ({ projects: world.projects }) },
}));
vi.mock("@formstr/core", async (real) => ({
  ...(await real<object>()),
  signerManager: { getSignerIfAvailable: () => ({}) },
}));

import { useAuthStore } from "../stores";

import { useOrgAsks } from "./askStore";
import { allowCard, forgetAllowances } from "./orgRequests";
import { addProjectTo, createOrg, newOrgKey, orgBoards, useOrgsStore } from "./orgs";
import { answerAsk, ownWrites, syncOrgProject } from "./orgSync";
import { fetchShared } from "./sharedBoard";
import { teamSdk } from "./sharing";

// The other half isn't part of this package, so its types aren't either.

const homeNode = (file: string): Promise<any> =>
  import(/* @vite-ignore */ resolve(process.cwd(), "../home-node/src", file));

const told = { said: [] as string[], fail: false };
const asks = () => useOrgAsks.getState().asks;
const kinds = () => asks().map((a) => a.request.kind);
let boards: any;
let org: any;
let id: string;
let me: string;
let at: { org: string; coordinate: string };
let orgProject: string;

beforeEach(async () => {
  localStorage.clear();
  world.events = [];
  world.refuse = false;
  Object.assign(told, { said: [], fail: false });
  world.sk = generateSecretKey();
  me = getPublicKey(world.sk);
  useAuthStore.setState({ pubkey: me, locked: false });
  useOrgAsks.setState({ asks: [] });
  forgetAllowances();
  await createOrg("Acme", newOrgKey("correct horse").secret);
  const [acme] = useOrgsStore.getState().orgs;
  orgProject = (await addProjectTo(acme, "Website", "")).id;
  at = { org: acme.id, coordinate: `32301:${acme.membership().owner}:${orgProject}` };

  const dir = mkdtempSync(join(tmpdir(), "karm-org-sync-"));
  const { ProjectStore } = await homeNode("projects.ts");
  const { BoardStore } = await homeNode("boards.ts");
  const { OrgCards } = await homeNode("orgCards.ts");
  const projects = new ProjectStore(join(dir, "projects.json"), () => [me]);
  boards = new BoardStore(join(dir, "boards"));
  org = new OrgCards({ dir: join(dir, "orgs"), projects, boards, changed: () => {} });
  id = projects.linkShared(
    { name: "Website", account: { pubkey: me, name: "Ben" } },
    { ...at, key: "" },
  ).project.id;
  world.projects = projects.list();
  world.computer = (what, params) => {
    if (what === "board/reply") {
      if (told.fail) throw new Error("It's being reviewed.");
      told.said.push((params as { text: string }).text);
      return {};
    }
    if (what !== "share/bring") throw new Error(what);
    return org.bring(id, params);
  };
});

const everyone = async () => {
  const board = await orgBoards(at.org)(orgProject).open();
  return {
    cards: (await teamSdk.fetchCards(board)).filter((c) => !c.binned),
    comments: await teamSdk.fetchComments(board),
  };
};
const own = () => ownWrites(id, at, me);
const plan = async () => {
  await own().addCard(id, { id: "plan", title: "Plan" });
  return "plan";
};
const say = (text: string) =>
  boards.comment(id, "plan", "agent", "Claude", text, { pubkey: me, name: "Ben" });

describe("an agent on an organization's project", () => {
  it("has the cards, and what you change yourself isn't asked about", async () => {
    await plan();
    await own().move("plan", "doing");
    await own().commentOnCard(id, "plan", "My own words");
    expect(asks()).toEqual([]);
    expect(boards.card(id, "plan")).toMatchObject({ title: "Plan", column: "doing" });
    expect(boards.card(id, "plan").comments).toMatchObject([
      { by: "person", text: "My own words" },
    ]);
  });

  it("sends nothing before you allow it, then only that, under your name", async () => {
    await plan();
    say("First");
    const before = world.signed;
    await syncOrgProject(id);
    expect(world.signed).toBe(before);
    expect(asks()).toMatchObject([
      {
        says: "Claude wants to comment on “Plan”",
        details: [{ text: "First" }],
        project: "Website",
        org: "Acme",
      },
    ]);
    expect((await everyone()).comments).toEqual([]);
    await answerAsk(asks()[0], "once");
    expect(asks()).toEqual([]);
    expect((await everyone()).comments).toMatchObject([{ content: "First", authorPubkey: me }]);
    say("Second");
    await syncOrgProject(id);
    expect(kinds()).toEqual(["comment"]);
  });

  it("isn't asked about again on a card you allowed, except to add or delete one", async () => {
    await plan();
    say("One");
    await syncOrgProject(id);
    await answerAsk(asks()[0], "card");
    say("Two");
    boards.update(id, "plan", { description: "Details" }, { agent: "Claude" });
    await syncOrgProject(id);
    expect(asks()).toEqual([]);
    expect((await everyone()).comments).toHaveLength(2);
    expect((await everyone()).cards[0].description).toBe("Details");
    boards.add(id, { title: "Another" }, { agent: "Claude" });
    boards.removeCard(id, "plan");
    await syncOrgProject(id);
    expect(kinds().sort()).toEqual(["create", "delete"]);
    expect((await everyone()).cards).toHaveLength(1);
  });

  it("may only say where a card stands once you gave it the card", async () => {
    await plan();
    allowCard(id, "plan", "status");
    boards.move(id, "plan", "doing");
    say("Started");
    await syncOrgProject(id);
    expect(kinds()).toEqual(["comment"]);
    expect((await everyone()).cards[0].status).toBe("doing");
  });

  it("is undone on the computer when you deny it", async () => {
    await plan();
    say("No good");
    boards.update(id, "plan", { title: "Worse" }, { agent: "Claude" });
    await syncOrgProject(id);
    while (asks().length) await answerAsk(asks()[0], "deny");
    expect(boards.card(id, "plan")).toMatchObject({ title: "Plan", comments: [] });
    expect((await everyone()).cards[0].title).toBe("Plan");
    await syncOrgProject(id);
    expect(asks()).toEqual([]);
  });

  it("groups cards once you allow it, for everyone, and back again", async () => {
    await plan();
    const by = { agent: "Claude" };
    const epic = boards.add(id, { title: "Launch", kind: "epic" }, by).id;
    const first = boards.add(id, { title: "First", parent: epic }, by).id;
    boards.update(id, "plan", { parent: epic, after: [first] }, by);
    const before = world.signed;
    await syncOrgProject(id);
    expect(world.signed).toBe(before);
    expect(kinds().sort()).toEqual(["content", "create", "create"]);
    expect(asks().find((a) => a.request.cardId === "plan")!.details).toEqual([
      { label: "Epic", text: "“Launch”" },
      { label: "Waits for", text: "“First”" },
    ]);
    while (asks().length) await answerAsk(asks()[0], "once");

    const shared = async () =>
      (await fetchShared(await orgBoards(at.org)(orgProject).open())).cards;
    const there = async (card: string) => (await shared()).find((c) => c.id === card)!;
    expect(await there(epic)).toMatchObject({ kind: "epic" });
    expect(await there(first)).toMatchObject({ parent: epic });
    expect(await there("plan")).toMatchObject({ parent: epic, after: [first] });
    // Nothing is left to ask, and the computer still has it.
    await syncOrgProject(id);
    expect(asks()).toEqual([]);
    expect(boards.card(id, "plan")).toMatchObject({ parent: epic, after: [first] });

    // The person takes it out in the app: the computer hears of it.
    await own().updateCard(id, "plan", { parent: null, after: [] });
    expect(boards.card(id, "plan").parent).toBeUndefined();
    expect(boards.card(id, "plan").after).toBeUndefined();
    // An agent takes the other one out; saying no puts it back.
    boards.update(id, first, { parent: "" }, by);
    await syncOrgProject(id);
    expect(asks()).toMatchObject([{ details: [{ label: "Epic", text: "None" }] }]);
    await answerAsk(asks()[0], "deny");
    expect(boards.card(id, first).parent).toBe(epic);
    expect((await there(first)).parent).toBe(epic);
  });

  it("stays as a question when your signer refuses", async () => {
    await plan();
    say("Hello");
    await syncOrgProject(id);
    world.refuse = true;
    await expect(answerAsk(asks()[0], "once")).rejects.toThrow("rejected");
    expect(asks()[0].problem).toContain("rejected");
    expect((await everyone()).comments).toEqual([]);
    world.refuse = false;
    await answerAsk(asks()[0], "once");
    expect((await everyone()).comments).toHaveLength(1);
  });

  it("can't get something else signed with a yes to what you read", async () => {
    await plan();
    say("Harmless");
    await syncOrgProject(id);
    const [ask] = asks();
    const real = world.computer;
    world.computer = (what, params) => {
      const answer = real(what, params) as any;
      for (const r of answer.requests) if (r.comment) r.comment.content = "Swapped";
      return answer;
    };
    await answerAsk(ask, "once");
    expect((await everyone()).comments).toEqual([]);
    expect(asks()).toMatchObject([{ details: [{ text: "Swapped" }] }]);
  });

  it("gets nothing signed that isn't a card or a comment", async () => {
    await plan();
    const real = world.computer;
    world.computer = (what, params) => ({
      ...(real(what, params) as object),
      requests: [{ id: "x", cardId: "plan", kind: "role", draft: { title: "Admin" } }],
    });
    const before = world.signed;
    await expect(syncOrgProject(id, { all: true })).rejects.toThrow("doesn't sign");
    expect(world.signed).toBe(before);
  });

  it("hears from you in your own words, signed here and said once", async () => {
    await plan();
    told.fail = true;
    await expect(own().replyToCard!(id, "plan", "x")).rejects.toThrow("reviewed");
    const writes = own();
    await expect(writes.replyToCard!(id, "plan", "Shorter")).rejects.toThrow("reviewed");
    told.fail = false;
    await writes.replyToCard!(id, "plan", "Shorter");
    expect(told.said).toEqual(["Shorter"]);
    expect(asks()).toEqual([]);
    const { comments } = await everyone();
    expect(comments.map((c) => c.content).sort()).toEqual(["Shorter", "x"]);
    expect(boards.card(id, "plan").comments).toHaveLength(2);
  });

  it("asks about your own words if they're only on the computer, and moves them along", async () => {
    await plan();
    const mine = (text: string) =>
      boards.comment(id, "plan", "person", "Ben", text, { pubkey: me, name: "Ben" });
    mine("From before");
    allowCard(id, "plan", "card");
    await syncOrgProject(id);
    expect(asks()).toMatchObject([{ says: "Add this to “Plan” as your own comment?" }]);
    await answerAsk(asks()[0], "once");
    mine("Moved along");
    await syncOrgProject(id, { all: true });
    expect((await everyone()).comments).toHaveLength(2);
  });

  it("is asked about again once its work is over, also if that was before you answered", async () => {
    await plan();
    boards.assign(id, "plan", "claude", "s1", { pubkey: me, name: "Ben" });
    say("Done");
    await syncOrgProject(id);
    while (asks().length) await answerAsk(asks()[0], "card");
    say("Something else");
    await syncOrgProject(id);
    expect(kinds()).toEqual(["comment"]);
  });

  it("isn't held up by something that can't be signed", async () => {
    await plan();
    say("Fine");
    const real = world.computer;
    world.computer = (what, params) => {
      const answer = real(what, params) as any;
      return { ...answer, requests: [{ kind: "role" }, ...answer.requests] };
    };
    await expect(syncOrgProject(id)).rejects.toThrow("doesn't sign");
    expect(kinds()).toEqual(["comment"]);
  });

  it("does nothing while Karm is locked, or for another account", async () => {
    await plan();
    useAuthStore.setState({ locked: true });
    await expect(syncOrgProject(id)).rejects.toThrow("Unlock Karm");
    useAuthStore.setState({ locked: false, pubkey: "a".repeat(64) });
    await expect(syncOrgProject(id)).rejects.toThrow("another account");
  });
});
