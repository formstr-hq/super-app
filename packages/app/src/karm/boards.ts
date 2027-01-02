/**
 * A project's board and docs. Both live on the computer (home-node/src/
 * boards.ts and docs.ts); the app fetches the board it's showing and fetches
 * it again whenever any device or agent changes it.
 */
import { createContext, useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { Account, Author } from "./accounts";
import { karmRequest, useAgentStore } from "./agentStore";
import { readColumns, type Column } from "./columns";
import { agentStarted, allowCard, endAllowance } from "./orgRequests";

export interface CardLink {
  id: string;
  kind: "doc" | "web";
  target: string;
  title?: string;
  /** Whose link it is, in a project with an account. */
  account?: Account;
}

/** Where a recording was saved in Formstr Drive: enough to fetch and stream it on any device. */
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

/** A video, image or sound a comment names, on the computer or in Formstr Drive. */
export interface CardMedia {
  name: string;
  kind: "video" | "image" | "audio";
  mime: string;
  /** Relative to the project's folder, while the file is on the computer. */
  path?: string;
  size?: number;
  /** Local file mtime (ms), so a re-recorded file isn't mistaken for its old Drive copy. */
  modifiedAt?: number;
  drive?: DriveFileRef;
}

const HEX64 = /^[0-9a-f]{64}$/i;
const URL_RE = /^https?:\/\/\S+$/i;

/** Validate a Drive reference from another board member before using it. */
export function cleanDriveRef(value: unknown): DriveFileRef | undefined {
  if (!value || typeof value !== "object") return undefined;
  const v = value as Record<string, unknown>;
  const hash = typeof v.hash === "string" && HEX64.test(v.hash) ? v.hash.toLowerCase() : undefined;
  const blobHash =
    typeof v.blobHash === "string" && HEX64.test(v.blobHash) ? v.blobHash.toLowerCase() : undefined;
  const encryptionKey = typeof v.encryptionKey === "string" ? v.encryptionKey.toLowerCase() : "";
  const server = typeof v.server === "string" ? v.server.trim() : "";
  const name = typeof v.name === "string" ? v.name.trim().slice(0, 200) : "";
  if ((!hash && !blobHash) || !HEX64.test(encryptionKey) || !name) return undefined;
  if (!URL_RE.test(server) || server.length > 500) return undefined;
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
    ? v.servers.filter((s): s is string => typeof s === "string" && URL_RE.test(s))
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
    encryptionKey,
    ...(algorithm ? { encryptionAlgorithm: algorithm } : {}),
    ...(blobHash ? { blobHash } : {}),
    ...(chunkSize !== undefined ? { chunkSize } : {}),
    ...(unencryptedFileHash ? { unencryptedFileHash } : {}),
    ...(previewHash ? { previewHash } : {}),
  };
}

export interface CardComment {
  id: string;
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
  /** Recordings and screenshots named in the comment. */
  media?: CardMedia[];
}

/** Where a card belongs (epics.ts). Null takes it out; what's left out stays. */
export interface PlaceChange {
  kind?: "epic" | null;
  parent?: string | null;
  after?: string[];
}

export interface ProjectCard {
  id: string;
  /** An epic holds other cards. */
  kind?: "epic";
  /** The epic it's part of, maybe on another project's board. */
  parent?: string;
  /** Cards that have to be finished first. */
  after?: string[];
  title: string;
  description: string;
  /** Who added it, if known. */
  author?: Author;
  /** Others who changed its title or description since. */
  editors?: Author[];
  /** The id of one of the board's columns. */
  column: string;
  /** The people it's assigned to, by public key (assignees.tsx). */
  assignees?: string[];
  agent?: string;
  sessionId?: string;
  /** The agent's name and model, also when it's on someone else's computer. */
  agentName?: string;
  model?: string;
  /** Whose agent it is. */
  runFor?: Account;
  /** Its agent is working on it, on whichever computer, as far as anyone knows until then. */
  workingUntil?: string;
  /** The latest review of it, by an agent in a conversation of its own. */
  review?: { agent: string; sessionId: string; account?: Account };
  links: CardLink[];
  comments: CardComment[];
  createdAt: string;
  updatedAt: string;
}

export interface DocInfo {
  path: string;
  title: string;
  changedAt: string;
}
export interface Doc extends DocInfo {
  text: string;
  version: string;
}

const board =
  (what: string) =>
  (projectId: string, params: Record<string, unknown>): Promise<unknown> =>
    karmRequest(`board/${what}`, { ...params, projectId });

export const addCard = (
  projectId: string,
  /** With an `id`, trying again never adds it twice. */
  card: { id?: string; title: string; description?: string; column?: string } & PlaceChange,
) => board("add")(projectId, { ...card });
export const updateCard = (
  projectId: string,
  cardId: string,
  change: { title?: string; description?: string } & PlaceChange,
) => board("update")(projectId, { cardId, ...change });
export const moveCard = (projectId: string, cardId: string, column: string, index?: number) =>
  board("move")(projectId, { cardId, column, index });
/** Of a board that isn't shared; sharing.ts changes the others. */
export const saveColumns = (projectId: string, columns: Column[]) =>
  board("columns")(projectId, { columns });
export const commentOnCard = (projectId: string, cardId: string, text: string) =>
  board("comment")(projectId, { cardId, text });
export const linkToCard = (projectId: string, cardId: string, target: string, title?: string) =>
  board("link")(projectId, { cardId, target, title });
export const unlinkFromCard = (projectId: string, cardId: string, linkId: string) =>
  board("unlink")(projectId, { cardId, linkId });
export const deleteCard = (projectId: string, cardId: string) =>
  board("delete")(projectId, { cardId });
/** Assign a card to someone on the project, or take them off it. */
export const assignCard = (projectId: string, cardId: string, person: string, assigned: boolean) =>
  board("assign")(projectId, { cardId, person, assigned });
/**
 * Putting an agent on a card is also a yes to saying so on an organization's
 * board: whose card it is, and where it stands. What the agent writes isn't.
 */
const withStatus = async (projectId: string, cardId: string, what: string, params: object) => {
  allowCard(projectId, cardId, "status", true);
  try {
    const done = await board(what)(projectId, { cardId, ...params });
    agentStarted(projectId, cardId);
    return done;
  } catch (e) {
    endAllowance(projectId, cardId);
    throw e;
  }
};
/** Start an agent on a card, in a conversation of its own. */
export const giveCard = (projectId: string, cardId: string, agent?: string, model?: string) =>
  withStatus(projectId, cardId, "give", { agent, model });
/** Tell the agent working on a card what to change, in the same conversation. */
export const replyToCard = (projectId: string, cardId: string, text: string) =>
  withStatus(projectId, cardId, "reply", { text });
/** Have an agent look at the work on a card, in a new conversation. */
export const requestReview = (
  projectId: string,
  cardId: string,
  agent: string,
  instructions: string,
) => withStatus(projectId, cardId, "review", { agent, instructions });

/** What anyone on a project can do to its cards. */
export interface CardWrites {
  addCard: typeof addCard;
  updateCard: typeof updateCard;
  /** `mentions`: bots it asks for something. Only where the person signs it. */
  commentOnCard: (
    projectId: string,
    cardId: string,
    text: string,
    mentions?: string[],
  ) => Promise<unknown>;
  linkToCard: typeof linkToCard;
  unlinkFromCard: typeof unlinkFromCard;
  deleteCard: typeof deleteCard;
  assignCard: typeof assignCard;
  /** If telling its agent something takes more than asking the computer. */
  replyToCard?: typeof replyToCard;
  /** There's no computer: no agents, docs or conversations. */
  away?: boolean;
}

/** Where changes to cards go: the computer, unless the board is open without one (sharedBoard.ts). */
export const CardWritesContext = createContext<CardWrites>({
  addCard,
  updateCard,
  commentOnCard,
  linkToCard,
  unlinkFromCard,
  deleteCard,
  assignCard,
});

/** Has a review found something that the agent who did the work hasn't been told? */
export const hasFindings = (card: ProjectCard): boolean =>
  card.comments.some((c) => c.review && !c.sent);

export const listDocs = (projectId: string) =>
  karmRequest<{ docs: DocInfo[] }>("docs/list", { projectId }).then((r) => r.docs);
export const readDoc = (projectId: string, path: string) =>
  karmRequest<Doc>("docs/read", { projectId, path });
export const saveDoc = (projectId: string, path: string, text: string, version: string) =>
  karmRequest<Doc>("docs/save", { projectId, path, text, version });
export const createDoc = (projectId: string, title: string) =>
  karmRequest<Doc>("docs/create", { projectId, title });

/** Move a card within a list, as the computer will. */
export function withCardMoved(
  cards: ProjectCard[],
  cardId: string,
  column: string,
  index?: number,
): ProjectCard[] {
  const card = cards.find((c) => c.id === cardId);
  if (!card) return cards;
  const others = cards.filter((c) => c !== card);
  const before = index === undefined ? undefined : others.filter((c) => c.column === column)[index];
  others.splice(before ? others.indexOf(before) : others.length, 0, { ...card, column });
  return others;
}

/** What an agent is doing on a card right now. */
export type CardActivity = "working" | "reviewing" | "asking" | null;

export function useCardActivity(): (card: ProjectCard) => CardActivity {
  const live = useAgentStore((s) => s.live);
  return (card) => {
    const at = (id?: string) => (id ? live.find((l) => l.sessionId === id) : undefined);
    const work = at(card.sessionId);
    const review = at(card.review?.sessionId);
    if (work?.waiting || review?.waiting) return "asking";
    const elsewhere = !card.sessionId && Date.parse(card.workingUntil ?? "") > Date.now();
    return work?.busy || elsewhere ? "working" : review?.busy ? "reviewing" : null;
  };
}

/** Is it the card's reviewer that needs an answer? */
export function useReviewerAsking(card: ProjectCard): boolean {
  return useAgentStore((s) =>
    s.live.some((l) => l.sessionId === card.review?.sessionId && l.waiting),
  );
}

/** Boards seen since the app started, to show while they're fetched again. */
const seen = new Map<string, Seen>();
/** Something on a card that no relay has yet, as the computer last saw it. */
export interface Unpublished {
  state: "waiting" | "failed";
  problem?: string;
}

interface Seen {
  cards: ProjectCard[];
  /** By card. Missing if the board isn't shared, or its Karm is too old to say. */
  unpublished?: Record<string, Unpublished>;
  /** Missing if its Karm is too old for columns of your own. */
  columns?: Column[];
  /** Its Karm can keep epics. */
  grouping?: boolean;
}

/** A card on any board seen since the app started, to show what an id is. */
export const seenTitle = (cardId: string): string | undefined => {
  for (const { cards } of seen.values()) {
    const card = cards.find((c) => c.id === cardId);
    if (card) return card.title;
  }
  return undefined;
};

/** The board of a project, kept up to date. */
export function useBoard(
  projectId: string,
  /** How a move is saved, if not by the computer. */
  saveMove?: (cardId: string, column: string, index?: number) => Promise<unknown>,
) {
  const changes = useAgentStore((s) => s.boardChanges[projectId] ?? 0);
  const connected = useAgentStore((s) => s.status === "ready" || s.status === "working");
  const [board, setBoard] = useState<Seen | null>(() => seen.get(projectId) ?? null);
  const cards = board?.cards ?? null;
  const columns = useMemo(() => readColumns(board?.columns), [board?.columns]);
  const setCards = useCallback(
    (change: (cards: ProjectCard[]) => ProjectCard[]) =>
      setBoard((b) => b && { ...b, cards: change(b.cards) }),
    [],
  );
  const [problem, setProblem] = useState<string | null>(null);
  const [asked, setAsked] = useState(0);
  /** Get it from the computer again, in case news of a change got lost. */
  const reload = useCallback(() => setAsked((n) => n + 1), []);

  useEffect(() => setBoard(seen.get(projectId) ?? null), [projectId]);
  useEffect(() => {
    if (!connected) return;
    let current = true;
    karmRequest<Seen>("board/get", { projectId }).then(
      (res) => {
        if (!current) return;
        seen.set(projectId, res);
        setBoard(res);
        setProblem(null);
      },
      (e: Error) => current && setProblem(e.message),
    );
    return () => {
      current = false;
    };
  }, [projectId, changes, connected, asked]);

  const move = useCallback(
    async (cardId: string, column: string, index?: number) => {
      const before = cards;
      setCards((c) => withCardMoved(c, cardId, column, index));
      try {
        await (saveMove
          ? saveMove(cardId, column, index)
          : moveCard(projectId, cardId, column, index));
        setProblem(null);
      } catch (e) {
        if (before) setCards(() => before);
        setProblem((e as Error).message);
        throw e;
      }
    },
    [cards, projectId, setCards, saveMove],
  );

  return {
    cards,
    unpublished: board?.unpublished,
    columns,
    canHaveColumns: !!board?.columns,
    canGroup: !!board?.grouping,
    problem,
    move,
    reload,
  };
}

/**
 * Several boards at once, kept up to date, for what's shown across projects.
 * A board is only fetched again when it changed or the connection was lost.
 */
export function useBoards(projectIds: string[]) {
  const connected = useAgentStore((s) => s.status === "ready" || s.status === "working");
  const ids = projectIds.join(" ");
  /** "id:changes" of each. */
  const versions = useAgentStore((s) =>
    ids
      .split(" ")
      .filter(Boolean)
      .map((id) => `${id}:${s.boardChanges[id] ?? 0}`)
      .join(" "),
  );
  const [boards, setBoards] = useState<Record<string, Seen>>(() => Object.fromEntries(seen));
  const [failed, setFailed] = useState<ReadonlySet<string>>(new Set());
  const [asked, setAsked] = useState(0);
  /** The version last asked for, so a slow older answer doesn't replace a newer one. */
  const fetched = useRef(new Map<string, string>());

  useEffect(() => {
    const latest = fetched.current;
    if (!connected) return latest.clear();
    for (const version of versions.split(" ").filter(Boolean)) {
      const id = version.slice(0, version.lastIndexOf(":"));
      if (latest.get(id) === version) continue;
      latest.set(id, version);
      const done = (ok: boolean) =>
        setFailed((all) => {
          const next = new Set(all);
          if (ok) next.delete(id);
          else next.add(id);
          return next;
        });
      karmRequest<Seen>("board/get", { projectId: id }).then(
        (res) => {
          if (latest.get(id) !== version) return;
          seen.set(id, res);
          setBoards((all) => ({ ...all, [id]: res }));
          done(true);
        },
        () => {
          if (latest.get(id) !== version) return;
          latest.delete(id);
          done(false);
        },
      );
    }
  }, [versions, connected, asked]);

  return {
    /** By project; missing until it's known. */
    boards,
    failed: projectIds.filter((id) => failed.has(id)),
    loading: projectIds.some((id) => !boards[id] && !failed.has(id)),
    retry: useCallback(() => setAsked((n) => n + 1), []),
  };
}
