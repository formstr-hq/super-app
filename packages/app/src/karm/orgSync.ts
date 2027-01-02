/**
 * Keeps an organization's projects on the connected computer in step, with this
 * device's login. The computer isn't in the organization (orgRequests.ts): it's
 * given the cards, and what its agents would like to change is asked about here,
 * signed as the person, and only then sent.
 */
import { withoutLate } from "@formstr/concord/board";
import { signerManager } from "@formstr/core";
import { personOf, type KanbanBoard, type KanbanCard } from "@formstr/kanban-team";

import { profileName } from "../lib/profileCache";
import { useAuthStore } from "../stores";

import { karmRequest, useAgentStore } from "./agentStore";
import { useOrgAsks, type Ask, type AskAnswer } from "./askStore";
import { replyToCard, seenTitle, type CardWrites } from "./boards";
import { columnsOn } from "./columns";
import {
  allowCard,
  describeRequest,
  endFinished,
  forgetAllowances,
  isAllowed,
  readRequest,
  withOwnName,
  type OrgRequest,
} from "./orgRequests";
import { orgBoards, useOrgsStore } from "./orgs";
import { message } from "./projectParts";
import { fetchShared, ownName, sharedWrites, type SharedBoard } from "./sharedBoard";
import { NotOnProjectError, teamSdk } from "./sharing";

const setAsks = (projectId: string, asks: Ask[]) =>
  useOrgAsks.setState((s) => ({
    asks: [...s.asks.filter((a) => a.projectId !== projectId), ...asks],
  }));

useAuthStore.subscribe((s, before) => {
  // What was allowed was for the account in use then.
  if (!before.pubkey || s.pubkey === before.pubkey) return;
  forgetAllowances();
  useOrgAsks.setState({ asks: [] });
});

/** What a yes or no is about: everything in it, as the computer could give two things one id. */
const exactly = (r: OrgRequest) => JSON.stringify(r);

/** The cards for the computer, without any key of the board's. */
function forComputer({ board, raw, comments }: SharedBoard) {
  const person = (pubkey: string) => personOf(board, pubkey);
  return {
    /** This app can show and sign how cards belong together. */
    grouping: true,
    board: {
      columns: board.columns,
      admins: board.admins,
      participants: board.participants,
    },
    cards: raw.map((c) => ({
      id: c.id,
      title: c.title,
      description: c.description,
      status: c.status,
      rank: c.rank,
      assignees: c.assignees,
      binned: c.binned,
      pubkey: person(c.pubkey),
      authorPubkey: person(c.authorPubkey),
      changedBy:
        c.changedBy &&
        Object.fromEntries(Object.entries(c.changedBy).map(([k, v]) => [k, person(v)])),
      createdAt: c.createdAt,
      firstCreatedAt: c.firstCreatedAt,
      rawTags: c.rawTags.filter((t) => t[0].startsWith("karm-")),
    })),
    comments: comments.map((c) => ({
      id: c.id,
      cardId: c.cardId,
      content: c.content,
      pubkey: person(c.pubkey),
      authorPubkey: person(c.authorPubkey),
      rotated: c.rotated,
      createdAt: c.createdAt,
      rawTags: c.rawTags.filter((t) => t[0].startsWith("karm-")),
    })),
  };
}

/** A project's cards as they are now, for a computer that gets them for the first time. */
export async function cardsFor(orgId: string, id: string) {
  const now = await fetchShared(await orgBoards(orgId)(id).open());
  return { account: useAuthStore.getState().pubkey, ...forComputer(now) };
}

/**
 * The person's own changes to a project that's also on the computer: signed
 * here, straight to everyone. So whatever the computer asks for is an agent's.
 */
export function ownWrites(
  projectId: string,
  { org, coordinate }: { org: string; coordinate: string },
  me: string,
): Omit<ReturnType<typeof sharedWrites>, "away"> {
  const source = orgBoards(org)(idIn(coordinate));
  const current = async () => {
    if (useAuthStore.getState().pubkey !== me)
      throw new Error("This project belongs to another account than the one signed in here.");
    return fetchShared(await source.open());
  };
  const { away: _, ...writes } = sharedWrites(current, me, () => {});
  const thenSync =
    <A extends unknown[]>(write: (...args: A) => Promise<unknown>) =>
    async (...args: A): Promise<void> => {
      await write(...args);
      // It's with everyone. The computer hears of it again if this doesn't get through.
      await syncOrgProject(projectId).catch(() => {});
    };
  const commentOnCard = thenSync(writes.commentOnCard);
  /** Everyone has it, but the agent couldn't be told. Trying again doesn't say it twice. */
  const untold = new Map<string, string>();
  return {
    addCard: thenSync(writes.addCard),
    updateCard: thenSync(writes.updateCard),
    commentOnCard,
    async replyToCard(id, cardId, text) {
      if (untold.get(cardId) !== text) await commentOnCard(id, cardId, text);
      untold.set(cardId, text);
      const told = await replyToCard(id, cardId, text);
      untold.delete(cardId);
      return told;
    },
    linkToCard: thenSync(writes.linkToCard),
    unlinkFromCard: thenSync(writes.unlinkFromCard),
    deleteCard: thenSync(writes.deleteCard),
    assignCard: thenSync(writes.assignCard),
    move: thenSync(writes.move),
  } satisfies CardWrites & { move: unknown };
}

/** Sign one change and send it. Done once a relay has it. */
async function sign(
  board: KanbanBoard,
  cards: Map<string, KanbanCard>,
  r: OrgRequest,
  name: string,
): Promise<void> {
  const { cardId, kind, comment } = r;
  const draft = { ...r.draft, extraTags: withOwnName(r.draft.extraTags, name) };
  if (comment)
    return void (await teamSdk.createComment(board, cardId, {
      ...comment,
      extraTags: draft.extraTags,
    }));
  const card = cards.get(cardId);
  if (kind === "create") {
    if (card) throw new Error("That card is on the board already.");
    const made = await teamSdk.createCard(board, { ...draft, title: draft.title!, id: cardId });
    return void cards.set(cardId, made);
  }
  if (!card || card.binned) throw new Error("That card is no longer on the board.");
  const sdk = await withoutLate(teamSdk, board);
  cards.set(
    cardId,
    kind === "delete" ? await sdk.binCard(board, card) : await sdk.updateCard(board, card, draft),
  );
}

const idIn = (coordinate: string) => coordinate.split(":")[2];

/** Two rounds send everything; more only if something keeps changing meanwhile. */
const ROUNDS = 5;

async function syncNow(
  projectId: string,
  { once = [], denied = [], all = false, at }: Answers,
): Promise<void> {
  const project = useAgentStore.getState().projects?.find((p) => p.id === projectId);
  if (project?.shared?.bot) {
    // The person's bot does this itself. It only has to look.
    await karmRequest("share/refresh", { projectId });
    return setAsks(projectId, []);
  }
  const { org: orgId, coordinate } = at ?? project?.shared ?? {};
  if (!orgId || !coordinate) return setAsks(projectId, []);
  const { pubkey, locked } = useAuthStore.getState();
  // The unlock dialog mustn't open because a computer wants something.
  if (!pubkey || locked || !signerManager.getSignerIfAvailable())
    throw new Error("Unlock Karm, or sign in, so that it can reach the organization.");
  if (!at && project?.account?.pubkey !== pubkey)
    throw new Error("This project belongs to another account than the one signed in here.");

  const source = orgBoards(orgId)(idIn(coordinate));
  const yes = new Set(once.map(exactly));
  const no = new Set(denied.map(exactly));
  let deny = denied.map((r) => r.id);
  let sent: string[] = [];
  /** Refused in the signer, or no relay took it. It stays, to try again. */
  const problems = new Map<string, string>();
  for (let round = 0; ; round++) {
    let now: SharedBoard;
    try {
      now = await fetchShared(await source.open());
    } catch (e) {
      if (e instanceof NotOnProjectError) {
        await karmRequest("share/bring", {
          projectId,
          account: pubkey,
          ...(/deleted/.test(e.message) ? { deleted: true } : { removed: true }),
        });
        return setAsks(projectId, []);
      }
      throw e;
    }
    if (useAuthStore.getState().pubkey !== pubkey) throw new Error("The account changed.");
    const answer = await karmRequest<{ requests?: unknown[]; working?: string[] }>("share/bring", {
      projectId,
      account: pubkey,
      denied: deny,
      sent,
      ...forComputer(now),
    });
    // One that can't be signed doesn't hold up the others.
    let unreadable: string | undefined;
    const requests = (answer.requests ?? []).flatMap((raw) => {
      try {
        return [readRequest(raw)];
      } catch (e) {
        unreadable = message(e);
        return [];
      }
    });
    const busy = new Set(answer.working ?? []);

    const cards = new Map(now.raw.map((c) => [c.id, c]));
    sent = [];
    // Cards first: a comment on one that isn't there yet means nothing.
    const order = ["create", "status", "content", "comment", "delete"];
    for (const r of [...requests].sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind))) {
      if (problems.has(exactly(r)) || no.has(exactly(r))) continue;
      if (!(all || yes.has(exactly(r)) || isAllowed(projectId, r))) continue;
      if (useAuthStore.getState().pubkey !== pubkey) throw new Error("The account changed.");
      try {
        await sign(now.board, cards, r, ownName(pubkey));
        sent.push(r.id);
      } catch (e) {
        problems.set(exactly(r), message(e));
      }
    }
    if (sent.length && round < ROUNDS) {
      // Read again: what others have now is what both sides agree on.
      deny = [];
      continue;
    }
    endFinished(projectId, (id) => {
      if (busy.has(id)) return "working";
      const agent = cards.get(id)?.rawTags.find((t) => t[0] === "karm-agent");
      return agent?.[1] && agent[2] === pubkey ? "over" : "none";
    });

    const columns = columnsOn(now.board);
    const org = useOrgsStore.getState().orgs.find((o) => o.id === orgId)?.name ?? "";
    setAsks(
      projectId,
      requests.map((request) => ({
        projectId,
        project: now.board.title,
        org,
        request,
        problem: problems.get(exactly(request)),
        ...describeRequest(request, {
          card: cards.get(request.cardId),
          columnName: (id) => columns.find((c) => c.id === id)?.name ?? id,
          me: pubkey,
          personName: (p) => (p === pubkey ? "You" : profileName(p)),
          titleOf: (id) =>
            cards.get(id)?.title ??
            requests.find((r) => r.kind === "create" && r.cardId === id)?.draft.title ??
            seenTitle(id),
        }),
      })),
    );
    const problem = [...problems.values()][0] ?? unreadable;
    if (problem) throw new Error(problem);
    return;
  }
}

interface Answers {
  once?: OrgRequest[];
  denied?: OrgRequest[];
  /** The person asked for all of it, by moving the project. */
  all?: boolean;
  /** Where it is, when it was only just put there. */
  at?: { org: string; coordinate: string };
}

const queues = new Map<string, Promise<unknown>>();
/** One at a time per project: two could sign the same change twice. */
export function syncOrgProject(projectId: string, answers: Answers = {}): Promise<void> {
  const done = (queues.get(projectId) ?? Promise.resolve()).then(() => syncNow(projectId, answers));
  queues.set(
    projectId,
    done.catch(() => {}),
  );
  return done;
}

/** One answer to several questions about the same project, all of them shown. */
export function answerAsks(asks: Ask[], answer: "once" | "deny"): Promise<void> {
  const requests = asks.map((a) => a.request);
  return syncOrgProject(
    asks[0].projectId,
    answer === "deny" ? { denied: requests } : { once: requests },
  );
}

export function answerAsk(ask: Ask, answer: AskAnswer): Promise<void> {
  const { projectId, request } = ask;
  if (answer === "deny") return syncOrgProject(projectId, { denied: [request] });
  if (answer === "card") allowCard(projectId, request.cardId, "card");
  // Also for a card: adding or deleting one is only ever allowed once.
  return syncOrgProject(projectId, { once: [request] });
}
