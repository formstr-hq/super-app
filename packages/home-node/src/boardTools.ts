/**
 * What an agent can do on a project's board, offered as an MCP server on this
 * computer. A conversation gets a token of its own (it isn't the admin token).
 * It opens the board of its project, and the person's other ones as far as they
 * let agents use them (agentAccess.ts). Which those are is up to the hub.
 *
 * Not offered: deleting cards, and moving one to Done. Accepting work is the
 * person's part.
 */
import { randomBytes } from "node:crypto";

import { oneLine, type Account } from "./authors.js";
import type { Card } from "./boards.js";
import { assignedTo, cardText, othersNote, titleOf } from "./cardText.js";
import { columnLabel, COLUMNS, findColumn, isFinished, type Column } from "./columns.js";
import { DRIVE_INSTRUCTIONS, DRIVE_TOOLS } from "./driveTools.js";
import type { Found, Groups } from "./epics.js";

export const MCP_NAME = "karm";
export const MCP_PATH = "/mcp";

/** A card to add, and where it belongs (epics.ts). */
export interface NewCard {
  title: unknown;
  description?: unknown;
  kind?: unknown;
  parent?: unknown;
  after?: unknown;
}

/** The board of one project, as an agent in one conversation sees it. */
export interface AgentBoard {
  projectId: string;
  /** The project's name. */
  name: string;
  /** Do other people see it? */
  shared(): boolean;
  /** How cards belong together, on every board this conversation can use. */
  groups(): Groups;
  /** The account the agent works for, if the project has one. */
  account(): Account | undefined;
  /**
   * On an organization's project, where the person allows each change: what they
   * said no to since this was last asked. Undefined on other boards.
   */
  news?(): string[] | undefined;
  cards(): Card[];
  columns(): Column[];
  card(id: unknown): Card;
  /** Assign a card that's nobody's to the person the agent works for. */
  take(id: unknown): Promise<Card>;
  add(card: NewCard): Card;
  /** Add several, or none if one of them can't be. */
  addAll(make: (add: (card: NewCard) => Card) => Card[]): Card[];
  update(
    id: unknown,
    change: { title?: unknown; description?: unknown; parent?: unknown; after?: unknown },
  ): Card;
  comment(id: unknown, text: unknown): Card;
  move(id: unknown, column: unknown): Card;
  link(id: unknown, target: unknown, title: unknown): Card;
}

/** What the Karm tools expose to one conversation. */
export interface AgentTools {
  /** Only for conversations started about a project or added to one. The tools say so to others. */
  board?: AgentBoard;
  /** The person's other projects this conversation can use. */
  others?(): AgentBoard[];
  /** Waits for the person if they haven't allowed changes to another project yet. Throws if they don't. */
  mayChange?(board: AgentBoard, what: string): Promise<void>;
  /** Send the person a notification on their devices; says how many got it now. */
  notify(input: { title: string; body?: string }): { devices: number };
  /** The person's Formstr Drive (driveTools.ts). Each call waits for them to allow it. */
  drive?(name: string, args: Record<string, unknown>): Promise<string>;
}

const str = (description: string) => ({ type: "string", description });
const CARD_ID = str("The card's id, from list_cards");
const PROJECT = str(
  "Another project, by its id or name from list_projects. Leave out for this conversation's own.",
);
const AFTER = {
  type: "array",
  items: { type: "string" },
  description: "Ids of cards that have to be finished before this one can start, on any board",
};

type Args = Record<string, unknown>;

/** The boards one conversation can use. */
class Desk {
  /** The one that was last changed: what the person said no to there belongs in the answer. */
  used?: AgentBoard;
  private known?: AgentBoard[];

  constructor(private readonly tools: AgentTools) {}

  get home(): AgentBoard | undefined {
    return this.tools.board;
  }
  all(): AgentBoard[] {
    return (this.known ??= [
      ...(this.tools.board ? [this.tools.board] : []),
      ...(this.tools.others?.() ?? []),
    ]);
  }

  /** The project asked for, else the conversation's own. */
  board(asked: unknown): AgentBoard {
    const wanted = typeof asked === "string" ? asked.trim() : "";
    if (!wanted) {
      if (!this.home) throw new Error(this.all().length ? WHICH_BOARD : NO_BOARD);
      return (this.used = this.home);
    }
    const all = this.all();
    const named = all.filter((b) => b.name.toLowerCase() === wanted.toLowerCase());
    const found =
      all.find((b) => b.projectId === wanted) ?? (named.length === 1 ? named[0] : undefined);
    if (found) return (this.used = found);
    throw new Error(
      named.length
        ? `Several projects are called "${wanted}". Use the id from list_projects.`
        : `There's no project "${wanted}" that this conversation can use. list_projects has the ones it can. ` +
            "The person can open others to agents under Projects in Karm. Those of another account only open in " +
            "conversations that are in one of its projects.",
    );
  }

  /** The board a card is on. */
  of(cardId: unknown): AgentBoard {
    const has = this.all().filter((b) => b.cards().some((c) => c.id === cardId));
    if (this.home && (has.includes(this.home) || !has.length)) return (this.used = this.home);
    if (has.length === 1) return (this.used = has[0]);
    throw new Error(
      has.length
        ? "Two projects have a card with this id, so it isn't clear which is meant."
        : this.all().length
          ? "There's no such card that this conversation can use."
          : NO_BOARD,
    );
  }

  /** Change a board: at once on the conversation's own, else once the person allows it. */
  change<T>(board: AgentBoard, what: string, run: () => T | Promise<T>): T | Promise<T> {
    if (board === this.home || !this.tools.mayChange) return run();
    return this.tools.mayChange(board, what).then(run);
  }

  nameOf = (projectId: string): string =>
    this.all().find((b) => b.projectId === projectId)?.name ?? "another project";
}

/** A board with one card on it, to read. */
export const onlyCard = (b: AgentBoard, id: string): AgentBoard => ({
  ...b,
  cards: () => b.cards().filter((c) => c.id === id),
});

interface Tool {
  name: string;
  description: string;
  properties: Record<string, unknown>;
  required?: string[];
  readOnly?: boolean;
  run(desk: Desk, args: Args): string | Promise<string>;
}

const quoted = (c: Card, me?: Account) => `"${oneLine(titleOf(c, me))}"`;

/** What a card waits for, on one line. */
function waitsOf(b: AgentBoard, c: Card, groups: Groups): string {
  const waits = groups.waits(c);
  if (!waits.length) return "";
  const names = waits.map(({ id, found }) =>
    found ? quoted(found.card, b.account()) : `a card you can't see (id: ${id})`,
  );
  return ` · waits for ${names.join(", ")}`;
}

const line = (b: AgentBoard, c: Card, assigned = "", more = "") =>
  `- [${columnLabel(b.columns(), c.column)}] ${c.kind === "epic" ? "EPIC " : ""}${titleOf(c, b.account())} (id: ${c.id})${assigned && ` assigned to ${assigned}`}${more}`;

const progressOf = (groups: Groups, id: string) => {
  const { done, total } = groups.progress(id);
  return total ? `${done} of ${total} finished` : "no cards yet";
};
/** Nobody can tell what's in an epic on boards they don't see. */
const PARTLY = "Progress counts only the cards in projects you can use.";

function describe(desk: Desk, b: AgentBoard, c: Card): string {
  const me = b.account();
  const groups = b.groups();
  const { title, description, links, comments } = cardText(c, me);
  const assigned = assignedTo(c, b.cards(), me);
  const epic = groups.find(c.parent);
  const waits = waitsOf(b, c, groups).replace(/^ · /, "");
  const inside = c.kind === "epic" ? groups.children(c.id) : [];
  return [
    [
      title,
      `id: ${c.id}`,
      b !== desk.home && `project: ${oneLine(b.name)}`,
      c.kind === "epic" && `epic: ${progressOf(groups, c.id)}`,
      `column: ${columnLabel(b.columns(), c.column)}`,
      assigned && `assigned to: ${assigned}`,
      c.parent &&
        `part of the epic: ${epic ? `${quoted(epic.card, me)} (id: ${epic.card.id})` : "one you can't see"}`,
      waits,
    ]
      .filter(Boolean)
      .join("\n"),
    description,
    inside.length > 0 &&
      `Cards in it:\n${inside.map((f) => cardLine(desk, b, f, groups)).join("\n")}\n${PARTLY}`,
    links && `Links:\n${links}`,
    comments(() => true),
    othersNote(c, me),
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** A card found on any of the boards; `here` is the one being looked at. */
function cardLine(desk: Desk, here: AgentBoard, f: Found, groups: Groups): string {
  const b = desk.all().find((x) => x.projectId === f.projectId) ?? here;
  const where = b === here ? "" : ` · in ${oneLine(b.name)}`;
  return line(
    b,
    f.card,
    assignedTo(f.card, b.cards(), b.account()),
    waitsOf(b, f.card, groups) + where,
  );
}

/** The columns people added, which may be empty. */
function otherColumns(b: AgentBoard): string[] {
  const columns = b.columns();
  if (columns.length === COLUMNS.length) return [];
  return [`Columns, in order: ${columns.map((c) => columnLabel(columns, c.id)).join(", ")}`];
}

function listCards(desk: Desk, a: Args): string {
  const wantedEpic = typeof a.epic === "string" && a.epic.trim();
  const b = wantedEpic ? desk.of(wantedEpic) : desk.board(a.project);
  const groups = b.groups();
  const me = b.account();
  const column = a.column === undefined ? undefined : findColumn(b.columns(), a.column);
  if (a.column !== undefined && !column)
    throw new Error(
      `No such column. This board has: ${b
        .columns()
        .map((c) => columnLabel(b.columns(), c.id))
        .join(", ")}.`,
    );
  const words =
    typeof a.search === "string" ? a.search.toLowerCase().split(/\s+/).filter(Boolean) : [];
  const ready = ({ card }: Found) =>
    card.column === "todo" &&
    (!card.assignees?.length || (!!me && card.assignees.includes(me.pubkey))) &&
    !groups.waits(card).length;
  let all: Found[];
  if (wantedEpic) {
    if (b.card(wantedEpic).kind !== "epic") throw new Error("That card isn't an epic.");
    all = groups.work(wantedEpic);
    if (typeof a.project === "string" && a.project.trim()) {
      const only = desk.board(a.project).projectId;
      all = all.filter((f) => f.projectId === only);
    }
  } else
    all = b.cards().map((card) => ({
      projectId: b.projectId,
      card,
      finished: isFinished(b.columns(), card.column),
    }));
  const matching = all.filter(
    (f) =>
      (!column || f.card.column === column.id) &&
      (a.ready !== true || (f.card.kind !== "epic" && ready(f))) &&
      words.every((w) => `${f.card.title} ${f.card.description}`.toLowerCase().includes(w)),
  );
  const withFinished = a.finished === true || (!!column && isFinished(b.columns(), column.id));
  const shown = matching.filter((f) => withFinished || !f.finished);
  const left = matching.length - shown.length;

  // By epic, in the order they first turn up; then what isn't in one.
  const sections = new Map<string, Found[]>();
  const into = (id: string) => sections.get(id) ?? sections.set(id, []).get(id)!;
  for (const f of shown)
    if (f.card.kind === "epic") into(f.card.id);
    else into(f.card.parent ?? "").push(f);
  const loose = sections.get("") ?? [];
  sections.delete("");
  const out: string[] = [];
  for (const [id, unordered] of sections) {
    const cards = groups.inOrder(unordered);
    const epic = groups.find(id);
    const where =
      epic && epic.projectId !== b.projectId ? ` · in ${oneLine(desk.nameOf(epic.projectId))}` : "";
    out.push(
      epic
        ? `EPIC ${oneLine(titleOf(epic.card, me))} (id: ${id}) · ${progressOf(groups, id)}${epic.finished ? " · closed" : ""}${where}`
        : "In an epic you can't see",
      ...cards.map((f) => cardLine(desk, b, f, groups)),
      "",
    );
  }
  if (loose.length) {
    if (sections.size) out.push("Not in an epic");
    out.push(...loose.map((f) => cardLine(desk, b, f, groups)), "");
  }
  if (!shown.length) out.push(all.length ? "No open cards match." : "The board is empty.", "");
  if (left)
    out.push(
      `${left} finished card${left === 1 ? " isn't" : "s aren't"} listed. Ask with finished: true.`,
    );
  if (sections.size) out.push(PARTLY);
  return [...out, ...otherColumns(b)].join("\n").trim();
}

/** The open card that's already there under this title. Agents try again when an answer gets lost. */
const already = (b: AgentBoard, title: unknown): Card | undefined => {
  const wanted = typeof title === "string" ? title.trim().toLowerCase() : "";
  return b
    .cards()
    .find((c) => c.title.trim().toLowerCase() === wanted && !isFinished(b.columns(), c.column));
};
const THERE = "An open card with this title is already there, so nothing was added.";
const MAX_AT_ONCE = 20;

function addCards(desk: Desk, a: Args): string | Promise<string> {
  const b = desk.board(a.project);
  const items = Array.isArray(a.cards) ? (a.cards as Args[]) : [];
  if (!items.length) throw new Error("Which cards?");
  if (items.length > MAX_AT_ONCE) throw new Error(`Add at most ${MAX_AT_ONCE} cards at once.`);
  if (a.epic && a.new_epic) throw new Error("Use either epic or new_epic.");
  const count = items.length + (a.new_epic ? 1 : 0);
  return desk.change(b, `add ${count} card${count === 1 ? "" : "s"} to`, () => {
    const was: Card[] = [];
    const made = b.addAll((add) => {
      const put = (card: NewCard): Card => {
        const there = already(b, card.title);
        if (there) was.push(there);
        return there ?? add(card);
      };
      const top = a.new_epic as Args | undefined;
      const epic = top && put({ title: top.title, description: top.description, kind: "epic" });
      if (epic && epic.kind !== "epic")
        throw new Error(`There's already a card called "${epic.title}" that isn't an epic.`);
      const cards: Card[] = [];
      for (const [i, item] of items.entries()) {
        const after = (Array.isArray(item?.after) ? item.after : []).map((x: unknown) => {
          const n = typeof x === "number" ? x : /^\d{1,2}$/.test(String(x)) ? Number(x) : undefined;
          if (n === undefined) return x;
          if (n < 1 || n > i)
            throw new Error(`Card ${i + 1} can only wait for cards before it in the list.`);
          return cards[n - 1].id;
        });
        cards.push(
          put({
            title: item?.title,
            description: item?.description,
            parent: epic?.id ?? a.epic,
            after,
          }),
        );
      }
      return [...(epic ? [epic] : []), ...cards];
    });
    const fresh = made.filter((c) => !was.includes(c));
    return [
      fresh.length > 0 && `Added.\n${fresh.map((c) => line(b, c)).join("\n")}`,
      was.length > 0 &&
        `Already there under the same title, and left as they are:\n${was.map((c) => line(b, c)).join("\n")}`,
    ]
      .filter(Boolean)
      .join("\n");
  });
}

const TOOLS: Tool[] = [
  {
    name: "list_projects",
    description:
      "List the person's projects whose boards this conversation can use, and who else sees them. " +
      "Use it before working on another project's cards.",
    properties: {},
    readOnly: true,
    run: (d) =>
      d
        .all()
        .map((b) => {
          const open = b.cards().filter((c) => !isFinished(b.columns(), c.column));
          const epics = open.filter((c) => c.kind === "epic").length;
          return (
            `- ${oneLine(b.name)} (id: ${b.projectId})${b === d.home ? " · this conversation's own" : ""} · ` +
            `${b.shared() ? "other people see it" : "only the person sees it"} · ` +
            `${open.length - epics} open cards${epics ? `, ${epics} epics` : ""}`
          );
        })
        .join("\n") || NO_BOARD,
  },
  {
    name: "list_cards",
    description:
      "List a board's open cards by epic, with their columns, ids, who they're assigned to and what they " +
      "wait for. With epic: the cards in that epic, in every project you can use.",
    properties: {
      project: PROJECT,
      epic: str("Only this epic's cards, by its id"),
      column: str("Only this column"),
      search: str("Only cards with these words in the title or description"),
      ready: {
        type: "boolean",
        description:
          "Only cards that can be started now: in To do, not someone else's, and not waiting for another card",
      },
      finished: { type: "boolean", description: "Also list finished cards" },
    },
    readOnly: true,
    run: listCards,
  },
  {
    name: "get_card",
    description:
      "Read one card: its description, links, comments, its epic and what it waits for. For an epic: its cards too.",
    properties: { card_id: CARD_ID },
    required: ["card_id"],
    readOnly: true,
    run: (d, a) => {
      const b = d.of(a.card_id);
      return describe(d, b, b.card(a.card_id));
    },
  },
  {
    name: "take_card",
    description:
      "On a board shared with other people: assign a card that isn't assigned to anyone to the person you " +
      "work for, so everyone sees whose it is. Do it before you start on it, only when they asked you to " +
      "work on it or to pick something up. Cards assigned only to someone else can't be taken.",
    properties: { card_id: CARD_ID },
    required: ["card_id"],
    run: (d, a) => {
      const b = d.of(a.card_id);
      return d.change(b, `take ${quoted(b.card(a.card_id))} in`, async () => {
        const card = await b.take(a.card_id);
        return `Taken.\n${line(b, card, assignedTo(card, b.cards(), b.account()))}`;
      });
    },
  },
  {
    name: "add_card",
    description:
      "Add a card to To do, in this project or another one. Use it for work that should be done later, not for notes. " +
      "Put it in the project whose work it changes.",
    properties: {
      title: str("Short title"),
      description: str("What needs doing (markdown)"),
      project: PROJECT,
      epic: str("The epic it's part of, by its id. It may be on another project's board"),
      after: AFTER,
      kind: {
        type: "string",
        enum: ["card", "epic"],
        description:
          "An epic holds other cards. Its description says what they have in common: the goal, decisions, what to read first",
      },
    },
    required: ["title"],
    run: (d, a) => {
      const b = d.board(a.project);
      const there = already(b, a.title);
      if (there) return `${THERE}\n${line(b, there)}`;
      return d.change(b, "add a card to", () => {
        const card = b.add({
          title: a.title,
          description: a.description,
          ...(a.kind === "epic" ? { kind: "epic" } : {}),
          parent: a.epic,
          after: a.after,
        });
        return `Added.\n${line(b, card, "", waitsOf(b, card, b.groups()))}`;
      });
    },
  },
  {
    name: "add_cards",
    description:
      `Add up to ${MAX_AT_ONCE} cards to one project at once, all or none, in an epic that's there or a new one. Use it ` +
      "to split work up once the person agreed to the plan.",
    properties: {
      project: PROJECT,
      epic: str("The epic they're all part of, by its id"),
      new_epic: {
        type: "object",
        description: "Or make this epic for them",
        properties: {
          title: str("Short title"),
          description: str(
            "What its cards have in common: the goal, decisions, what to read first",
          ),
        },
        required: ["title"],
      },
      cards: {
        type: "array",
        items: {
          type: "object",
          properties: {
            title: str("Short title, without a number or the epic's name"),
            description: str("What needs doing (markdown)"),
            after: {
              type: "array",
              items: { type: "string" },
              description:
                "What has to be finished first: ids of cards, or the place in this list of an earlier one, such as 1",
            },
          },
          required: ["title"],
        },
      },
    },
    required: ["cards"],
    run: addCards,
  },
  {
    name: "update_card",
    description:
      "Change a card's title, description, epic or what it waits for. If it's assigned to someone else, leave those as " +
      "they are and comment instead, unless the person you work for asks you to change them.",
    properties: {
      card_id: CARD_ID,
      title: str("New title"),
      description: str("New description"),
      epic: str("The epic it's part of, by its id. Empty to take it out of its epic"),
      after: { ...AFTER, description: `${AFTER.description}. Replaces the list; empty for none` },
      kind: {
        type: "string",
        enum: ["card", "epic"],
        description: "Make it an epic, or a card again",
      },
    },
    required: ["card_id"],
    run: (d, a) => {
      const b = d.of(a.card_id);
      return d.change(b, `change ${quoted(b.card(a.card_id))} in`, () => {
        const card = b.update(a.card_id, {
          title: a.title,
          description: a.description,
          ...(a.epic === undefined ? {} : { parent: a.epic }),
          ...(a.after === undefined ? {} : { after: a.after }),
          ...(a.kind === undefined ? {} : { kind: a.kind }),
        });
        return `Changed.\n${line(b, card, "", waitsOf(b, card, b.groups()))}`;
      });
    },
  },
  {
    name: "comment_on_card",
    description:
      "Write a comment on a card. Keep it to a line or two that says what happened; put longer findings in a doc and link it.",
    properties: { card_id: CARD_ID, text: str("The comment (markdown)") },
    required: ["card_id", "text"],
    run: (d, a) => {
      const b = d.of(a.card_id);
      return d.change(b, `comment on ${quoted(b.card(a.card_id))} in`, () => {
        b.comment(a.card_id, a.text);
        return "Comment added.";
      });
    },
  },
  {
    name: "move_card",
    description:
      "Move a card: doing when you start on it, review when you've finished and the person should look. " +
      "Boards can have other columns too (list_cards names them); use those only if the person asks. " +
      "Only the person moves cards to done, or to a column after it.",
    properties: {
      card_id: CARD_ID,
      column: str("todo, doing, review, or the name of another column on this board"),
    },
    required: ["card_id", "column"],
    run: (d, a) => {
      const b = d.of(a.card_id);
      return d.change(
        b,
        `move ${quoted(b.card(a.card_id))} in`,
        () => `Moved.\n${line(b, b.move(a.card_id, a.column))}`,
      );
    },
  },
  {
    name: "link_to_card",
    description:
      "Link a doc (a markdown file in the folder of the card's project, by its path) or a web address to a card.",
    properties: {
      card_id: CARD_ID,
      target: str("Path of a markdown file in the project's folder, or an https:// address"),
      title: str("What to call the link"),
    },
    required: ["card_id", "target"],
    run: (d, a) => {
      const b = d.of(a.card_id);
      return d.change(b, `add a link to ${quoted(b.card(a.card_id))} in`, () => {
        b.link(a.card_id, a.target, a.title);
        return "Linked.";
      });
    },
  },
];

const BOARD_INSTRUCTIONS =
  "The board of the Karm project this conversation is about. Use it when work belongs to a card: " +
  "move the card to doing when you start, comment briefly on what happened, and move it to review " +
  "when you're finished. If other people share the board, only move cards assigned to the person you " +
  "work for. You may work on someone else's when asked, but leave it in its column, and comment on it rather than changing its title or description. When you're asked to " +
  "pick something up, choose one that isn't assigned and take_card it first. Don't add cards the person didn't ask for, and look for an existing one first. When work splits into three or more cards, " +
  "group them in an epic. To find something to start on, use list_cards with ready. You may be able to use the person's other " +
  "projects too (list_projects): keep to this one unless the work concerns them, and don't repeat on a board others see what " +
  "you read on one they may not. In a git repository, put notes and " +
  "research in the project's .karm/ folder, which git ignores, unless they're meant to be committed.";
/** Agents read the tools once, when they start; the person can add the conversation to a project later. */
const NO_BOARD_INSTRUCTIONS =
  "This conversation isn't in a Karm project yet, so the board tools (list_cards, add_card and so on) " +
  "have no board of their own to work on. If the person asks for cards, tasks or tickets on a board, name one of the " +
  "projects from list_projects, or try the tool without: that works as soon as they've added the conversation to a " +
  "project. Otherwise leave these tools alone.";
const WHICH_BOARD =
  "This conversation isn't in a project of its own. Say which project (list_projects has them), or ask the person to add " +
  "the conversation to one with the folder button (“Add to project”) at the top of it in Karm.";
const NO_BOARD =
  "This conversation isn't in a project, so it has no board. Ask the person to add it to one with " +
  "the folder button (“Add to project”) at the top of the conversation in Karm, then try again.";
const NOTIFY_INSTRUCTIONS =
  "Use notify_user to send the person a notification on all their devices when something needs " +
  "their attention or you finish a long task. Keep it to a title and a line or two, and never " +
  "put passwords, keys or other secrets in it.";
const NOTIFY_TOOL = {
  name: "notify_user",
  description:
    "Send the person a notification on all their devices. Use it when you need their attention, " +
    "finish a long task, or a scheduled task ends. Keep it short; never include secrets.",
  properties: {
    title: str("Short title, e.g. 'Scheduled task finished'"),
    body: str("One or two lines about what happened"),
  },
  required: ["title"],
};

/**
 * The names Claude Code gives these tools; Karm allows them without asking. For
 * the Drive tools that's because Karm then asks itself, whatever the agent does.
 */
const CLAUDE_NAMES = new Set(
  [...TOOLS, NOTIFY_TOOL, ...DRIVE_TOOLS]
    .map((t) => t.name)
    .map((name) => `mcp__${MCP_NAME}__${name}`),
);

/**
 * Is this permission question about one of our own tools? The name alone
 * isn't enough: a shell command's title is the command itself, so the kind has
 * to be a plain tool too.
 */
export function isKarmTool(toolCall: { title?: string; kind?: string } | undefined): boolean {
  return (
    !!toolCall && CLAUDE_NAMES.has(toolCall.title ?? "") && (toolCall.kind ?? "other") === "other"
  );
}

export const TOOL_NAMES = [...TOOLS.map((t) => t.name), NOTIFY_TOOL.name];

interface McpMessage {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

/** What an agent should know about the person allowing its changes. */
function newsOf(board: AgentBoard, changed: boolean): string {
  const no = board.news?.();
  if (!no) return "";
  return [
    changed && "\n\nThe others on this board see it once the person allows it in Karm.",
    no.length > 0 &&
      `\n\nThe person said no to this, and it was undone. Don't try it again unless they ask you to:\n${no.map((n) => `- ${n}`).join("\n")}`,
  ]
    .filter(Boolean)
    .join("");
}

/** Answer one MCP message; null when there's nothing to say (a notification). */
export function answerMcp(tools: AgentTools, msg: McpMessage): object | null | Promise<object> {
  if (msg.id === undefined || msg.id === null) return null;
  const reply = (body: object) => ({ jsonrpc: "2.0", id: msg.id, ...body });
  const available = [...TOOLS, NOTIFY_TOOL, ...(tools.drive ? DRIVE_TOOLS : [])];
  switch (msg.method) {
    case "initialize":
      return reply({
        result: {
          protocolVersion: msg.params?.protocolVersion ?? "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: MCP_NAME, version: "0.1.0" },
          instructions: [
            tools.board ? BOARD_INSTRUCTIONS : NO_BOARD_INSTRUCTIONS,
            NOTIFY_INSTRUCTIONS,
            tools.drive && DRIVE_INSTRUCTIONS,
          ]
            .filter(Boolean)
            .join(" "),
        },
      });
    case "ping":
      return reply({ result: {} });
    case "tools/list":
      return reply({
        result: {
          tools: available.map((t) => ({
            name: t.name,
            description: t.description,
            inputSchema: {
              type: "object",
              properties: t.properties,
              required: t.required ?? [],
            },
            annotations: {
              readOnlyHint: "readOnly" in t ? !!t.readOnly : false,
              destructiveHint: false,
            },
          })),
        },
      });
    case "tools/call": {
      const args = (msg.params?.arguments as Record<string, unknown>) ?? {};
      const say = (text: string, isError = false) =>
        reply({ result: { content: [{ type: "text", text }], isError } });
      try {
        if (msg.params?.name === NOTIFY_TOOL.name) {
          const sent = tools.notify({
            title: typeof args.title === "string" ? args.title : "",
            ...(typeof args.body === "string" ? { body: args.body } : {}),
          });
          if (sent.devices > 0)
            return say(
              `Notification sent to ${sent.devices} connected device${sent.devices === 1 ? "" : "s"}.`,
            );
          return say(
            "No devices are connected right now; the notification will appear when one reconnects.",
          );
        }
        if (tools.drive && DRIVE_TOOLS.some((t) => t.name === msg.params?.name))
          return tools.drive(String(msg.params!.name), args).then(
            (text) => say(text),
            (e: Error) => say(e.message, true),
          );
        const tool = TOOLS.find((t) => t.name === msg.params?.name);
        if (!tool) return reply({ error: { code: -32602, message: "No such tool" } });
        const desk = new Desk(tools);
        if (!desk.all().length) return say(NO_BOARD, true);
        const said = tool.run(desk, args);
        const withNews = (text: string) =>
          text + (desk.used ? newsOf(desk.used, !("readOnly" in tool)) : "");
        return typeof said === "string"
          ? say(withNews(said))
          : said.then(
              (text) => say(withNews(text)),
              (e: Error) => say(e.message, true),
            );
      } catch (e) {
        return say((e as Error).message, true);
      }
    }
    default:
      return reply({ error: { code: -32601, message: "Method not found" } });
  }
}

export const newToken = () => randomBytes(32).toString("base64url");
