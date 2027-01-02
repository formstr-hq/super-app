/**
 * An organization's projects on this computer. It isn't a member: it has none of
 * the organization's keys, and not the person's either. Their Karm app reads the
 * board, hands over the cards, and gets back what agents here would like to
 * change. The app asks the person, signs as them, and hands over the cards again.
 *
 * So nothing here talks to a relay, and nothing said here is sent by itself.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { KanbanBoard, KanbanCard, KanbanComment } from "@formstr/kanban-sdk";

import type { BoardStore, Card } from "./boards.js";
import type { ProjectStore } from "./projects.js";
import {
  applyRemote,
  changedFields,
  columnsOn,
  commentTags,
  draftOf,
  FIELDS,
  fieldsOf,
  GROUPING,
  readRemote,
  withRanks,
  type Field,
  type RemoteCard,
  type Synced,
} from "./sharedCards.js";

/** Something an agent here would like to change, for the app to ask about and sign. */
export interface OrgRequest {
  /** The same as long as it asks for the same. */
  id: string;
  cardId: string;
  /** "status": whose it is and where it stands. "content": what it says. */
  kind: "create" | "status" | "content" | "comment" | "delete";
  draft?: Record<string, unknown>;
  comment?: { id: string; content: string; extraTags: string[][] };
}

interface Brought {
  requests: OrgRequest[];
  /** Cards an agent here is working on. */
  working: string[];
}

interface State {
  agreed: Record<string, Synced>;
  people: string[];
  admins: string[];
  /** When the app last handed the cards over. */
  at?: string;
  removed?: boolean;
  deleted?: boolean;
}

const STATUS: Field[] = ["place", "assignees", "agent", "review"];
const CONTENT = FIELDS.filter((f) => !STATUS.includes(f));
const HEX = /^[0-9a-f]{64}$/;
const keysOf = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((p): p is string => typeof p === "string" && HEX.test(p))
    : [];
const idOf = (...what: unknown[]) =>
  createHash("sha256").update(JSON.stringify(what)).digest("hex").slice(0, 32);

export class OrgCards {
  /** By project, in the order they came. */
  private readonly saidNo = new Map<string, string[]>();

  constructor(
    private readonly deps: {
      dir: string;
      projects: ProjectStore;
      boards: BoardStore;
      changed: (projectId: string) => void;
    },
  ) {}

  /**
   * The cards as everyone has them, from the person's app. Answers with what's
   * different here. What was `denied` goes back to how everyone has it. So does
   * what was `sent`: if somebody changed it since, theirs is the newer one.
   */
  bring(projectId: string, params: Record<string, unknown>): Brought {
    const { projects, boards } = this.deps;
    const project = projects.find(projectId);
    const me = projects.accountOf(projectId);
    if (!project.shared?.org) throw new Error("This project isn't in an organization.");
    if (!me) throw new Error("Your account in this project was removed from this computer.");
    if (params.account !== me.pubkey)
      throw new Error("This project belongs to another account on this computer.");
    const state = this.state(projectId);
    if (params.removed || params.deleted) {
      const deleted = !!params.deleted;
      // Said once: the app looks again whenever something changes here.
      if (!state.removed || !!state.deleted !== deleted) {
        this.save(projectId, { ...state, removed: true, deleted });
        this.deps.changed(projectId);
      }
      return { requests: [], working: [] };
    }

    const denied = new Set(Array.isArray(params.denied) ? params.denied : []);
    const sent = new Set(Array.isArray(params.sent) ? params.sent : []);
    const board = boardFrom(project.shared.coordinate, params.board);
    const remote = readRemote(
      board,
      (params.cards ?? []) as KanbanCard[],
      (params.comments ?? []) as KanbanComment[],
    );
    const there = new Map(remote.map((r) => [r.id, r]));
    const was = JSON.stringify(boards.get(projectId));
    boards.replaceColumns(projectId, columnsOn(board));

    /** An older app refuses changes with these in them. They wait here until it's updated. */
    const waits = params.grouping === true ? [] : GROUPING;
    const agreed = { ...state.agreed };
    const requests: OrgRequest[] = [];
    /** Asks for it, unless the person said no. */
    const wanted = (request: OrgRequest, title: string): boolean => {
      if (denied.has(request.id)) {
        this.saidNo.set(projectId, [...this.denials(projectId), noTo(request, title)]);
        return false;
      }
      requests.push(request);
      return true;
    };
    /** As everyone has it, with what's still being asked for on top. */
    const incoming = new Map<string, RemoteCard>(there);
    const here: Card[] = [];
    for (const card of placed(boards.get(projectId).cards)) {
      const r = there.get(card.id);
      const fields = fieldsOf(card);
      const comments = (known: Set<string>) =>
        card.comments.filter((c) => {
          // Only what was written here: other people's came from the board.
          if (known.has(c.id) || (c.account && c.account.pubkey !== me.pubkey)) return true;
          const comment = { id: c.id, content: c.text, extraTags: commentTags(c, me) };
          return wanted(
            { id: idOf(card.id, comment), cardId: card.id, kind: "comment", comment },
            card.title,
          );
        });

      if (!r) {
        // Everyone had it, but the app's relay doesn't just now.
        if (agreed[card.id]) {
          here.push(card);
          continue;
        }
        const agent = card.author?.agent;
        const { extraTags, ...rest } = draftOf(
          fields,
          FIELDS.filter((f) => !waits.includes(f)),
          card,
          me,
        );
        const draft = {
          ...rest,
          extraTags: [
            ...extraTags.filter((t) => t.length > 1),
            ["karm-created", card.createdAt],
            ...(agent ? [["karm-author", agent]] : []),
          ],
        };
        if (
          wanted({ id: idOf(card.id, draft), cardId: card.id, kind: "create", draft }, card.title)
        )
          here.push({ ...card, comments: comments(new Set()) });
        continue;
      }
      if (r.removed) continue;

      const changed = changedFields(fields, agreed[card.id]?.fields ?? r.fields, r.fields);
      const asked: Field[] = [];
      for (const [kind, group] of [
        ["status", STATUS],
        ["content", CONTENT],
      ] as const) {
        const own = changed.filter((f) => group.includes(f) && !waits.includes(f));
        if (!own.length) continue;
        const draft = draftOf(fields, own, card, me);
        const id = idOf(card.id, draft);
        if (!sent.has(id) && wanted({ id, cardId: card.id, kind, draft }, card.title))
          asked.push(...own);
      }
      asked.push(...changed.filter((f) => waits.includes(f)));
      if (asked.length)
        incoming.set(card.id, {
          ...r,
          // Still ours, so the record of which agent wrote it stays.
          ...(asked.includes("title") ? { titleBy: { account: me } } : {}),
          ...(asked.includes("description") ? { descriptionBy: { account: me } } : {}),
          fields: {
            ...r.fields,
            ...Object.fromEntries(asked.map((f) => [f, fields[f]])),
          },
        });
      const known = new Set([...(agreed[card.id]?.comments ?? []), ...r.comments.map((c) => c.id)]);
      here.push({ ...card, comments: comments(known) });
    }

    // Deleted here. Denied: it comes back from what everyone has.
    const ids = new Set(here.map((c) => c.id));
    const going = new Set<string>();
    for (const id of Object.keys(agreed)) {
      const r = there.get(id);
      if (ids.has(id) || !r || r.removed) continue;
      if (wanted({ id: idOf(id, "delete"), cardId: id, kind: "delete" }, r.fields.title))
        going.add(id);
    }

    for (const r of remote) {
      if (r.removed) delete agreed[r.id];
      else agreed[r.id] = { fields: r.fields, comments: r.comments.map((c) => c.id) };
    }
    const next = applyRemote(
      here,
      here,
      [...incoming.values()].filter((r) => !going.has(r.id)),
      me,
    );
    boards.replace(projectId, next);
    this.save(projectId, {
      agreed,
      people: board.participants,
      admins: board.admins,
      at: new Date().toISOString(),
    });
    if (JSON.stringify(boards.get(projectId)) !== was || state.removed)
      this.deps.changed(projectId);
    const working = boards
      .get(projectId)
      .cards.filter((c) => c.sessionId && Date.parse(c.workingUntil ?? "") > Date.now())
      .map((c) => c.id);
    return { requests, working };
  }

  /**
   * The project becomes one in an organization. `before` is what both sides last
   * agreed on, if it was shared: what's on both stays as it is there, as people
   * went on with it. Only who moves it may have changed it since it was copied.
   */
  adopt(
    projectId: string,
    shared: { coordinate: string; org: string },
    before: Record<string, Synced>,
    params: Record<string, unknown>,
  ): Brought {
    const { projects, boards } = this.deps;
    const old = projects.find(projectId).shared;
    const there = new Map(
      readRemote(
        boardFrom(shared.coordinate, params.board),
        (params.cards ?? []) as KanbanCard[],
        (params.comments ?? []) as KanbanComment[],
      ).map((r) => [r.id, r]),
    );
    const here = new Map(boards.get(projectId).cards.map((c) => [c.id, c]));
    const agreed = Object.fromEntries(
      Object.entries(before).flatMap(([id, a]): [string, Synced][] => {
        const r = there.get(id);
        if (!r) return [];
        const newer = params.moving === true && (here.get(id)?.updatedAt ?? "") > r.updatedAt;
        const said = new Set(r.comments.map((c) => c.id));
        const comments = a.comments.filter((c) => said.has(c));
        return [[id, { fields: newer ? r.fields : a.fields, comments }]];
      }),
    );
    this.save(projectId, { agreed, people: [], admins: [] });
    projects.setShared(projectId, { ...shared, key: "" });
    try {
      return this.bring(projectId, params);
    } catch (e) {
      projects.setShared(projectId, old);
      this.forget(projectId);
      throw e;
    }
  }

  denials = (projectId: string): string[] => this.saidNo.get(projectId) ?? [];

  /** Who is on it, as the app last said. Undefined before that. */
  people(projectId: string): string[] | undefined {
    const { at, admins, people } = this.state(projectId);
    return at ? [...admins, ...people] : undefined;
  }
  admins = (projectId: string): string[] => this.state(projectId).admins;

  status(projectId: string): { waiting: boolean; removed?: boolean; deleted?: boolean } {
    const { removed, deleted } = this.state(projectId);
    if (removed) return { waiting: false, removed, ...(deleted ? { deleted } : {}) };
    return { waiting: this.waiting(projectId).length > 0 };
  }

  /** Cards with something on them that everyone doesn't have yet. */
  waiting(projectId: string): string[] {
    const { agreed } = this.state(projectId);
    const me = this.deps.projects.accountOf(projectId);
    const { cards } = this.deps.boards.get(projectId);
    const here = new Set(cards.map((c) => c.id));
    return [
      ...Object.keys(agreed).filter((id) => !here.has(id)),
      ...cards
        .filter((card) => {
          const a = agreed[card.id];
          if (!a) return true;
          const fields = fieldsOf(card);
          const known = new Set(a.comments);
          return (
            changedFields(fields, a.fields, a.fields).length > 0 ||
            card.comments.some(
              (c) => !known.has(c.id) && (!c.account || c.account.pubkey === me?.pubkey),
            )
          );
        })
        .map((c) => c.id),
    ];
  }

  /** What everyone had, for when the bot takes over from the app, or the other way round. */
  agreed = (projectId: string): Record<string, Synced> => this.state(projectId).agreed;
  resume(projectId: string, agreed: Record<string, Synced>): void {
    this.save(projectId, { agreed, people: [], admins: [] });
  }

  forget(projectId: string): void {
    rmSync(this.file(projectId), { force: true });
  }

  private state(projectId: string): State {
    const file = this.file(projectId);
    if (!existsSync(file)) return { agreed: {}, people: [], admins: [] };
    return JSON.parse(readFileSync(file, "utf8")) as State;
  }

  private save(projectId: string, state: State): void {
    mkdirSync(this.deps.dir, { recursive: true, mode: 0o700 });
    const file = this.file(projectId);
    writeFileSync(`${file}.tmp`, JSON.stringify(state) + "\n", { mode: 0o600 });
    renameSync(`${file}.tmp`, file);
  }

  private file(projectId: string): string {
    if (!/^[\w-]+$/.test(projectId)) throw new Error("That project no longer exists.");
    return join(this.deps.dir, `${projectId}.json`);
  }
}

const noTo = ({ kind, comment }: OrgRequest, title: string): string =>
  ({
    create: `adding the card "${title}"`,
    status: `changing where "${title}" stands`,
    content: `changing "${title}"`,
    comment: `your comment on "${title}": ${JSON.stringify(comment?.content.slice(0, 200))}`,
    delete: `deleting "${title}"`,
  })[kind];

/** A place for cards that were added or moved here. Nobody is asked about the others'. */
const placed = (cards: Card[]): Card[] =>
  withRanks(cards).map((c, i) => (cards[i].rank === undefined ? c : cards[i]));

/** Only what's needed to read the cards. Keys aren't taken, whatever is sent. */
function boardFrom(coordinate: string, raw: unknown): KanbanBoard {
  const { columns, admins, participants } = (raw ?? {}) as Partial<KanbanBoard>;
  const [, pubkey, id] = coordinate.split(":");
  return {
    id,
    pubkey,
    eventId: "",
    title: "",
    description: "",
    columns: Array.isArray(columns) ? columns : [],
    admins: keysOf(admins),
    participants: keysOf(participants),
    legacyViewers: [],
    baked: 0,
    noZap: true,
    createdAt: 0,
    legacy: false,
    isPrivate: true,
    rawTags: [],
  };
}
