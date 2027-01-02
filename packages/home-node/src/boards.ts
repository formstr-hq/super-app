/**
 * A board for each project: cards that say what's to be done, what's being
 * done, and what's waiting for the person to look at.
 *
 * Kept on this computer, one file per project in `boards/` next to
 * `projects.json`. The fields follow Formstr Kanban's cards, so a board can be
 * published there when sharing arrives.
 */
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { Account, Author } from "./authors.js";
import { checkColumns, readColumns, type Column, type FixedColumn } from "./columns.js";
import { cleanAfter, cleanParent, type Place } from "./epics.js";

export interface CardLink {
  id: string;
  /** A file in the project's folder, or a web address (Formstr Pages included). */
  kind: "doc" | "web";
  target: string;
  title?: string;
  /** Whose link it is, in a project with an account. */
  account?: Account;
}

/** Where a recording was saved in Formstr Drive: enough for any device to fetch and stream it. */
export interface DriveFileRef {
  /** NIP-FS file id (the event's `d` tag). */
  id?: string;
  name: string;
  /** Older app-shaped copies only. New uploads use `blobHash` + `chunkSize`. */
  hash?: string;
  size: number;
  type: string;
  folder: string;
  uploadedAt: number;
  server: string;
  servers?: string[];
  encryptionKey: string;
  encryptionAlgorithm?: string;
  blobHash?: string;
  chunkSize?: number;
  unencryptedFileHash?: string;
  previewHash?: string;
}

/** A video, image or sound a comment names, on this computer or in Formstr Drive. */
export interface CardMedia {
  name: string;
  kind: "video" | "image" | "audio";
  mime: string;
  /** Relative to the project's folder, while the file is on this computer. */
  path?: string;
  size?: number;
  /** Local file mtime (ms), so a re-recorded file isn't mistaken for its old Drive copy. */
  modifiedAt?: number;
  /** Set once the recording has been uploaded to Formstr Drive. */
  drive?: DriveFileRef;
}

/** A Drive copy saved for one comment on a card; shared with the board (key included). */
export interface CardRecording extends CardMedia {
  commentId: string;
  drive: DriveFileRef;
}

export interface CardComment {
  id: string;
  /** Who wrote it. "karm" is the home node saying what happened. */
  by: "person" | "agent" | "karm";
  name: string;
  /** The account it was written as; for an agent or Karm, the one it works for. */
  account?: Account;
  text: string;
  at: string;
  /** Written while reviewing the card, in this conversation. */
  review?: string;
  /** A review comment that the agent doing the work has been given. */
  sent?: boolean;
  /** Media named in the comment, derived for display (local files + saved Drive copies). */
  media?: CardMedia[];
}

/** The latest review of a card: another agent looking at the work, in a conversation of its own. */
export interface CardReview {
  agent: string;
  sessionId: string;
  /** Who asked for it. */
  account?: Account;
}

export interface Card {
  id: string;
  title: string;
  description: string;
  /** Who added it. Not known for older cards, or a person in a project without an account. */
  author?: Author;
  /** Others who changed its title or description since. */
  editors?: Author[];
  /**
   * Whose words the title and the details are now. A person who saves one makes
   * it theirs; an agent's change only adds it, so it can't pass on someone
   * else's text as its person's. Unset if not known, like `author`.
   */
  titleBy?: Author[];
  descriptionBy?: Author[];
  /** An epic holds other cards (epics.ts). Unset: an ordinary card. */
  kind?: "epic";
  /** The epic it's part of, which may be on another project's board. */
  parent?: string;
  /** Cards that have to be finished first, on any board. */
  after?: string[];
  /** The id of one of the board's columns. */
  column: string;
  /** The people it's assigned to, by public key, on a shared board. Starts nothing on anyone's computer. */
  assignees?: string[];
  /** Its place in the column on a shared board (sharedCards.ts). Unset until it's worked out. */
  rank?: number;
  /** The agent it was given to, and the conversation it's working in. */
  agent?: string;
  sessionId?: string;
  /** The agent's name and model, for people whose computers don't have it. */
  agentName?: string;
  model?: string;
  /** Whose agent it is: the project's account on the computer it runs on. */
  runFor?: Account;
  /**
   * Its agent is working on it right now, as far as anyone knows until then.
   * Only on shared boards, for people whose computers don't run it.
   */
  workingUntil?: string;
  review?: CardReview;
  /** Every conversation that has reviewed it: what they write on it are findings. */
  reviewedIn?: string[];
  links: CardLink[];
  comments: CardComment[];
  /** Drive copies of recordings on this card's comments; synced with shared boards. */
  recordings?: CardRecording[];
  createdAt: string;
  updatedAt: string;
}

export interface Board {
  /** In display order: a column is its cards, in this order. */
  cards: Card[];
  /** From left to right. */
  columns: Column[];
}

interface BoardFile extends Omit<Board, "columns"> {
  /** Not there until someone changes them. */
  columns?: Column[];
  /** Conversations that have this board's tools. */
  sessions: string[];
  /** Who each of them works for; null for nobody in particular. Not known for older ones. */
  workFor?: Record<string, Account | null>;
}

export const MAX = { title: 200, description: 20_000, comment: 8000, target: 2000 } as const;
const MAX_CARDS = 1000;
const MAX_COMMENTS = 200;
const MAX_LINKS = 50;
const MAX_REVIEWS = 50;
const MAX_SESSIONS = 500;
const MAX_EDITORS = 50;
const MAX_ASSIGNEES = 50;
const MAX_MEDIA = 20;

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

const now = () => new Date().toISOString();

const PUBKEY = /^[0-9a-f]{64}$/;
/** People on a card, always in the same order, so two copies can be compared. */
export const cleanAssignees = (pubkeys: string[] = []): string[] =>
  [...new Set(pubkeys.filter((p) => PUBKEY.test(p)))].sort().slice(0, MAX_ASSIGNEES);

function text(value: unknown, field: keyof typeof MAX): string {
  const v = typeof value === "string" ? value.trim() : "";
  if (v.length > MAX[field]) throw new Error(`That ${field} is too long.`);
  return v;
}

const HEX64 = /^[0-9a-f]{64}$/i;
export const cleanDriveRef = (value: unknown): DriveFileRef | undefined => {
  if (!value || typeof value !== "object") return undefined;
  const v = value as Record<string, unknown>;
  const hash = typeof v.hash === "string" && HEX64.test(v.hash) ? v.hash.toLowerCase() : undefined;
  const blobHash =
    typeof v.blobHash === "string" && HEX64.test(v.blobHash) ? v.blobHash.toLowerCase() : undefined;
  const key = typeof v.encryptionKey === "string" ? v.encryptionKey.toLowerCase() : "";
  const server = typeof v.server === "string" ? v.server.trim() : "";
  const name = typeof v.name === "string" ? v.name.trim().slice(0, MAX.title) : "";
  if ((!hash && !blobHash) || !HEX64.test(key) || !name) return undefined;
  if (!/^https?:\/\/\S+$/i.test(server) || server.length > 500) return undefined;
  const size = typeof v.size === "number" && Number.isFinite(v.size) && v.size >= 0 ? v.size : 0;
  const uploadedAt =
    typeof v.uploadedAt === "number" && Number.isFinite(v.uploadedAt) ? v.uploadedAt : Date.now();
  const type =
    typeof v.type === "string" && v.type.trim()
      ? v.type.trim().slice(0, 120)
      : "application/octet-stream";
  const folder =
    typeof v.folder === "string" && v.folder.startsWith("/") ? v.folder.slice(0, 500) : "/";
  const unencryptedFileHash =
    typeof v.unencryptedFileHash === "string" && HEX64.test(v.unencryptedFileHash)
      ? v.unencryptedFileHash.toLowerCase()
      : undefined;
  const previewHash =
    typeof v.previewHash === "string" && HEX64.test(v.previewHash)
      ? v.previewHash.toLowerCase()
      : undefined;
  const chunkSize =
    typeof v.chunkSize === "number" && Number.isInteger(v.chunkSize) && v.chunkSize > 0
      ? v.chunkSize
      : undefined;
  const servers = Array.isArray(v.servers)
    ? v.servers.filter(
        (s): s is string => typeof s === "string" && /^https?:\/\/\S+$/i.test(s) && s.length <= 500,
      )
    : undefined;
  const id = typeof v.id === "string" && /^[\w-]{1,100}$/.test(v.id) ? v.id : undefined;
  const algorithm =
    typeof v.encryptionAlgorithm === "string" ? v.encryptionAlgorithm.slice(0, 40) : undefined;
  return {
    ...(id ? { id } : {}),
    name,
    ...(hash ? { hash } : {}),
    size,
    type,
    folder,
    uploadedAt,
    server,
    ...(servers?.length ? { servers } : {}),
    encryptionKey: key,
    ...(algorithm ? { encryptionAlgorithm: algorithm } : {}),
    ...(blobHash ? { blobHash } : {}),
    ...(chunkSize !== undefined ? { chunkSize } : {}),
    ...(unencryptedFileHash ? { unencryptedFileHash } : {}),
    ...(previewHash ? { previewHash } : {}),
  };
};

export const cleanMedia = (value: unknown): CardMedia => {
  if (!value || typeof value !== "object") throw new Error("Which recording?");
  const v = value as Record<string, unknown>;
  const name = typeof v.name === "string" ? v.name.trim().slice(0, MAX.title) : "";
  if (!name) throw new Error("Which recording?");
  const kind = v.kind === "video" || v.kind === "image" || v.kind === "audio" ? v.kind : "video";
  const mime =
    typeof v.mime === "string" && v.mime.trim()
      ? v.mime.trim().slice(0, 120)
      : kind === "image"
        ? "image/png"
        : kind === "audio"
          ? "audio/mpeg"
          : "video/mp4";
  const path =
    typeof v.path === "string" && v.path.trim() ? v.path.trim().slice(0, MAX.target) : undefined;
  const size =
    typeof v.size === "number" && Number.isFinite(v.size) && v.size >= 0 ? v.size : undefined;
  const modifiedAt =
    typeof v.modifiedAt === "number" && Number.isFinite(v.modifiedAt) && v.modifiedAt >= 0
      ? v.modifiedAt
      : undefined;
  const drive = cleanDriveRef(v.drive);
  return {
    name,
    kind,
    mime,
    ...(path ? { path } : {}),
    ...(size !== undefined ? { size } : {}),
    ...(modifiedAt !== undefined ? { modifiedAt } : {}),
    ...(drive ? { drive } : {}),
  };
};

const sameAuthor = (a: Author | undefined, b: Author) =>
  a?.agent === b.agent && a?.account?.pubkey === b.account?.pubkey;

/** Nothing to record: a person, in a project without an account. */
const known = (author: Author) => !!author.agent || !!author.account;

/** Whose text it is once `author` has saved it. */
function textBy(before: Author[] | undefined, author: Author): Author[] | undefined {
  if (!author.agent) return author.account ? [author] : undefined;
  const others = (before ?? []).filter((a) => !sameAuthor(a, author));
  return [...others, author].slice(-MAX_EDITORS);
}

/**
 * How a card is placed once `input` is saved: what it doesn't mention stays, and
 * null or nothing takes it away. Whether that's possible is for Groups.check.
 */
export function placeOf(input: Record<string, unknown>, before: Place = {}): Place {
  const kind = input.kind === undefined ? before.kind : input.kind === "epic" ? "epic" : undefined;
  const parent = input.parent === undefined ? before.parent : cleanParent(input.parent);
  if (input.parent && !parent) throw new Error("That isn't a card's id.");
  const after = input.after === undefined ? (before.after ?? []) : cleanAfter(input.after);
  if (Array.isArray(input.after) && after.length < new Set(input.after).size)
    throw new Error("Those aren't all cards' ids, or there are too many.");
  return {
    ...(kind ? { kind } : {}),
    ...(parent ? { parent } : {}),
    ...(after.length ? { after } : {}),
  };
}

export class BoardStore {
  private readonly boards = new Map<string, BoardFile>();

  /** A board changed here (not by `replace`). */
  onChange?: (projectId: string) => void;

  constructor(private readonly dir: string) {}

  /** Put in what came from the people it's shared with. */
  replace(projectId: string, cards: Card[]): void {
    this.save(projectId, { ...this.load(projectId), cards });
  }

  get(projectId: string): Board {
    return { cards: this.load(projectId).cards, columns: this.columns(projectId) };
  }

  columns(projectId: string): Column[] {
    return readColumns(this.load(projectId).columns);
  }

  /** Change the columns. One that goes has to be empty. */
  setColumns(projectId: string, wanted: unknown): void {
    const columns = checkColumns(wanted);
    const board = this.load(projectId);
    const gone = this.columns(projectId).find(
      (c) => !columns.some((n) => n.id === c.id) && board.cards.some((x) => x.column === c.id),
    );
    if (gone) throw new Error(`Move the cards out of ${gone.name} first.`);
    this.write(projectId, { ...board, columns });
  }

  /**
   * Take over the columns of the shared board. Cards in one that's gone go to
   * To do, as everyone else on the board reads them. True if anything changed.
   */
  replaceColumns(projectId: string, columns: Column[]): boolean {
    if (JSON.stringify(columns) === JSON.stringify(this.columns(projectId))) return false;
    const board = this.load(projectId);
    const cards = board.cards.map((c) =>
      columns.some((x) => x.id === c.column) ? c : { ...c, column: "todo" },
    );
    this.save(projectId, { ...board, columns, cards });
    return true;
  }

  private hasColumn(projectId: string, id: unknown): id is string {
    return this.columns(projectId).some((c) => c.id === id);
  }

  /** How many cards wait in the columns every board has. */
  counts(projectId: string): Record<FixedColumn, number> {
    const out = { todo: 0, doing: 0, review: 0, done: 0 };
    try {
      for (const c of this.load(projectId).cards)
        if (Object.hasOwn(out, c.column)) out[c.column as FixedColumn]++;
    } catch {
      /* a damaged board says so when it's opened; the project list still works */
    }
    return out;
  }

  card(projectId: string, cardId: unknown): Card {
    const card = this.load(projectId).cards.find((c) => c.id === cardId);
    if (!card) throw new Error("That card no longer exists.");
    return card;
  }

  add(projectId: string, input: Record<string, unknown>, author: Author = {}): Card {
    const board = this.load(projectId);
    // From a device that didn't hear it was added, and tried again.
    const id = typeof input.id === "string" && UUID.test(input.id) ? input.id : randomUUID();
    const added = board.cards.find((c) => c.id === id);
    if (added) return added;
    if (board.cards.length >= MAX_CARDS) throw new Error("This board is full. Delete some cards.");
    const title = text(input.title, "title");
    if (!title) throw new Error("Give the card a title.");
    const column = input.column ?? "todo";
    if (!this.hasColumn(projectId, column)) throw new Error("No such column.");
    const description = text(input.description, "description");
    const card: Card = {
      id,
      title,
      description,
      ...(known(author) ? { author, titleBy: [author] } : {}),
      ...(known(author) && description ? { descriptionBy: [author] } : {}),
      ...placeOf(input),
      column,
      links: [],
      comments: [],
      createdAt: now(),
      updatedAt: now(),
    };
    this.write(projectId, { ...board, cards: [...board.cards, card] });
    return card;
  }

  update(
    projectId: string,
    cardId: unknown,
    input: Record<string, unknown>,
    author: Author = {},
  ): Card {
    const change: Partial<Card> = {};
    if (input.title !== undefined) {
      change.title = text(input.title, "title");
      if (!change.title) throw new Error("Give the card a title.");
    }
    if (input.description !== undefined)
      change.description = text(input.description, "description");
    const card = this.card(projectId, cardId);
    const { editors = [] } = card;
    const { kind, parent, after } = placeOf(input, card);
    Object.assign(change, { kind, parent, after });
    const retitled = (change.title ?? card.title) !== card.title;
    const rewritten = (change.description ?? card.description) !== card.description;
    if (retitled) change.titleBy = textBy(card.titleBy, author);
    if (rewritten)
      change.descriptionBy = change.description ? textBy(card.descriptionBy, author) : undefined;
    if (
      (retitled || rewritten) &&
      known(author) &&
      !sameAuthor(card.author, author) &&
      !editors.some((e) => sameAuthor(e, author))
    )
      change.editors = [...editors, author].slice(-MAX_EDITORS);
    return this.patch(projectId, cardId, change);
  }

  /** Move a card. `index` is its place in the column, not counting itself; the end if not given. */
  move(projectId: string, cardId: unknown, column: unknown, index?: unknown): Card {
    if (!this.hasColumn(projectId, column)) throw new Error("No such column.");
    const board = this.load(projectId);
    const card = this.card(projectId, cardId);
    const moved: Card = { ...card, column, updatedAt: now() };
    delete moved.rank;
    const others = board.cards.filter((c) => c !== card);
    const before =
      typeof index === "number" ? others.filter((c) => c.column === column)[index] : undefined;
    const at = before ? others.indexOf(before) : others.length;
    others.splice(at, 0, moved);
    this.write(projectId, { ...board, cards: others });
    return moved;
  }

  comment(
    projectId: string,
    cardId: unknown,
    by: CardComment["by"],
    name: string,
    body: unknown,
    account?: Account,
    review?: string,
  ): Card {
    const said = text(body, "comment");
    if (!said) throw new Error("Write something first.");
    const card = this.card(projectId, cardId);
    const comment: CardComment = { id: randomUUID(), by, name, text: said, at: now() };
    if (account) comment.account = account;
    if (review) comment.review = review;
    return this.patch(projectId, cardId, {
      comments: [...card.comments, comment].slice(-MAX_COMMENTS),
    });
  }

  /** A recording in this comment now has a copy in Formstr Drive. */
  attachMedia(projectId: string, cardId: unknown, commentId: unknown, raw: unknown): Card {
    const card = this.card(projectId, cardId);
    const comment = card.comments.find((c) => c.id === commentId);
    if (!comment) throw new Error("That comment no longer exists.");
    if (typeof commentId !== "string") throw new Error("Which comment?");
    const media = cleanMedia(raw);
    if (!media.drive) throw new Error("That recording wasn't saved to Formstr Drive.");
    const recording: CardRecording = { ...media, commentId, drive: media.drive };
    const existing = card.recordings ?? [];
    const same = (r: CardRecording) =>
      r.commentId === commentId &&
      (media.path ? r.path === media.path : r.name === media.name && !r.path);
    const at = existing.findIndex(same);
    const next =
      at >= 0
        ? existing.map((r, i) => (i === at ? { ...r, ...recording, drive: recording.drive } : r))
        : [...existing, recording].slice(-MAX_MEDIA);
    return this.patch(projectId, cardId, { recordings: next });
  }

  link(projectId: string, cardId: unknown, link: Omit<CardLink, "id">): Card {
    const card = this.card(projectId, cardId);
    if (card.links.some((l) => l.kind === link.kind && l.target === link.target)) return card;
    if (card.links.length >= MAX_LINKS) throw new Error("This card has too many links.");
    const title = text(link.title, "title") || undefined;
    const target = text(link.target, "target");
    return this.patch(projectId, cardId, {
      links: [
        ...card.links,
        { id: randomUUID(), kind: link.kind, target, title, account: link.account },
      ],
    });
  }

  unlink(projectId: string, cardId: unknown, linkId: unknown): Card {
    const card = this.card(projectId, cardId);
    return this.patch(projectId, cardId, { links: card.links.filter((l) => l.id !== linkId) });
  }

  removeCard(projectId: string, cardId: unknown): void {
    const card = this.card(projectId, cardId);
    const board = this.load(projectId);
    this.write(projectId, { ...board, cards: board.cards.filter((c) => c !== card) });
  }

  /** Assign a card to someone, or take them off it. Others on it stay. */
  setAssigned(projectId: string, cardId: unknown, person: unknown, assigned: boolean): Card {
    if (typeof person !== "string" || !PUBKEY.test(person)) throw new Error("Choose a person.");
    const { assignees = [] } = this.card(projectId, cardId);
    if (assignees.includes(person) === assigned) return this.card(projectId, cardId);
    if (assigned && assignees.length >= MAX_ASSIGNEES)
      throw new Error("This card is assigned to too many people.");
    const next = cleanAssignees(
      assigned ? [...assignees, person] : assignees.filter((p) => p !== person),
    );
    return this.patch(projectId, cardId, { assignees: next.length ? next : undefined });
  }

  /** Give a card to an agent, working in a conversation. */
  assign(
    projectId: string,
    cardId: unknown,
    agent: string,
    sessionId: string,
    runFor?: Account,
    { agentName, model }: Pick<Card, "agentName" | "model"> = {},
  ): Card {
    return this.patch(projectId, cardId, { agent, sessionId, runFor, agentName, model });
  }

  /** Tell others its agent is working on it, or no longer is. */
  setWorking(projectId: string, cardId: unknown, workingUntil?: string): Card {
    return this.patch(projectId, cardId, { workingUntil });
  }

  /** The agent on a card now works for someone else. */
  setRunFor(projectId: string, cardId: unknown, runFor?: Account): Card {
    return this.patch(projectId, cardId, { runFor });
  }

  /** Note who is reviewing a card. */
  setReview(projectId: string, cardId: unknown, review: CardReview): Card {
    const { reviewedIn = [] } = this.card(projectId, cardId);
    return this.patch(projectId, cardId, {
      review,
      reviewedIn: [...reviewedIn, review.sessionId].slice(-MAX_REVIEWS),
    });
  }

  /** The agent doing the work has been given these review comments. */
  markSent(projectId: string, cardId: unknown, commentIds: string[]): Card {
    const { comments } = this.card(projectId, cardId);
    return this.patch(projectId, cardId, {
      comments: comments.map((c) => (commentIds.includes(c.id) ? { ...c, sent: true } : c)),
    });
  }

  /** Let a conversation use this board's tools, now and when it's reopened, working for an account. */
  grant(projectId: string, sessionId: string, account?: Account): void {
    const board = this.load(projectId);
    const sessions = board.sessions.includes(sessionId)
      ? board.sessions
      : [...board.sessions, sessionId].slice(-MAX_SESSIONS);
    const workFor = Object.fromEntries(
      Object.entries({ ...board.workFor, [sessionId]: account ?? null }).filter(([id]) =>
        sessions.includes(id),
      ),
    );
    this.write(projectId, { ...board, sessions, workFor });
  }

  /** Who a conversation works for; null for nobody in particular, undefined if not known. */
  worksFor(projectId: string, sessionId: string): Account | null | undefined {
    return this.load(projectId).workFor?.[sessionId];
  }

  /** The project whose board a conversation may use. */
  projectOf(sessionId: string, projectIds: string[]): string | undefined {
    return projectIds.find((id) => {
      try {
        return this.load(id).sessions.includes(sessionId);
      } catch {
        return false;
      }
    });
  }

  /** A conversation was deleted: its cards stay, without it. True if anything changed. */
  forgetConversation(projectId: string, sessionId: string): boolean {
    const board = this.load(projectId);
    const uses = (c: Card) => c.sessionId === sessionId || !!c.reviewedIn?.includes(sessionId);
    if (!board.sessions.includes(sessionId) && !board.cards.some(uses)) return false;
    const { [sessionId]: _gone, ...workFor } = board.workFor ?? {};
    this.write(projectId, {
      ...board,
      workFor,
      sessions: board.sessions.filter((s) => s !== sessionId),
      cards: board.cards.map((c) => {
        if (!uses(c)) return c;
        const rest = { ...c };
        if (rest.sessionId === sessionId) delete rest.sessionId;
        if (rest.review?.sessionId === sessionId) delete rest.review;
        rest.reviewedIn = rest.reviewedIn?.filter((s) => s !== sessionId);
        return rest;
      }),
    });
    return true;
  }

  /** The project was deleted: so is its board. */
  remove(projectId: string): void {
    this.boards.delete(projectId);
    rmSync(this.file(projectId), { force: true });
  }

  private patch(projectId: string, cardId: unknown, change: Partial<Card>): Card {
    const card = this.card(projectId, cardId);
    const board = this.load(projectId);
    const next: Card = { ...card, ...change, updatedAt: now() };
    this.write(projectId, { ...board, cards: board.cards.map((c) => (c === card ? next : c)) });
    return next;
  }

  private file(projectId: string): string {
    // Ids are ours (UUIDs), but this becomes a path, so make sure.
    if (!/^[\w-]+$/.test(projectId)) throw new Error("That project no longer exists.");
    return join(this.dir, `${projectId}.json`);
  }

  private load(projectId: string): BoardFile {
    const known = this.boards.get(projectId);
    if (known) return known;
    const file = this.file(projectId);
    let board: BoardFile = { cards: [], sessions: [] };
    if (existsSync(file)) {
      try {
        board = { ...board, ...(JSON.parse(readFileSync(file, "utf8")) as Partial<BoardFile>) };
      } catch {
        // Not kept, so nothing is written over it: it can still be repaired.
        throw new Error(`This project's board can't be read (${file}).`);
      }
    }
    this.boards.set(projectId, board);
    return board;
  }

  private write(projectId: string, board: BoardFile): void {
    this.save(projectId, board);
    this.onChange?.(projectId);
  }

  private save(projectId: string, board: BoardFile): void {
    mkdirSync(this.dir, { recursive: true });
    const file = this.file(projectId);
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, JSON.stringify(board, null, 2) + "\n", { mode: 0o600 });
    renameSync(tmp, file);
    this.boards.set(projectId, board);
  }
}
