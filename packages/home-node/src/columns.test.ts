import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { BoardStore } from "./boards";
import { answerMcp } from "./boardTools";
import { CardWork, type Conversations } from "./cardWork";
import { checkColumns, COLUMNS, readColumns } from "./columns";
import { ProjectStore } from "./projects";

const ids = (columns: { id: string }[]) => columns.map((c) => c.id).join(" ");
const analysis = { id: "a1", name: "Analysis" };
const wontfix = { id: "w1", name: "Wontfix" };
const [todo, doing, review, done] = COLUMNS;
const ALL = [todo, analysis, doing, review, done, wontfix];

describe("columns", () => {
  it("always has the four the work depends on, in order", () => {
    expect(readColumns(undefined)).toEqual(COLUMNS);
    expect(ids(readColumns([todo, analysis]))).toBe("todo a1 doing review done");
    expect(ids(readColumns([todo, analysis, done, wontfix]))).toBe("todo a1 doing review done w1");
    expect(ids(readColumns([done, analysis, review, doing, todo]))).toBe(
      "todo a1 doing review done",
    );
    expect(readColumns([{ id: "review", name: "Bin" }])).toEqual(COLUMNS);
    const odd = [null, { id: "../x", name: "x" }, { id: "b", name: " " }, { id: "c" }];
    expect(readColumns(odd)).toEqual(COLUMNS);
    expect(readColumns([{ id: "b", name: "a\n<b>" }])[0].name).toBe("a b");
  });

  it("says what's wrong with what the person wants", () => {
    expect(() => checkColumns([...ALL, { id: "x", name: " " }])).toThrow(/a name/);
    expect(() => checkColumns([...ALL, { id: "x", name: "analysis" }])).toThrow(/two columns/);
    expect(() => checkColumns([...ALL, { id: "x", name: "Todo" }])).toThrow(/two columns/);
    expect(() => checkColumns([...ALL, analysis])).toThrow(/look right/);
    expect(checkColumns(ALL)).toEqual(ALL);
    const own = Array.from({ length: 21 }, (_, i) => ({ id: `c${i}`, name: `C${i}` }));
    expect(() => checkColumns(own)).toThrow(/too many/);
    expect(checkColumns(own.slice(1))).toHaveLength(24);
    expect(readColumns(own)).toHaveLength(24);
  });
});

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "karm-columns-"));
  const projects = new ProjectStore(join(dir, "projects.json"), () => []);
  const projectId = projects.save({ name: "P" }).id;
  const boards = new BoardStore(join(dir, "boards"));
  let started = 0;
  const talk: Conversations = {
    start: async () => {
      const sessionId = `s${++started}`;
      boards.grant(projectId, sessionId);
      return { sessionId, agent: "claude" };
    },
    stop: () => {},
    open: async () => {},
    close: async () => {},
    say: () => {},
    busy: () => false,
    forOther: () => false,
    agentName: () => "Claude",
    isMember: async () => true,
    boardChanged: () => {},
    projectsChanged: () => {},
  };
  const work = new CardWork(projects, boards, talk);
  const ask = (what: string, params = {}) =>
    work.request(`_karm/board/${what}`, { projectId, ...params });
  const tools = work.agentBoard(projectId, "claude", "s1");
  const use = (name: string, args = {}) => {
    const msg = { id: 1, method: "tools/call", params: { name, arguments: args } };
    const board = { board: tools, notify: () => ({ devices: 0 }) };
    const { result } = answerMcp(board as Parameters<typeof answerMcp>[0], msg) as any;
    return { text: result.content[0].text as string, isError: result.isError as boolean };
  };
  return { dir, projects, boards, projectId, work, ask, use };
}

describe("a board with columns of its own", () => {
  it("keeps them, also when a conversation is deleted, and only drops empty ones", async () => {
    const t = setup();
    await t.ask("columns", { columns: ALL });
    const card = t.boards.add(t.projectId, { title: "x", column: "a1" });
    t.boards.grant(t.projectId, "s1");
    t.boards.forgetConversation(t.projectId, "s1");
    expect(await t.ask("get")).toMatchObject({ columns: ALL, cards: [{ column: "a1" }] });
    const again = new BoardStore(join(t.dir, "boards"));
    expect(again.get(t.projectId)).toMatchObject({ columns: ALL, cards: [{ column: "a1" }] });
    expect(again.counts(t.projectId)).toEqual({ todo: 0, doing: 0, review: 0, done: 0 });
    await expect(t.ask("columns", { columns: COLUMNS })).rejects.toThrow(/out of Analysis/);
    t.boards.move(t.projectId, card.id, "review");
    await t.ask("columns", { columns: COLUMNS });
    expect(() => t.boards.move(t.projectId, card.id, "a1")).toThrow(/column/);
  });

  it("gives, reviews and accepts cards as before", async () => {
    const t = setup();
    await t.ask("columns", { columns: ALL });
    const { id: cardId } = t.boards.add(t.projectId, { title: "x", column: "a1" });
    const column = () => t.boards.card(t.projectId, cardId).column;
    await expect(t.ask("review", { cardId })).rejects.toThrow(/Doing or Review/);
    await t.ask("give", { cardId });
    expect(column()).toBe("doing");
    t.work.turnEnded("s1", { stopReason: "end_turn" });
    expect(column()).toBe("review");
    await t.ask("review", { cardId });
    t.work.turnEnded("s2", { stopReason: "end_turn", answer: "Fix it" });
    expect(t.boards.card(t.projectId, cardId).comments.at(-1)).toMatchObject({ review: "s2" });
    await t.ask("reply", { cardId, text: "Go on" });
    expect(column()).toBe("doing");
  });

  it("lets agents use them by name, but not finish a card", async () => {
    const t = setup();
    await t.ask("columns", { columns: ALL });
    const { id: card_id } = t.boards.add(t.projectId, { title: "x" });
    expect(t.use("move_card", { card_id, column: "analysis" }).text).toContain("[Analysis]");
    expect(t.use("list_cards").text).toContain("todo, Analysis, doing, review, done, Wontfix");
    for (const column of ["done", "Done", "wontfix", "w1"])
      expect(t.use("move_card", { card_id, column }).text).toMatch(/Only the person/);
    expect(t.use("move_card", { card_id, column: "nope" }).text).toMatch(
      /todo, Analysis, doing, review\./,
    );
    t.boards.move(t.projectId, card_id, "w1");
    expect(t.use("move_card", { card_id, column: "doing" }).text).toMatch(/is done/);
    expect(() => t.work.checkFree(t.projectId, card_id)).toThrow(/done/);
  });

  it("leaves a shared board's columns to its people", async () => {
    const t = setup();
    t.projects.setShared(t.projectId, { coordinate: "c", key: "k" });
    await expect(t.ask("columns", { columns: ALL })).rejects.toThrow(/shared board/);
  });
});
