import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { keepLeaversWork, withLeavers } from "@formstr/concord/board";
import { KanbanSDK, LocalSigner, type KanbanBoard } from "@formstr/kanban-sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BoardStore } from "./boards";
import { ProjectStore } from "./projects";
import { withRanks } from "./sharedCards";
import { TeamBoards } from "./teamBoards";
import { testRelay } from "./testRelay";

type Relay = Awaited<ReturnType<typeof testRelay>>;
let relay: Relay;
const open: { stop(): void }[] = [];
beforeEach(async () => {
  relay = await testRelay();
});
afterEach(async () => {
  for (const it of open.splice(0)) it.stop();
  await relay.stop();
});

const until = async (what: () => unknown) => {
  const end = Date.now() + 8000;
  for (;;) {
    if (await what()) return;
    if (Date.now() > end) throw new Error(`never happened: ${what}`);
    await new Promise((r) => setTimeout(r, 40));
  }
};

/** Someone with an app (their own key) and a computer (a home node). */
async function person(name: string) {
  const signer = new LocalSigner();
  const pubkey = await signer.getPublicKey();
  const app = new KanbanSDK({ signer, relays: [relay.url] });
  const dir = mkdtempSync(join(tmpdir(), "karm-shared-"));
  const projects = new ProjectStore(join(dir, "projects.json"), () => [pubkey]);
  const boards = new BoardStore(join(dir, "boards"));
  const project = projects.save({ name: "Karm", account: { pubkey, name } });
  const start = () => {
    const team = new TeamBoards({
      dir: join(dir, "shared"),
      projects,
      boards,
      relays: [relay.url],
      changed: () => {},
    });
    open.push(team);
    return team;
  };
  const me = { name, pubkey, app, dir, projects, boards, id: project.id, team: start(), start };
  open.push({ stop: () => app.dispose() });
  return me;
}
type Person = Awaited<ReturnType<typeof person>>;

const cards = (p: Person) => p.boards.get(p.id).cards;
const titled = (p: Person, title: string) => cards(p).find((c) => c.title === title);
const ask = (p: Person, what: string, params = {}) =>
  p.team.request(`_karm/share/${what}`, { projectId: p.id, ...params }) as Promise<any>;

async function join_(p: Person, board: KanbanBoard): Promise<KanbanBoard> {
  const { pubkey, name } = await ask(p, "computer");
  const next = await p.app.changeTeam(board, { addComputers: [{ pubkey, name }] });
  await ask(p, "start", {
    coordinate: `32301:${board.pubkey}:${board.id}`,
    key: board.team!.firstKey,
  });
  return next;
}
/** `a` shares the project and `b` joins, as the app does it. */
async function shared(a: Person, b: Person, role: "admin" | "participant" = "participant") {
  const columns = [{ id: "todo", name: "To do", order: 0 }];
  let board = await join_(a, await a.app.createTeamBoard({ title: "Karm", columns }));
  board = await a.app.changeTeam(board, { add: [{ pubkey: b.pubkey, role }] });
  const [invitation] = await b.app.fetchInvitations();
  const theirs = (await b.app.openTeam(invitation.coordinate, invitation.viewKey))!;
  await join_(b, theirs);
  return board;
}

describe("a shared project", () => {
  it("brings the board over, with who wrote what", async () => {
    const [a, b] = [await person("Asha"), await person("Bo")];
    const account = { pubkey: a.pubkey, name: "Asha" };
    const card = a.boards.add(
      a.id,
      { title: "Plan", description: "Details" },
      { agent: "Claude", account },
    );
    a.boards.add(a.id, { title: "Second", column: "review" }, { account });
    a.boards.comment(a.id, card.id, "agent", "Claude", "Started", account);
    a.boards.link(a.id, card.id, {
      kind: "doc",
      target: ".karm/plan.md",
      title: "The plan",
      account,
    });
    a.boards.assign(a.id, card.id, "claude-code", "session-1", account);
    await shared(a, b);

    const got = titled(b, "Plan")!;
    expect(got).toMatchObject({
      id: card.id,
      description: "Details",
      column: "todo",
      agent: "claude-code",
      runFor: account,
      author: { agent: "Claude", account },
      titleBy: [{ agent: "Claude", account }],
    });
    expect(got.comments).toMatchObject([{ by: "agent", name: "Claude", text: "Started", account }]);
    expect(got.links).toMatchObject([{ kind: "doc", target: ".karm/plan.md", title: "The plan" }]);
    expect(got.sessionId).toBeUndefined(); // conversations stay on their computer
    expect(titled(a, "Plan")!.sessionId).toBe("session-1");
    expect(titled(b, "Second")!.column).toBe("review");
  });

  it("shares a recording's Drive copy (with its key) with everyone on the board", async () => {
    const [a, b] = [await person("Asha"), await person("Bo")];
    const account = { pubkey: a.pubkey, name: "Asha" };
    const card = a.boards.add(a.id, { title: "Plan" }, { account });
    a.boards.comment(a.id, card.id, "agent", "Claude", "Video: .karm/demo.mp4", account);
    await shared(a, b);
    await until(() => titled(b, "Plan")?.comments.length === 1);
    const comment = titled(a, "Plan")!.comments[0];
    const drive = {
      id: "d1",
      name: "demo.mp4",
      size: 6,
      type: "video/mp4",
      folder: "/Karm/p/c",
      uploadedAt: 1,
      server: "https://blossom.example",
      servers: ["https://blossom.example"],
      encryptionKey: "b".repeat(64),
      encryptionAlgorithm: "aes-gcm",
      blobHash: "c".repeat(64),
      chunkSize: 65536,
      unencryptedFileHash: "d".repeat(64),
    };
    a.boards.attachMedia(a.id, card.id, comment.id, {
      name: "demo.mp4",
      kind: "video",
      mime: "video/mp4",
      path: ".karm/demo.mp4",
      size: 6,
      drive,
    });
    await until(() => titled(b, "Plan")?.recordings?.length === 1);
    expect(titled(b, "Plan")!.recordings).toEqual([
      expect.objectContaining({
        commentId: comment.id,
        name: "demo.mp4",
        path: ".karm/demo.mp4",
        drive,
      }),
    ]);
    // A later comment/other member reading the card gets the Drive copy too.
    expect(titled(a, "Plan")!.recordings).toHaveLength(1);
  });

  it("shows each other's changes by itself, both ways", async () => {
    const [a, b] = [await person("Asha"), await person("Bo")];
    const card = a.boards.add(a.id, { title: "Plan" });
    await shared(a, b);
    b.boards.move(b.id, card.id, "doing");
    b.boards.comment(b.id, card.id, "person", "Bo", "On it", { pubkey: b.pubkey, name: "Bo" });
    await until(() => titled(a, "Plan")?.column === "doing" && cards(a)[0].comments.length);
    expect(cards(a)[0].comments[0].account).toEqual({ pubkey: b.pubkey, name: "Bo" });
    a.boards.update(a.id, card.id, { title: "Better plan" });
    await until(() => titled(b, "Better plan"));
    a.boards.removeCard(a.id, card.id);
    await until(() => cards(b).length === 0);
  });

  it("has the same columns for everyone, and To do for cards in one that's gone", async () => {
    const [a, b] = [await person("Asha"), await person("Bo")];
    const card = a.boards.add(a.id, { title: "Plan" });
    const board = await shared(a, b);
    const columns = [
      { id: "todo", name: "To do", order: 0 },
      { id: "a1", name: "Analysis", order: 1 },
      { id: "done", name: "Done", order: 2 },
      { id: "w1", name: "Wontfix", order: 3 },
    ];
    const ids = (p: Person) => p.boards.columns(p.id).map((c) => c.id);
    await a.app.changeTeam(board, { columns });
    for (const p of [a, b])
      await until(() => ids(p).join() === ["todo", "a1", "doing", "review", "done", "w1"].join());
    b.boards.move(b.id, card.id, "a1");
    await until(() => titled(a, "Plan")?.column === "a1");
    await a.app.changeTeam(board, { columns: columns.filter((c) => c.id !== "a1") });
    for (const p of [a, b])
      await until(() => !ids(p).includes("a1") && titled(p, "Plan")?.column === "todo");
    b.boards.move(b.id, card.id, "review");
    await until(() => titled(a, "Plan")?.column === "review");
  }, 20_000);

  it("keeps what both did while they couldn't reach each other", async () => {
    const [a, b] = [await person("Asha"), await person("Bo")];
    const card = a.boards.add(a.id, { title: "Plan" });
    const other = a.boards.add(a.id, { title: "Other" });
    await shared(a, b);
    const { port, events } = relay;
    await relay.stop();
    a.boards.move(a.id, card.id, "done");
    b.boards.update(b.id, card.id, { title: "Renamed offline" });
    b.boards.add(b.id, { title: "Added offline" });
    b.boards.comment(b.id, other.id, "person", "Bo", "From the train", { pubkey: b.pubkey });
    // Bo's computer restarts before it's back online.
    b.team.stop();
    b.team = b.start();
    await new Promise((r) => setTimeout(r, 700));
    expect(b.team.status(b.id)!.waiting).toBe(true);
    expect(cards(b)).toHaveLength(3); // nothing was lost for not being found

    relay = await testRelay(port);
    for (const [k, v] of events) relay.events.set(k, v);
    for (const p of [a, b]) await ask(p, "refresh");
    await ask(a, "refresh");
    for (const p of [a, b]) {
      await until(
        () => titled(p, "Renamed offline")?.column === "done" && titled(p, "Added offline"),
      );
      expect(titled(p, "Other")!.comments.map((c) => c.text)).toEqual(["From the train"]);
    }
  }, 20_000);

  it("sends the cards before the comments, and says how far it is", async () => {
    const [a, b] = [await person("Asha"), await person("Bo")];
    const account = { pubkey: a.pubkey, name: "Asha" };
    for (let i = 0; i < 4; i++) {
      const card = a.boards.add(a.id, { title: `Card ${i}` });
      a.boards.comment(a.id, card.id, "person", "Asha", "Hello", account);
    }
    a.team.stop();
    const said: unknown[] = [];
    a.team = new TeamBoards({
      dir: join(a.dir, "shared"),
      projects: a.projects,
      boards: a.boards,
      relays: [relay.url],
      changed: () => said.push(a.team.status(a.id)!.progress),
    });
    open.push(a.team);
    await shared(a, b);
    expect(said[0]).toEqual({ done: 0, total: 8 });
    expect(a.team.status(a.id)).toMatchObject({ waiting: false });
    expect(a.team.status(a.id)!.progress).toBeUndefined();
    const kinds = [...relay.events.values()].map((e) => e.kind).filter((k) => k > 32301);
    expect(kinds.filter((k) => k === 32302 || k === 32304)).toEqual([
      ...Array(4).fill(32302),
      ...Array(4).fill(32304),
    ]);
    expect(cards(b).map((c) => c.comments.length)).toEqual([1, 1, 1, 1]);
  });

  it("says which cards aren't on a relay yet, and why one can't be sent", async () => {
    const [a, b] = [await person("Asha"), await person("Bo")];
    const card = a.boards.add(a.id, { title: "Plan" });
    expect(a.team.unpublished(a.id)).toBeUndefined(); // not shared: nothing to say
    await shared(a, b);
    expect(a.team.unpublished(a.id)).toEqual({});

    const { port, events } = relay;
    await relay.stop();
    a.boards.comment(a.id, card.id, "person", "Asha", "Offline", { pubkey: a.pubkey });
    const added = a.boards.add(a.id, { title: "New" });
    const waiting = { state: "waiting" };
    expect(a.team.unpublished(a.id)).toEqual({ [card.id]: waiting, [added.id]: waiting });

    // Back, but it won't take new cards. What it does take no longer waits.
    relay = await testRelay(port);
    for (const [k, v] of events) relay.events.set(k, v);
    relay.refuses = (e) => e.kind === 32302;
    await ask(a, "refresh");
    await until(() => !a.team.unpublished(a.id)![card.id]);
    expect(a.team.unpublished(a.id)).toEqual({
      [added.id]: { state: "failed", problem: '"New" couldn\'t be sent.' },
    });
    relay.refuses = () => false;
    await ask(a, "refresh");
    await until(() => !Object.keys(a.team.unpublished(a.id)!).length);
  }, 20_000);

  it("shares who a card is assigned to, and keeps both when two people assign someone", async () => {
    const [a, b] = [await person("Asha"), await person("Bo")];
    const card = a.boards.add(a.id, { title: "Plan" });
    await shared(a, b);
    await ask(a, "refresh");
    expect((await ask(a, "info")).people).toEqual([a.pubkey, b.pubkey]);
    expect((await ask(b, "info")).admins).toEqual([a.pubkey]);

    a.boards.setAssigned(a.id, card.id, b.pubkey, true);
    await until(() => titled(b, "Plan")?.assignees?.includes(b.pubkey));
    b.boards.setAssigned(b.id, card.id, a.pubkey, true);
    await until(() => titled(a, "Plan")?.assignees?.length === 2);
    a.boards.setAssigned(a.id, card.id, b.pubkey, false);
    a.boards.setAssigned(a.id, card.id, a.pubkey, false);
    await until(() => !titled(b, "Plan")?.assignees);
    await ask(b, "refresh");
    await ask(a, "refresh");
    expect(cards(a)[0].assignees).toBeUndefined();
    expect(b.team.status(b.id)).toMatchObject({ waiting: false });
  });

  it("shares epics and what cards wait for, and takes them in where an older Karm left off", async () => {
    const [a, b] = [await person("Asha"), await person("Bo")];
    const epic = a.boards.add(a.id, { title: "Mail", kind: "epic" });
    const first = a.boards.add(a.id, { title: "Server", parent: epic.id });
    const card = a.boards.add(a.id, { title: "Inbox" });
    await shared(a, b);
    await ask(a, "refresh");
    await until(() => titled(b, "Server")?.parent === epic.id);
    expect(titled(b, "Mail")?.kind).toBe("epic");

    b.team.stop();
    const file = join(b.dir, "shared", `${b.id}.json`);
    const state = JSON.parse(readFileSync(file, "utf8"));
    for (const it of Object.values<any>(state.agreed))
      for (const f of ["kind", "parent", "after"]) delete it.fields[f];
    writeFileSync(file, JSON.stringify(state));
    a.boards.update(a.id, card.id, { parent: epic.id, after: [first.id] });
    await ask(a, "refresh");
    b.team = b.start();
    await until(() => titled(b, "Inbox")?.after?.[0] === first.id);
    await ask(a, "refresh");
    expect(titled(a, "Inbox")).toMatchObject({ parent: epic.id, after: [first.id] });

    b.boards.update(b.id, card.id, { parent: null, after: [] });
    await until(() => !titled(a, "Inbox")?.parent && !titled(a, "Inbox")?.after);
  });

  it("knows who can be assigned: also someone just invited, not someone who was removed", async () => {
    const [a, b, c] = [await person("Asha"), await person("Bo"), await person("Cy")];
    let board = await shared(a, b);
    await ask(a, "refresh");
    const isMember = (p: Person) => a.team.isMember(a.id, p.pubkey);
    expect([await isMember(a), await isMember(b), await isMember(c)]).toEqual([true, true, false]);
    board = await a.app.changeTeam(board, { add: [{ pubkey: c.pubkey, role: "participant" }] });
    expect(await isMember(c)).toBe(true);
    await a.app.changeTeam(board, { remove: [b.pubkey] });
    await ask(a, "refresh");
    expect(await isMember(b)).toBe(false);
    await ask(b, "refresh");
    await expect(b.team.isMember(b.id, a.pubkey)).rejects.toThrow("no longer on");
  });

  it("takes in assignments made while a computer still had an older Karm", async () => {
    const [a, b] = [await person("Asha"), await person("Bo")];
    const card = a.boards.add(a.id, { title: "Plan" });
    await shared(a, b);
    b.team.stop();
    // What it last agreed on, as versions without assignments saved it.
    const file = join(b.dir, "shared", `${b.id}.json`);
    const state = JSON.parse(readFileSync(file, "utf8"));
    for (const it of Object.values<any>(state.agreed)) delete it.fields.assignees;
    writeFileSync(file, JSON.stringify(state));
    a.boards.setAssigned(a.id, card.id, b.pubkey, true);
    await ask(a, "refresh");
    b.team = b.start();
    await until(() => titled(b, "Plan")?.assignees?.includes(b.pubkey));
    await ask(a, "refresh");
    expect(cards(a)[0].assignees).toEqual([b.pubkey]);
  });

  it("stops for someone who was removed, and keeps their board as it was", async () => {
    const [a, b] = [await person("Asha"), await person("Bo")];
    a.boards.add(a.id, { title: "Plan" });
    const board = await shared(a, b);
    b.boards.add(b.id, { title: "By Bo" });
    await until(() => titled(a, "By Bo"));
    await a.app.changeTeam(board, { remove: [b.pubkey] });
    a.boards.add(a.id, { title: "Secret" });
    await ask(a, "refresh");
    await ask(b, "refresh");
    expect(b.team.status(b.id)).toMatchObject({ removed: true });
    b.boards.add(b.id, { title: "After" });
    await ask(b, "refresh");
    await ask(a, "refresh");
    expect(
      cards(b)
        .map((c) => c.title)
        .sort(),
    ).toEqual(["After", "By Bo", "Plan"]);
    expect(
      cards(a)
        .map((c) => c.title)
        .sort(),
    ).toEqual(["By Bo", "Plan", "Secret"]);
    expect(titled(a, "By Bo")!.author?.account?.pubkey).toBe(b.pubkey);
  });

  it.each(["admin", "participant"] as const)(
    "keeps what somebody wrote when they leave (%s), and then shuts them out",
    async (role) => {
      const [a, b, c] = [await person("Asha"), await person("Bo"), await person("Cleo")];
      const board = await shared(a, b, role);
      const key = board.team!.firstKey;
      const on = async (p: Person) =>
        (await p.app.openTeam(`32301:${board.pubkey}:${board.id}`, key))!;
      await a.app.changeTeam(await on(a), { add: [{ pubkey: c.pubkey, role: "participant" }] });
      const { id } = b.boards.add(b.id, { title: "On Bo's computer" });
      b.boards.comment(b.id, id, "person", "Bo", "Said there");
      await until(() => titled(a, "On Bo's computer")?.comments.length === 1);
      const draft = { description: "", status: "todo" };
      const card = await b.app.createCard(await on(b), { ...draft, title: "In Bo's app" });
      await b.app.createComment(await on(b), card.id, { content: "Said here" });
      await b.app.changeTeam(await on(b), { remove: [b.pubkey] });
      await ask(b, "refresh");
      expect(b.team.status(b.id)?.removed).toBe(true);

      const seen = async (p: Person, board: KanbanBoard) => [
        ...(await p.app.fetchCards(board)).map((x) => [x.title, x.authorPubkey]).sort(),
        ...(await p.app.fetchComments(board)).map((x) => [x.content, x.authorPubkey]).sort(),
      ];
      const all = [
        ["In Bo's app", b.pubkey],
        ["On Bo's computer", b.pubkey],
        ["Said here", b.pubkey],
        ["Said there", b.pubkey],
      ];
      // No admin's app was open since. Cleo's computer only has what the relays have.
      const now = await on(c);
      expect(now.participants).toEqual([c.pubkey]);
      expect(await seen(c, await withLeavers(c.app, now))).toEqual(all);
      await join_(c, now);
      expect(titled(c, "On Bo's computer")).toMatchObject({
        author: { account: { pubkey: b.pubkey } },
        comments: [{ text: "Said there", account: { pubkey: b.pubkey } }],
      });
      expect(titled(c, "In Bo's app")!.comments).toHaveLength(1);

      const before = await on(a);
      await keepLeaversWork(a.app, a.pubkey, before);
      const sent = vi.spyOn(a.app, "updateCard");
      await keepLeaversWork(a.app, a.pubkey, before);
      expect(sent).not.toHaveBeenCalled();
      await a.app.renewTeamKey(before);

      // From here on nothing of Bo's counts, also not with the old key.
      await b.app.createCard(before, { ...draft, title: "Too late" }).catch(() => {});
      await a.app.createCard(await on(a), { ...draft, title: "Without Bo" });
      const after = await on(c);
      expect(await withLeavers(c.app, after)).toBe(after);
      expect(await seen(c, after)).toEqual([
        ...all.slice(0, 2),
        ["Without Bo", a.pubkey],
        ...all.slice(2),
      ]);
      const bos = await on(b);
      expect(JSON.stringify(await seen(b, { ...bos, participants: [b.pubkey] }))).not.toContain(
        "Without Bo",
      );
      await ask(c, "refresh");
      expect(
        cards(c)
          .map((x) => x.title)
          .sort(),
      ).toEqual(["In Bo's app", "On Bo's computer", "Without Bo"]);
    },
  );

  it("knows a deleted board from one it can't reach, and keeps the cards here", async () => {
    const [a, b] = [await person("Asha"), await person("Bo")];
    a.boards.add(a.id, { title: "Plan" });
    const board = await shared(a, b);
    await until(() => titled(b, "Plan"));
    // Only its owner can: somebody else saying so changes nothing.
    await expect(b.app.deleteBoard(board)).rejects.toThrow();
    const signer = new LocalSigner();
    const fake = await signer.signEvent({
      kind: 5,
      created_at: Math.floor(Date.now() / 1000),
      tags: [["a", `32301:${board.pubkey}:${board.id}`]],
      content: "",
    });
    relay.events.set(fake.id, fake);
    await ask(b, "refresh");
    expect(b.team.status(b.id)).not.toHaveProperty("removed");

    await a.app.deleteBoard(board);
    await until(() => b.team.status(b.id)?.deleted);
    expect(b.team.status(b.id)).toMatchObject({ removed: true, waiting: false });
    expect(titled(b, "Plan")).toBeTruthy();
  });

  it("keeps the computer's key private, and never has the person's", async () => {
    const [a, b] = [await person("Asha"), await person("Bo")];
    await shared(a, b);
    const file = join(a.dir, "shared", `${a.id}.json`);
    expect(statSync(file).mode & 0o077).toBe(0);
    const { secret } = JSON.parse(readFileSync(file, "utf8"));
    expect(secret).toMatch(/^nsec1/);
    expect((await ask(a, "computer")).pubkey).not.toBe(a.pubkey);
    expect((await ask(b, "computer")).pubkey).not.toBe((await ask(a, "computer")).pubkey);
  });

  it("uses two shared projects under different accounts on one computer", async () => {
    const [a, b] = [await person("Asha"), await person("Bo")];
    await shared(a, b); // Bo's computer has this one under Bo's account
    const work = new LocalSigner();
    const workKey = await work.getPublicKey();
    const app = new KanbanSDK({ signer: work, relays: [relay.url] });
    open.push({ stop: () => app.dispose() });
    // The same computer, and a second project under Bo's work account.
    const projects = new ProjectStore(join(b.dir, "projects.json"), () => [b.pubkey, workKey]);
    const second = projects.save({ name: "Work", account: { pubkey: workKey, name: "Bo (work)" } });
    b.team.stop();
    b.team = new TeamBoards({
      dir: join(b.dir, "shared"),
      projects,
      boards: b.boards,
      relays: [relay.url],
      changed: () => {},
    });
    open.push(b.team);
    const w = { ...b, id: second.id, pubkey: workKey, app, projects };
    const c = await person("Cy");
    await shared(c, w);

    expect((await ask(w, "computer")).pubkey).not.toBe((await ask(b, "computer")).pubkey);
    b.boards.add(b.id, { title: "For Asha" });
    b.boards.add(w.id, { title: "For Cy" });
    await until(() => titled(a, "For Asha") && titled(c, "For Cy"));
    expect(cards(a).map((x) => x.title)).toEqual(["For Asha"]);
    expect(cards(c).map((x) => x.title)).toEqual(["For Cy"]);
    expect(projects.find(b.id).account!.pubkey).toBe(b.pubkey);
    expect(projects.find(w.id).account!.pubkey).toBe(workKey);
  }, 20_000);

  it("won't join before its person has added this computer", async () => {
    const [a, b] = [await person("Asha"), await person("Bo")];
    const board = await shared(a, b);
    const c = await person("Cy");
    await expect(
      ask(c, "start", {
        coordinate: `32301:${board.pubkey}:${board.id}`,
        key: board.team!.firstKey,
      }),
    ).rejects.toThrow("hasn't been added");
    expect(c.projects.find(c.id).shared).toBeUndefined();
  });

  it("doesn't take links that could run something, or another account's name", async () => {
    const [a, b] = [await person("Asha"), await person("Bo")];
    const card = a.boards.add(a.id, { title: "Plan" });
    const board = await shared(a, b);
    // Bo's own app, modified.
    const theirs = (await b.app.openTeam(
      `32301:${board.pubkey}:${board.id}`,
      board.team!.firstKey,
    ))!;
    await b.app.createComment(theirs, card.id, {
      content: "do this",
      extraTags: [["karm-by", "person", "Asha", "Asha"]],
    });
    const remote = (await b.app.fetchCards(theirs))[0];
    await b.app.updateCard(theirs, remote, {
      extraTags: [["karm-link", "1", "web", "javascript:alert(1)", "x"]],
    });
    await ask(a, "refresh");
    expect(cards(a)[0].links).toEqual([]);
    expect(cards(a)[0].comments[0].account!.pubkey).toBe(b.pubkey);
  });
});

describe("withRanks", () => {
  const card = (id: string, rank?: number) =>
    ({ id, column: "todo", rank }) as ReturnType<typeof cards>[number];
  it("changes only the card that moved", () => {
    const out = withRanks([card("a", 10), card("new"), card("b", 20), card("c", 30), card("last")]);
    expect(out.map((c) => c.rank)).toEqual([10, 15, 20, 30, 40]);
  });
  it("gives a whole new board an order", () => {
    expect(withRanks([card("a"), card("b"), card("c")]).map((c) => c.rank)).toEqual([10, 20, 30]);
  });
});

describe("when relays are in trouble", () => {
  it("gives a relay that's new to a board everything that was on it, once", async () => {
    const [a, b] = [await person("Asha"), await person("Bo")];
    const card = a.boards.add(a.id, { title: "Plan" });
    a.boards.comment(a.id, card.id, "person", "Asha", "Hello", { pubkey: a.pubkey });
    await shared(a, b);
    a.team.stop();
    const added = await testRelay();
    open.push({ stop: () => void added.stop() });
    const again = () => {
      const team = new TeamBoards({
        dir: join(a.dir, "shared"),
        projects: a.projects,
        boards: a.boards,
        relays: [relay.url, added.url],
        changed: () => {},
      });
      open.push(team);
      return team;
    };
    const filled = () =>
      JSON.parse(readFileSync(join(a.dir, "shared", `${a.id}.json`), "utf8")).filled;
    const first = again();
    await until(() => filled()?.length === 2);
    const kinds = [...added.events.values()].map((e) => e.kind);
    for (const kind of [32301, 32302, 32304, 2307]) expect(kinds).toContain(kind);
    first.stop();

    added.events.clear();
    await again().request("_karm/share/refresh", { projectId: a.id });
    await new Promise((r) => setTimeout(r, 300));
    expect([...added.events.values()].some((e) => e.kind === 32302)).toBe(false);
  });

  it("copies who's on the project to the other relays, so its cards don't become strangers'", async () => {
    const other = await testRelay();
    open.push({ stop: () => void other.stop() });
    const main = relay.url;
    const signer = new LocalSigner();
    const pubkey = await signer.getPublicKey();
    const app = new KanbanSDK({ signer, relays: [main, other.url] });
    open.push({ stop: () => app.dispose() });
    const dir = mkdtempSync(join(tmpdir(), "karm-shared-"));
    const projects = new ProjectStore(join(dir, "projects.json"), () => [pubkey]);
    const boards = new BoardStore(join(dir, "boards"));
    const { id } = projects.save({ name: "Karm", account: { pubkey, name: "Asha" } });
    const said: boolean[] = [];
    const team = new TeamBoards({
      dir: join(dir, "shared"),
      projects,
      boards,
      relays: [main, other.url],
      changed: () => said.push(team.status(id)!.waiting),
    });
    open.push(team);
    const p = { app, id, boards, team } as unknown as Person;
    boards.add(id, { title: "Plan" });
    const columns = [{ id: "todo", name: "To do", order: 0 }];
    await join_(p, await app.createTeamBoard({ title: "Karm", columns }));
    await until(() => [...other.events.values()].some((e) => e.kind === 2307));

    // Devices hear that a change is on its way, and when it's there.
    said.length = 0;
    boards.add(id, { title: "Second" });
    expect(said).toEqual([true]);
    await until(() => said.at(-1) === false);

    await relay.stop();
    boards.add(id, { title: "Third" });
    await until(() => [...other.events.values()].filter((e) => e.kind === 32302).length === 3);
    await until(() => team.status(id)!.waiting === false);
    expect(team.status(id)!.problem).toBeUndefined();
  }, 20_000);
});
