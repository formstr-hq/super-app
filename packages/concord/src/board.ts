/**
 * A project's board in an organization. The cards are the same as on any shared
 * board; who may write them, and the keys they're under, come from the
 * organization instead of from whoever made the board. Prototype.
 */
import type { KanbanSDK } from "@formstr/kanban-sdk";
import {
  type Column,
  type KanbanBoard,
  type KanbanCard,
  type KanbanComment,
} from "@formstr/kanban-sdk";
import { nip19 } from "nostr-tools";

import { bytesToHex, groupFromSecret, sha256, utf8ToBytes } from "./derive.js";
import {
  COPY,
  copiesFilter,
  copiesOf,
  readBoard,
  withLeavers,
  withoutLate,
  type OrgBoard,
} from "./leavers.js";
import type { Org } from "./org.js";
import { CAN, type Channel } from "./roster.js";

export { COPY, copiesFilter, readBoard, withLeavers, withoutLate };

const CARDS = "karm/cards";
const opened = new WeakMap<Org, OrgBoard["opened"]>();

/** People's bots on a board. The library only knows them as computers. */
export interface BoardBot {
  pubkey: string;
  /** Whose it is. */
  person: string;
  /** The computer it runs on. */
  name: string;
}
export const botsOn = (board: KanbanBoard): BoardBot[] =>
  (board.team?.computers ?? []).filter((c) => (c as { bot?: boolean }).bot);

export function boardOf(org: Org, project: Channel): OrgBoard {
  const keys = org
    .secretsFor(project.id, CARDS)
    .map((s) => nip19.nsecEncode(groupFromSecret(s).sk));
  const copies: OrgBoard["opened"] = opened.get(org) ?? new Map();
  opened.set(org, copies);
  const owner = org.membership().owner;
  const members = org.members();
  const people = members.filter((m) => !m.computerOf).map((m) => m.pubkey);
  // Who may keep somebody's comments under that person's name.
  const admins = people.filter((p) => p !== owner && org.can(CAN.BAN, p));
  const { columns, goal } = (project.custom?.["karm/project"] ?? {}) as {
    columns?: Column[];
    goal?: string;
  };
  return {
    id: project.id,
    pubkey: owner,
    eventId: "",
    title: project.name,
    description: typeof goal === "string" ? goal : "",
    columns: Array.isArray(columns) ? columns : [],
    admins,
    participants: people.filter((p) => p !== owner && !admins.includes(p)),
    legacyViewers: [],
    former: org.former(project.id),
    leftOut: org.leftOut(project.id),
    epochs: org
      .projectKeys(project.id)
      .map((k) => k.epoch)
      .reverse(),
    opened: copies,
    baked: 0,
    noZap: true,
    createdAt: 0,
    legacy: false,
    isPrivate: true,
    viewKey: keys[0],
    rawTags: [],
    team: {
      firstKey: keys.at(-1)!,
      relay: "",
      keys: [...keys].reverse(),
      computers: members
        .filter((m) => m.computerOf && people.includes(m.computerOf))
        .map((m) => ({
          pubkey: m.pubkey,
          person: m.computerOf!,
          name: m.computerName ?? "",
          ...(m.bot ? { bot: true } : {}),
        })),
      needsKey: false,
      hasCurrentKey: true,
      lastChange: org.epoch,
    },
  };
}

// ── Shared projects that moved into an organization ──

/**
 * What a project in an organization says about the shared board it was before.
 * People who were on that one recognise it, by its key; it tells the others
 * nothing, and nobody who wasn't on it can claim it.
 */
export const movedMark = (coordinate: string, firstKey: string): string =>
  bytesToHex(sha256(utf8ToBytes(`karm/moved ${coordinate} ${firstKey}`)));

export const movedFrom = (project: Channel): string | undefined => {
  const mark = (project.custom?.["karm/project"] as { from?: unknown } | undefined)?.from;
  return typeof mark === "string" ? mark : undefined;
};

/** Relays hand out events by date, a few hundred at a time, so don't write faster than that. */
const PER_SECOND = 90;
/** Each takes a few round trips, which would add up one after the other. */
const AT_ONCE = 8;
/** People going on with the old board meanwhile add a few more at most. */
const ROUNDS = 10;

async function sendAll(
  writes: (() => Promise<unknown>)[],
  onProgress: (done: number, total: number) => void = () => {},
): Promise<void> {
  for (let done = 0; done < writes.length; done += AT_ONCE) {
    onProgress(done, writes.length);
    const began = Date.now();
    // All of them, also when one fails: nothing may still be on its way when it's done again.
    const sent = await Promise.allSettled(
      writes.slice(done, done + AT_ONCE).map((write) => write()),
    );
    const failed = sent.find((r) => r.status === "rejected");
    if (failed) throw failed.reason;
    const early = (AT_ONCE * 1000) / PER_SECOND - (Date.now() - began);
    if (early > 0) await new Promise((r) => setTimeout(r, early));
  }
}

/**
 * Copy the cards and comments of one board to another, under the names of who
 * wrote them. That takes an admin of the other one. What's there already isn't
 * sent again, so it can stop and go on; what changes meanwhile goes along.
 * It's only done once nothing is left to copy, and throws if that doesn't come.
 */
export async function copyBoard(
  sdk: KanbanSDK,
  me: string,
  from: KanbanBoard,
  to: KanbanBoard,
  onProgress: (done: number, total: number) => void = () => {},
): Promise<void> {
  const boardCoordinate = `32301:${to.pubkey}:${to.id}`;
  for (let round = 0; ; round++) {
    const [{ cards, comments }, { cards: cardsThere, comments: commentsThere }] = await Promise.all(
      [readBoard(sdk, from), readBoard(sdk, to)],
    );
    const copied = new Map(cardsThere.map((c) => [c.id, c.createdAt]));
    const has = new Set(commentsThere.map((c) => `${c.id} ${c.authorPubkey} ${c.content}`));
    const kept = cards.filter((c) => !c.binned || copied.has(c.id));
    const ids = new Set(kept.map((c) => c.id));
    const writes = [
      // A copy is always dated later than what it's of.
      ...kept
        .filter((c) => !(copied.get(c.id)! > c.createdAt))
        .map((c) => () => sdk.updateCard(to, { ...madeBy(c), boardCoordinate }, {})),
      ...comments
        .filter((c) => ids.has(c.cardId) && !has.has(`${c.id} ${c.authorPubkey} ${c.content}`))
        .map((c) => () => sdk.updateComment(to, underTheirName({ ...c, boardCoordinate }, me), {})),
    ];
    if (!writes.length) return;
    if (round === ROUNDS)
      throw new Error("The old board keeps changing. Try again when nobody is working on it.");
    await sendAll(writes, onProgress);
  }
}

/** Its author as a person: the key of their computer means nothing on another board. */
function madeBy(c: KanbanCard): KanbanCard {
  const rest = c.rawTags.filter((t) => t[0] !== "original-author" && t[0] !== "rotated-author");
  return { ...c, rawTags: [...rest, ["original-author", c.authorPubkey]] };
}

/** The library only lets authors change comments; the tags say whose it is. */
function underTheirName(c: KanbanComment, me: string): KanbanComment {
  const rest = c.rawTags.filter((t) => t[0] !== "rotated-author" && t[0] !== "written");
  const theirs = [
    ["rotated-author", c.authorPubkey],
    ["written", String(c.createdAt)],
  ];
  return { ...c, authorPubkey: me, rawTags: [...rest, ...theirs] };
}

/**
 * Have this organization keep the work of people before it's without them: once
 * they're out, saving a card again would otherwise take it off the board. Before
 * the keys are renewed, not after: if it stops halfway, nothing is lost and it
 * can be done again.
 */
export function keepWork(org: Org, sdk: KanbanSDK): void {
  org.beforeLeavingOut = async (people) => {
    for (const project of org.projects())
      await sendAll(await copiesOf(sdk, boardOf(org, project), people));
  };
}

/**
 * For an owner's or admin's app, before the keys of a shared board are changed:
 * sign the cards and comments of whoever left again, under their names.
 */
export async function keepLeaversWork(
  sdk: KanbanSDK,
  me: string,
  board: KanbanBoard,
): Promise<void> {
  const all = await withLeavers(sdk, board);
  const writers = (b: KanbanBoard) => [
    ...b.admins,
    ...b.participants,
    ...b.team!.computers.map((c) => c.pubkey),
  ];
  const here = new Set(writers(board));
  const gone = writers(all).filter((p) => !here.has(p));
  if (gone.length) await signAgain(sdk, me, all, new Set(gone));
}

/** Only what would be lost, or look different, without them: so it can stop halfway and go on. */
async function signAgain(
  sdk: KanbanSDK,
  me: string,
  board: KanbanBoard,
  gone: Set<string>,
): Promise<void> {
  const stays = (p: string) => !gone.has(p);
  const without: KanbanBoard = {
    ...board,
    admins: board.admins.filter(stays),
    participants: board.participants.filter(stays),
    team: {
      ...board.team!,
      computers: board.team!.computers.filter((c) => stays(c.pubkey) && stays(c.person)),
    },
  };
  const [cards, comments, remaining] = await Promise.all([
    sdk.fetchCards(board),
    sdk.fetchComments(board),
    sdk.fetchCards(without),
  ]);
  const says = (c: KanbanCard) =>
    JSON.stringify([c.authorPubkey, ...c.rawTags.filter((t) => t[0] !== "changed").sort()]);
  const kept = new Map(remaining.map((c) => [c.id, says(c)]));
  await sendAll([
    ...cards
      .filter((c) => kept.get(c.id) !== says(c))
      .map((c) => () => sdk.updateCard(board, byPerson(c), {})),
    ...comments
      .filter((c) => gone.has(c.pubkey))
      .map((c) => () => sdk.updateComment(board, underTheirName(c, me), {})),
  ]);
}

/**
 * The library would name the computer a card was made on, which means nothing
 * once that's gone. Without an id it takes this as the newest version. The name
 * has to win over versions from the same second that don't say it: of two such
 * stamps the library takes the one whose signer sorts first, and "" always does.
 */
function byPerson(c: KanbanCard): KanbanCard {
  const named = madeBy(c);
  const rest = named.rawTags.filter((t) => !(t[0] === "changed" && t[1] === "original-author"));
  const stamp = ["changed", "original-author", String(c.createdAt), ""];
  return { ...named, eventId: "", rawTags: [...rest, stamp] };
}
