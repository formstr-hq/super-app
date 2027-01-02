/**
 * Agents on an organization's projects: two people, each with an app (their own
 * key) and a computer (a home node, without any), over a real relay connection.
 * The app here allows everything; what it asks is in the app's own tests.
 */
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Org, RemovedError, type Relays } from "@formstr/concord";
import { boardOf, copyBoard, readBoard } from "@formstr/concord/board";
import { KanbanSDK, LocalSigner } from "@formstr/kanban-sdk";
import { SimplePool, type Filter } from "nostr-tools";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { BoardStore } from "./boards.js";
import { CardWork } from "./cardWork.js";
import type { OrgRequest } from "./orgCards.js";
import { ProjectStore } from "./projects.js";
import { TeamBoards } from "./teamBoards.js";
import { testRelay } from "./testRelay.js";

let relay: Awaited<ReturnType<typeof testRelay>>;
const open: { stop(): void }[] = [];
/** Closed last, once nothing is being read over them any more. */
const connections: (() => Promise<void>)[] = [];
beforeEach(async () => void (relay = await testRelay()));
afterEach(async () => {
  for (const it of open.splice(0)) it.stop();
  await Promise.all(connections.splice(0).map((close) => close()));
  await relay.stop();
});

const until = async (what: () => unknown) => {
  const end = Date.now() + 10_000;
  while (!(await what())) {
    if (Date.now() > end) throw new Error(`never happened: ${what}`);
    await new Promise((r) => setTimeout(r, 40));
  }
};

async function person(name: string) {
  const signer = new LocalSigner();
  const pubkey = await signer.getPublicKey();
  const pool = new SimplePool();
  const net: Relays = {
    query: (f: Filter) => pool.querySync([relay.url], f),
    publish: async (e) => void (await Promise.all(pool.publish([relay.url], e))),
  };
  const sdk = new KanbanSDK({ signer, relays: [relay.url] });
  connections.push(async () => {
    await me.syncing;
    sdk.dispose();
    pool.close([relay.url]);
  });

  const dir = mkdtempSync(join(tmpdir(), "karm-org-agents-"));
  const projects = new ProjectStore(join(dir, "projects.json"), () => [pubkey]);
  const boards = new BoardStore(join(dir, "boards"));
  const start = () => {
    const team = new TeamBoards({
      dir: join(dir, "shared"),
      projects,
      boards,
      relays: [relay.url],
      changed: () => me.soon(),
      askApp: () => me.sync(),
    });
    open.push(team);
    return team;
  };
  const me = {
    name,
    signer,
    pubkey,
    net,
    sdk,
    dir,
    projects,
    boards,
    id: "",
    org: undefined as Org | undefined,
    team: undefined as unknown as TeamBoards,
    start,
    /** The project's cards, as the app reads and hands them over. */
    async cards(id: string) {
      const org = me.org!;
      try {
        await org.sync();
      } catch (e) {
        if (e instanceof RemovedError) return { account: pubkey, removed: true };
        throw e;
      }
      const project = org.projects().find((p) => p.id === id);
      if (!project) return { account: pubkey, deleted: true };
      const board = boardOf(org, project);
      const { cards, comments } = await readBoard(sdk, board);
      return { account: pubkey, grouping: true, board, cards, comments };
    },
    async syncNow() {
      const shared = projects.list().find((p) => p.id === me.id)?.shared;
      if (!me.org || !shared?.org) return;
      let sent: string[] = [];
      for (let round = 0; round < 5; round++) {
        const now = await me.cards(shared.coordinate.split(":")[2]);
        const { requests } = (await me.team.request("_karm/share/bring", {
          projectId: me.id,
          sent,
          ...now,
        })) as { requests: OrgRequest[] };
        if (!requests.length || !now.board) return;
        sent = requests.map((r) => r.id);
        const raw = new Map(now.cards.map((c) => [c.id, c]));
        for (const { cardId, kind, draft, comment } of requests)
          if (comment) await sdk.createComment(now.board, cardId, comment);
          else if (kind === "create")
            await sdk.createCard(now.board, { ...draft, id: cardId } as never);
          else if (kind === "delete") await sdk.binCard(now.board, raw.get(cardId)!);
          else raw.set(cardId, await sdk.updateCard(now.board, raw.get(cardId)!, draft!));
      }
    },
    syncing: Promise.resolve() as Promise<unknown>,
    sync(): Promise<void> {
      const done = me.syncing.then(() => me.syncNow());
      me.syncing = done.catch(() => {});
      return done;
    },
    soon: () => void me.sync().catch(() => {}),
  };
  me.team = start();
  // The app hears of news by itself; here it looks.
  const look = setInterval(me.soon, 400);
  open.push({ stop: () => clearInterval(look) });
  /** What its agents were started for. */
  const started: string[] = [];
  const busy = new Set<string>();
  const said: string[] = [];
  const cards: CardWork = new CardWork(
    projects,
    boards,
    {
      start: async (_agent, _cwd, projectId) => {
        const sessionId = `s${started.push(projectId)}`;
        busy.add(sessionId);
        cards.grant(projectId, sessionId);
        return { sessionId, agent: "claude" };
      },
      stop: () => {},
      open: async () => {},
      say: (_, blocks) => void said.push(blocks.map((b) => b.text).join("\n")),
      busy: (s) => busy.has(s),
      forOther: () => false,
      isMember: (p, who) => me.team.isMember(p, who),
      agentName: () => "Claude",
      upToDate: (p, card) => me.team.upToDate(p, card),
      boardChanged: () => {},
      projectsChanged: () => {},
    },
    60_000,
    400,
  );
  const give = (title: string): Promise<unknown> => {
    const { id } = boards.get(me.id).cards.find((c) => c.title === title)!;
    return cards.request("_karm/board/give", { projectId: me.id, cardId: id });
  };
  return Object.assign(me, { work: cards, started, busy, said, give });
}
type Person = Awaited<ReturnType<typeof person>>;

const card = (p: Person, title: string) => p.boards.get(p.id).cards.find((c) => c.title === title);
const ask = (p: Person, what: string, params = {}) =>
  p.team.request(`_karm/share/${what}`, { projectId: p.id, ...params }) as Promise<any>;
const join_ = async (p: Person) => {
  const [invitation] = await Org.invitations(p.signer, p.net);
  return Org.join(invitation, p.signer, p.net);
};

/** What the app does to let the person's agents work on a project. */
async function bring(p: Person, org: Org) {
  await org.sync();
  const [project] = org.projects();
  const coordinate = `32301:${org.membership().owner}:${project.id}`;
  const linked = p.projects.linkShared(
    { name: project.name, account: { pubkey: p.pubkey, name: p.name } },
    { coordinate, key: "", org: org.id },
  );
  p.id = linked.project.id;
  p.org = org;
  await p.sync();
}

async function acme() {
  const [key, asha, ben] = [await person("Key"), await person("Asha"), await person("Ben")];
  const byKey = await Org.create("Acme", key.signer, key.net, [relay.url]);
  const admin = await byKey.addAdminRole();
  await byKey.invite(asha.pubkey);
  const ashaOrg = await join_(asha);
  await byKey.giveRoles(asha.pubkey, [admin]);
  await ashaOrg.sync();
  const columns = ["todo", "doing", "review", "done"].map((id, order) => ({ id, name: id, order }));
  await ashaOrg.addProject("Website", { columns });
  await ashaOrg.invite(ben.pubkey);
  const benOrg = await join_(ben);
  await bring(asha, ashaOrg);
  await bring(ben, benOrg);
  return { asha, ben, ashaOrg, benOrg };
}
/** A card both computers know. */
async function both(asha: Person, ben: Person, title: string, assignee?: Person) {
  const { id } = asha.boards.add(asha.id, { title });
  if (assignee) asha.boards.setAssigned(asha.id, id, assignee.pubkey, true);
  await until(
    () => card(ben, title) && (!assignee || card(ben, title)!.assignees?.includes(assignee.pubkey)),
  );
  return id;
}

describe("agents on an organization's project", () => {
  it("work on the same board as everyone, and it goes on after a restart", async () => {
    const { asha, ben } = await acme();
    const id = await both(asha, ben, "Plan", ben);
    expect(ben.team.status(ben.id)).toMatchObject({ org: expect.any(String) });
    // Not the organization's own key: it's nobody to give a card to.
    expect((await ask(ben, "info")).people).toEqual([asha.pubkey, ben.pubkey]);
    await ben.give("Plan");
    await until(() => card(asha, "Plan")?.column === "doing");
    expect(card(asha, "Plan")).toMatchObject({ runFor: { pubkey: ben.pubkey, name: "Ben" } });

    ben.team.stop();
    ben.team = ben.start();
    asha.boards.comment(asha.id, id, "person", "Asha", "Any news?");
    await until(() => card(ben, "Plan")!.comments.some((c) => c.text === "Any news?"));
  }, 30_000);

  it("hear what you tell them, without the computer writing it on the card as you", async () => {
    const { asha, ben } = await acme();
    const id = await both(asha, ben, "Plan", ben);
    await ben.give("Plan");
    await ben.work.request("_karm/board/reply", { projectId: ben.id, cardId: id, text: "Shorter" });
    expect(ben.said.at(-1)).toContain("Shorter");
    expect(card(ben, "Plan")!.comments.filter((c) => c.by === "person")).toEqual([]);
  }, 30_000);

  it("keep the board on this computer when the project is deleted, and say so", async () => {
    const { asha, ben, ashaOrg } = await acme();
    await both(asha, ben, "Plan");
    await ashaOrg.deleteProject(ashaOrg.projects()[0].id);
    await until(() => ben.team.status(ben.id)?.deleted);
    expect(ben.team.status(ben.id)).toMatchObject({ removed: true, waiting: false });
    expect(card(ben, "Plan")).toBeTruthy();
  }, 30_000);

  it("take a card nobody has, so everyone sees whose it is", async () => {
    const { asha, ben } = await acme();
    const id = await both(asha, ben, "Plan");
    const agent = ben.work.agentBoard(ben.id, "claude");
    expect(() => agent.move(id, "doing")).toThrow("isn't assigned to anyone yet");
    agent.comment(id, "Is this still needed?");
    await agent.take(id);
    agent.move(id, "doing");
    await until(() => card(asha, "Plan")?.column === "doing");
    expect(card(asha, "Plan")!.assignees).toEqual([ben.pubkey]);
  }, 30_000);

  it("work on somebody else's card, and leave it where it is", async () => {
    const { asha, ben } = await acme();
    const id = await both(asha, ben, "Budget", asha);
    await ben.give("Budget");
    expect(card(ben, "Budget")).toMatchObject({ column: "todo", assignees: [asha.pubkey] });
    expect(ben.said.at(-1)).toMatch(
      /assigned to .*Asha.*Don't move it, and leave its title and description/,
    );
    const agent = ben.work.agentBoard(ben.id, "claude", "s1");
    expect(() => agent.move(id, "review")).toThrow("only they move it");
    await expect(agent.take(id)).rejects.toThrow("only they move it");
    agent.link(id, "https://formstr.app", "");
    ben.busy.clear();
    ben.work.turnEnded("s1", { stopReason: "end_turn" });
    // Nothing was said about it yet, so Karm does.
    await until(() => card(asha, "Budget")!.comments.some((c) => /is done for now/.test(c.text)));
    expect(card(asha, "Budget")).toMatchObject({ column: "todo", assignees: [asha.pubkey] });
    expect(card(asha, "Budget")!.links).toHaveLength(1);
    // With both their names on it, either's agent may.
    ben.boards.setAssigned(ben.id, id, ben.pubkey, true);
    agent.move(id, "doing");
    expect(card(ben, "Budget")!.column).toBe("doing");
  }, 30_000);

  it("don't take over a card somebody else's agent is working on", async () => {
    const { asha, ben } = await acme();
    await both(asha, ben, "Budget", asha);
    await asha.give("Budget");
    await until(() => card(ben, "Budget")!.column === "doing");
    await expect(ben.give("Budget")).rejects.toThrow("An agent of Asha");
    expect(ben.started).toEqual([]);
  }, 30_000);

  it("don't start on your own card either while somebody else's agent is on it", async () => {
    const { asha, ben } = await acme();
    await both(asha, ben, "Budget", asha);
    await ben.give("Budget");
    await until(() => card(asha, "Budget")!.runFor);
    await expect(asha.give("Budget")).rejects.toThrow("An agent of Ben");
    expect(asha.started).toEqual([]);
    expect(card(ben, "Budget")!.sessionId).toBe("s1");
    // Once it's done, anybody's may.
    ben.busy.clear();
    ben.work.turnEnded("s1", { stopReason: "end_turn" });
    await until(() =>
      asha.give("Budget").then(
        () => true,
        () => false,
      ),
    );
  }, 30_000);

  it("say once that they're done, however long the conversation goes on", async () => {
    const { asha, ben } = await acme();
    await both(asha, ben, "Budget", asha);
    await ben.give("Budget");
    for (let i = 0; i < 3; i++) ben.work.turnEnded("s1", { stopReason: "end_turn" });
    expect(card(ben, "Budget")!.comments).toHaveLength(1);
  }, 30_000);

  it("never both start when two people give the same card at once", async () => {
    const { asha, ben } = await acme();
    for (const n of [1, 2, 3]) {
      const title = `Race ${n}`;
      await both(asha, ben, title);
      const before = asha.started.length + ben.started.length;
      const results = await Promise.allSettled([asha.give(title), ben.give(title)]);
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(asha.started.length + ben.started.length).toBe(before + 1);
      const winner = results[0].status === "fulfilled" ? asha : ben;
      await until(() =>
        [asha, ben].every((p) => card(p, title)!.assignees?.join() === winner.pubkey),
      );
    }
  }, 60_000);

  it("may review somebody else's work, without moving it", async () => {
    const { asha, ben } = await acme();
    const id = await both(asha, ben, "Budget", asha);
    asha.boards.move(asha.id, id, "doing");
    await until(() => card(ben, "Budget")!.column === "doing");
    await ben.work.request("_karm/board/review", { projectId: ben.id, cardId: id });
    ben.work.agentBoard(ben.id, "claude", "s1").comment(id, "Wrong total");
    expect(card(ben, "Budget")).toMatchObject({ column: "doing", assignees: [asha.pubkey] });
    await until(() => card(asha, "Budget")!.comments.some((c) => c.text === "Wrong total"));
  }, 30_000);

  it("don't start on a card nobody has while the relay can't be reached", async () => {
    const { asha, ben } = await acme();
    await both(asha, ben, "Plan");
    await both(asha, ben, "Mine", ben);
    await relay.stop();
    await expect(ben.give("Plan")).rejects.toThrow();
    expect(card(ben, "Plan")!.assignees).toBeUndefined();
    // Theirs already, so there's nothing to ask.
    await ben.give("Mine");
    expect(ben.started).toHaveLength(1);
  }, 60_000);

  it("stop for somebody who's removed, and can come back with them", async () => {
    const { asha, ben, ashaOrg } = await acme();
    await both(asha, ben, "Plan");
    await ashaOrg.remove([ben.pubkey]);
    await until(() => ben.team.status(ben.id)!.removed);
    asha.boards.add(asha.id, { title: "After Ben" });
    // The rest goes on by itself, under the new keys.
    await until(async () => !(await ask(asha, "refresh")).waiting);
    expect(asha.team.status(asha.id)!.problem).toBeUndefined();
    await ask(ben, "refresh");
    expect(card(ben, "After Ben")).toBeUndefined();
    expect(card(ben, "Plan")).toBeDefined();

    await ashaOrg.letBackIn([ben.pubkey]);
    await ashaOrg.invite(ben.pubkey);
    await bring(ben, await join_(ben));
    await until(() => card(ben, "After Ben"));
    expect(ben.team.status(ben.id)!.removed).toBeUndefined();
  }, 60_000);

  it("have nothing that opens the organization, and can't ask to be let in", async () => {
    const { asha, ben, ashaOrg } = await acme();
    await both(asha, ben, "Plan");
    await expect(ask(ben, "computer")).rejects.toThrow("too old");
    await expect(ask(ben, "start", { coordinate: "x", key: "" })).rejects.toThrow();
    await ashaOrg.sync();
    const people = ashaOrg.members().map((m) => m.pubkey);
    expect(people).toHaveLength(3); // with the organization's own key
    expect(ashaOrg.members().some((m) => m.computerOf)).toBe(false);
    const secrets = [
      Buffer.from(ben.signer.getSecretKey()).toString("hex"),
      ben.org!.membership().root,
      ...boardOf(ben.org!, ben.org!.projects()[0]).team!.keys,
    ];
    for (const f of readdirSync(ben.dir, { recursive: true, withFileTypes: true }))
      if (f.isFile()) {
        const text = readFileSync(join(f.parentPath, f.name), "utf8");
        for (const secret of secrets) expect(text).not.toContain(secret);
      }
  }, 30_000);
});

describe("moving a project into an organization", () => {
  const COLUMNS = ["todo", "doing", "review", "done"].map((id, order) => ({ id, name: id, order }));
  /** An organization with a new, empty project in it, and nobody's computer. */
  async function empty() {
    const [key, asha, ben] = [await person("Key"), await person("Asha"), await person("Ben")];
    const byKey = await Org.create("Acme", key.signer, key.net, [relay.url]);
    const admin = await byKey.addAdminRole();
    await byKey.invite(asha.pubkey);
    const ashaOrg = await join_(asha);
    await byKey.giveRoles(asha.pubkey, [admin]);
    await ashaOrg.sync();
    const project = await ashaOrg.addProject("Website", { columns: COLUMNS });
    await ashaOrg.invite(ben.pubkey);
    const benOrg = await join_(ben);
    const coordinate = `32301:${ashaOrg.membership().owner}:${project.id}`;
    return { asha, ben, ashaOrg, benOrg, coordinate, project };
  }
  const local = (p: Person) =>
    void (p.id = p.projects.save({
      name: "Website",
      account: { pubkey: p.pubkey, name: p.name },
    }).id);
  async function move(p: Person, org: Org, coordinate: string, moving = false) {
    p.org = org;
    await ask(p, "move", {
      org: org.id,
      coordinate,
      moving,
      ...(await p.cards(coordinate.split(":")[2])),
    });
    await p.sync();
  }
  const settled = (p: Person) => until(() => p.team.status(p.id)?.waiting === false);
  const inOrg = async (o: { benOrg: Org; ben: Person }) => {
    await o.benOrg.sync();
    const board = boardOf(o.benOrg, o.benOrg.projects()[0]);
    return {
      cards: await o.ben.sdk.fetchCards(board),
      comments: await o.ben.sdk.fetchComments(board),
    };
  };

  it("takes the cards of one that was only on this computer, and its agent goes on", async () => {
    const o = await empty();
    const { asha } = o;
    local(asha);
    const epic = asha.boards.add(asha.id, { title: "Launch", kind: "epic" });
    const first = asha.boards.add(asha.id, { title: "First", parent: epic.id });
    const plan = asha.boards.add(asha.id, {
      title: "Plan",
      column: "todo",
      parent: epic.id,
      after: [first.id],
    });
    asha.boards.comment(asha.id, plan.id, "person", "Asha", "By Monday");
    await asha.give("Plan");
    await move(asha, o.ashaOrg, o.coordinate, true);
    await settled(asha);
    const { cards, comments } = await inOrg(o);
    expect(cards.find((c) => c.id === plan.id)?.status).toBe("doing");
    // What belongs together still does, there and here.
    const tags = (id: string) =>
      cards
        .find((c) => c.id === id)!
        .rawTags.filter((t) => /^karm-(kind|parent|after)$/.test(t[0]))
        .sort();
    expect([epic, first, plan].map((c) => tags(c.id))).toEqual([
      [["karm-kind", "epic"]],
      [["karm-parent", epic.id]],
      [
        ["karm-after", first.id],
        ["karm-parent", epic.id],
      ],
    ]);
    expect(card(asha, "Launch")!.kind).toBe("epic");
    expect(card(asha, "Plan")).toMatchObject({ parent: epic.id, after: [first.id] });
    expect(comments.map((c) => c.content)).toContain("By Monday");
    expect(card(asha, "Plan")!.sessionId).toBe("s1");
    // Asking twice is fine; into another one isn't.
    await move(asha, o.ashaOrg, o.coordinate);
    await expect(
      ask(asha, "move", { org: o.ashaOrg.id, coordinate: `${o.coordinate}x` }),
    ).rejects.toThrow("already in an organization");
  }, 30_000);

  it("changes nothing when it's from another account's app", async () => {
    const o = await empty();
    local(o.asha);
    o.asha.boards.add(o.asha.id, { title: "Plan" });
    await expect(
      ask(o.asha, "move", {
        org: o.ashaOrg.id,
        coordinate: o.coordinate,
        account: o.ben.pubkey,
        board: {},
      }),
    ).rejects.toThrow("another account");
    expect(o.asha.projects.find(o.asha.id).shared).toBeUndefined();
    expect(card(o.asha, "Plan")).toBeTruthy();
  }, 30_000);

  it("takes a shared one along for everybody who switches, and leaves the old board alone", async () => {
    const o = await empty();
    const { asha, ben } = o;
    const cara = await person("Cara");
    let old = await asha.sdk.createTeamBoard({ title: "Website", columns: COLUMNS }, relay.url);
    old = await asha.sdk.changeTeam(old, {
      add: [ben, cara].map(({ pubkey }) => ({ pubkey, role: "participant" as const })),
    });
    const coordinate = `32301:${old.pubkey}:${old.id}`;
    const key = old.team!.firstKey;
    for (const p of [asha, ben, cara]) {
      local(p);
      const { pubkey, name } = await ask(p, "computer");
      old = await p.sdk.changeTeam((await p.sdk.openTeam(coordinate, key))!, {
        addComputers: [{ pubkey, name }],
      });
      await ask(p, "start", { coordinate, key });
    }
    const id = await both(asha, ben, "Plan");
    ben.boards.comment(ben.id, id, "person", "Ben", "Said by Ben");
    const byBen = ben.boards.add(ben.id, { title: "Ben's", after: [id] }).id;
    await until(
      () =>
        card(asha, "Ben's") && card(asha, "Plan")!.comments.some((c) => c.text === "Said by Ben"),
    );
    await settled(asha);

    const target = () => boardOf(o.ashaOrg, o.ashaOrg.projects()[0]);
    old = (await asha.sdk.openTeam(coordinate, key))!;
    await copyBoard(asha.sdk, asha.pubkey, old, target());
    // Again sends nothing.
    const sent = relay.events.size;
    await copyBoard(asha.sdk, asha.pubkey, old, target());
    expect(relay.events.size).toBe(sent);
    // Changed between the copy and the switch.
    await new Promise((r) => setTimeout(r, 1100));
    asha.boards.update(asha.id, id, { title: "Better plan" });
    await settled(asha);
    await move(asha, o.ashaOrg, o.coordinate, true);
    await settled(asha);

    const { cards, comments } = await inOrg(o);
    expect(cards.map((c) => [c.title, c.authorPubkey]).sort()).toEqual([
      ["Ben's", ben.pubkey],
      ["Better plan", asha.pubkey],
    ]);
    expect(comments.map((c) => [c.content, c.authorPubkey])).toEqual([["Said by Ben", ben.pubkey]]);

    // Ben is still on the old one, and adds to it. Asha goes on in the organization.
    asha.boards.move(asha.id, byBen, "review");
    await settled(asha);
    await new Promise((r) => setTimeout(r, 1100));
    // Later than that, but only a comment: it doesn't undo the move.
    ben.boards.add(ben.id, { title: "Added late" });
    ben.boards.comment(ben.id, byBen, "person", "Ben", "Said late");
    await settled(ben);
    await move(ben, o.benOrg, o.coordinate);
    await until(() => card(ben, "Better plan") && card(ben, "Ben's")?.column === "review");
    await until(() => card(asha, "Added late"));
    await until(() => card(asha, "Ben's")!.comments.some((c) => c.text === "Said late"));
    expect(card(asha, "Plan")).toBeUndefined();
    for (const p of [asha, ben]) expect(card(p, "Ben's")!.after).toEqual([id]);
    expect(ben.boards.get(ben.id).cards).toHaveLength(3);

    // Cara wasn't invited: still on the old board, as it was, and it still works.
    await ask(cara, "refresh");
    expect(card(cara, "Ben's")?.column).toBe("todo");
    cara.boards.add(cara.id, { title: "Cara's" });
    await settled(cara);
    expect(cara.team.status(cara.id)).toMatchObject({ waiting: false });
    expect((await inOrg(o)).cards.map((c) => c.title)).not.toContain("Cara's");
  }, 60_000);
});
