/**
 * A project's board and docs. Both live on the computer (home-node/src/
 * boards.ts and docs.ts); the app fetches the board it's showing and fetches
 * it again whenever any device or agent changes it.
 */
import { createContext, useCallback, useEffect, useMemo, useState } from "react";

import type { Account, Author } from "./accounts";
import { karmRequest, useAgentStore } from "./agentStore";
import { readColumns, type Column } from "./columns";

export interface CardLink {
  id: string;
  kind: "doc" | "web";
  target: string;
  title?: string;
  /** Whose link it is, in a project with an account. */
  account?: Account;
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
}

export interface ProjectCard {
  id: string;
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
  card: { id?: string; title: string; description?: string; column?: string },
) => board("add")(projectId, card);
export const updateCard = (
  projectId: string,
  cardId: string,
  change: { title?: string; description?: string },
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
/** Start an agent on a card, in a conversation of its own. */
export const giveCard = (projectId: string, cardId: string, agent?: string, model?: string) =>
  board("give")(projectId, { cardId, agent, model });
/** Tell the agent working on a card what to change, in the same conversation. */
export const replyToCard = (projectId: string, cardId: string, text: string) =>
  board("reply")(projectId, { cardId, text });
/** Have an agent look at the work on a card, in a new conversation. */
export const requestReview = (
  projectId: string,
  cardId: string,
  agent: string,
  instructions: string,
) => board("review")(projectId, { cardId, agent, instructions });

/** What anyone on a project can do to its cards. */
export interface CardWrites {
  addCard: typeof addCard;
  updateCard: typeof updateCard;
  commentOnCard: typeof commentOnCard;
  linkToCard: typeof linkToCard;
  unlinkFromCard: typeof unlinkFromCard;
  deleteCard: typeof deleteCard;
  assignCard: typeof assignCard;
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
    return work?.busy ? "working" : review?.busy ? "reviewing" : null;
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
interface Seen {
  cards: ProjectCard[];
  /** Missing if its Karm is too old for columns of your own. */
  columns?: Column[];
}

/** The board of a project, kept up to date. */
export function useBoard(projectId: string) {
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
        await moveCard(projectId, cardId, column, index);
        setProblem(null);
      } catch (e) {
        if (before) setCards(() => before);
        setProblem((e as Error).message);
        throw e;
      }
    },
    [cards, projectId, setCards],
  );

  return { cards, columns, canHaveColumns: !!board?.columns, problem, move, reload };
}
