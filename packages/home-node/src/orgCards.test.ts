import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { KanbanCard, KanbanComment } from "@formstr/kanban-sdk";
import { beforeEach, describe, expect, it } from "vitest";

import { BoardStore } from "./boards.js";
import { OrgCards, type OrgRequest } from "./orgCards.js";
import { ProjectStore } from "./projects.js";

const [OWNER, BEN, ASHA] = ["a", "b", "c"].map((c) => c.repeat(64));
const ID = "0".repeat(32);
const columns = ["todo", "doing", "review", "done"].map((id, order) => ({ id, name: id, order }));

let dir: string;
let projects: ProjectStore;
let boards: BoardStore;
let org: OrgCards;
let id: string;
/** What everyone has, as the app would read it. */
let cards: KanbanCard[];
let comments: KanbanComment[];
let clock: number;
let told: number;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "karm-org-cards-"));
  projects = new ProjectStore(join(dir, "projects.json"), () => [BEN]);
  boards = new BoardStore(join(dir, "boards"));
  org = new OrgCards({ dir: join(dir, "orgs"), projects, boards, changed: () => void told++ });
  id = projects.linkShared(
    { name: "Website", account: { pubkey: BEN, name: "Ben" } },
    { coordinate: `32301:${OWNER}:${ID}`, key: "", org: "f".repeat(64) },
  ).project.id;
  [cards, comments, clock, told] = [[], [], 1_700_000_000, 0];
});

const bring = (more = {}) =>
  org.bring(id, {
    account: BEN,
    board: { columns, admins: [ASHA], participants: [BEN], viewKey: "nsec-of-the-board" },
    cards,
    comments,
    ...more,
  }).requests;
const put = (cardId: string, change: Record<string, unknown>, by = ASHA) => {
  const old = cards.find((c) => c.id === cardId);
  const { extraTags = [], ...rest } = change as { extraTags?: string[][] };
  const names = new Set(extraTags.map((t) => t[0]));
  const next = {
    title: "",
    description: "",
    status: "todo",
    rank: 10,
    assignees: [],
    binned: false,
    authorPubkey: by,
    ...old,
    ...rest,
    id: cardId,
    pubkey: by,
    createdAt: ++clock,
    rawTags: [...(old?.rawTags ?? []).filter((t) => !names.has(t[0])), ...extraTags],
  } as unknown as KanbanCard;
  cards = [...cards.filter((c) => c.id !== cardId), next];
};
/** The app signs them as Ben. */
const sign = (requests: OrgRequest[]) => {
  for (const r of requests)
    if (r.kind === "comment")
      comments.push({
        ...r.comment,
        cardId: r.cardId,
        pubkey: BEN,
        authorPubkey: BEN,
        createdAt: ++clock,
        rawTags: r.comment!.extraTags,
      } as unknown as KanbanComment);
    else put(r.cardId, r.kind === "delete" ? { binned: true } : r.draft!, BEN);
};
const card = (cardId = "one") => boards.card(id, cardId);

describe("an organization's cards on a computer", () => {
  it("come from the app, and there's nothing to ask about them", () => {
    put("one", { title: "Plan", assignees: [ASHA] });
    expect(bring()).toEqual([]);
    expect(card()).toMatchObject({ title: "Plan", assignees: [ASHA] });
    expect(org.people(id)).toEqual([ASHA, BEN]);
    expect(org.status(id)).toEqual({ waiting: false });
  });

  it("are asked about when something changes here, until it's signed", () => {
    put("one", { title: "Plan" });
    bring();
    boards.comment(id, "one", "agent", "Claude", "Done.", { pubkey: BEN });
    boards.move(id, "one", "doing");
    boards.update(id, "one", { title: "The plan" }, { agent: "Claude" });
    const asked = bring();
    expect(asked.map((r) => r.kind).sort()).toEqual(["comment", "content", "status"]);
    // Asking again changes nothing.
    expect(bring().map((r) => r.id)).toEqual(asked.map((r) => r.id));
    expect(card()).toMatchObject({ title: "The plan", column: "doing" });
    expect(org.status(id).waiting).toBe(true);
    sign(asked);
    expect(bring()).toEqual([]);
    expect(org.status(id).waiting).toBe(false);
    expect(card()).toMatchObject({ title: "The plan", column: "doing" });
    expect(card().comments).toHaveLength(1);
  });

  it("go back to what everyone has when the person says no", () => {
    put("one", { title: "Plan", description: "As agreed" });
    put("two", { title: "Stays" });
    bring();
    boards.update(id, "one", { description: "Nonsense" }, { agent: "Claude" });
    boards.comment(id, "one", "agent", "Claude", "Secret", { pubkey: BEN });
    const { id: made } = boards.add(id, { title: "Unwanted" }, { agent: "Claude" });
    boards.removeCard(id, "two");
    const asked = bring();
    expect(asked.map((r) => r.kind).sort()).toEqual(["comment", "content", "create", "delete"]);
    expect(bring({ denied: asked.map((r) => r.id) })).toEqual([]);
    expect(card()).toMatchObject({ description: "As agreed", comments: [] });
    expect(card("two").title).toBe("Stays");
    // For the agent, which would otherwise try again.
    expect(org.denials(id)).toHaveLength(4);
    expect(org.denials(id).join()).toMatch(/your comment on "Plan": "Secret"/);
    expect(() => card(made)).toThrow();
    expect(bring()).toEqual([]);
  });

  it("only lose what was denied, and ask anew about something else", () => {
    put("one", { title: "Plan" });
    bring();
    boards.move(id, "one", "doing");
    boards.update(id, "one", { title: "Bad" }, { agent: "Claude" });
    const no = bring().find((r) => r.kind === "content")!;
    const left = bring({ denied: [no.id] });
    expect(left.map((r) => r.kind)).toEqual(["status"]);
    expect(card()).toMatchObject({ title: "Plan", column: "doing" });
    boards.update(id, "one", { title: "Better" }, { agent: "Claude" });
    expect(bring({ denied: [no.id] }).map((r) => r.kind)).toEqual(["status", "content"]);
  });

  it("take in what others do while a question is open", () => {
    put("one", { title: "Plan" });
    bring();
    boards.update(id, "one", { title: "Ours" }, { agent: "Claude" });
    bring();
    put("one", { status: "review", description: "From Asha" });
    expect(bring().map((r) => r.kind)).toEqual(["content"]);
    expect(card()).toMatchObject({ title: "Ours", column: "review", description: "From Asha" });
  });

  it("don't undo what somebody else did right after ours was sent", () => {
    put("one", { title: "Plan" });
    bring();
    boards.setAssigned(id, "one", BEN, true);
    const asked = bring();
    sign(asked);
    put("one", { assignees: [ASHA] });
    expect(bring({ sent: asked.map((r) => r.id) })).toEqual([]);
    expect(card().assignees).toEqual([ASHA]);
  });

  it("aren't lost when a relay doesn't have them just now", () => {
    put("one", { title: "Plan" });
    bring();
    expect(bring({ cards: [] })).toEqual([]);
    expect(card().title).toBe("Plan");
  });

  it("are only taken from the project's own account", () => {
    expect(() => bring({ account: ASHA })).toThrow("another account");
  });

  it("stay as they were when the person is removed", () => {
    put("one", { title: "Plan" });
    bring();
    expect(bring({ removed: true })).toEqual([]);
    expect(org.status(id)).toEqual({ waiting: false, removed: true });
    // Devices are told once, or they'd ask again and again.
    const before = told;
    bring({ removed: true });
    expect(told).toBe(before);
    expect(card().title).toBe("Plan");
  });

  it("never bring a key here", () => {
    put("one", { title: "Plan" });
    bring();
    for (const file of readdirSync(dir, { recursive: true, withFileTypes: true }))
      if (file.isFile())
        expect(readFileSync(join(file.parentPath, file.name), "utf8")).not.toMatch(/nsec|secret/i);
  });
});
