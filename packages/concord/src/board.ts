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
import type { Org } from "./org.js";
import { CAN, type Channel } from "./roster.js";

const CARDS = "karm/cards";

export function boardOf(org: Org, project: Channel): KanbanBoard {
  const keys = org
    .secretsFor(project.id, CARDS)
    .map((s) => nip19.nsecEncode(groupFromSecret(s).sk));
  const owner = org.membership().owner;
  // Somebody who left still counts until their work is kept (`shutOutLeavers`).
  const members = [...org.members(), ...org.left()];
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
        .map((m) => ({ pubkey: m.pubkey, person: m.computerOf!, name: m.computerName ?? "" })),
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

/**
 * Copy the cards and comments of one board to another, under the names of who
 * wrote them. That takes an admin of the other one. What's there already isn't
 * sent again, so it can stop and go on; what changes meanwhile goes along.
 */
export async function copyBoard(
  sdk: KanbanSDK,
  me: string,
  from: KanbanBoard,
  to: KanbanBoard,
  onProgress: (done: number, total: number) => void = () => {},
): Promise<void> {
  const boardCoordinate = `32301:${to.pubkey}:${to.id}`;
  for (let round = 0; round < 5; round++) {
    const [cards, comments, cardsThere, commentsThere] = await Promise.all([
      sdk.fetchCards(from),
      sdk.fetchComments(from),
      sdk.fetchCards(to),
      sdk.fetchComments(to),
    ]);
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
 * Remove people, and keep the work they did. Only what members signed counts,
 * so whoever removes them signs theirs again. Before the removal, not after:
 * if it stops halfway, nothing is lost and it can be done again.
 */
export async function removeFromOrg(org: Org, sdk: KanbanSDK, people: string[]): Promise<void> {
  await org.sync();
  await keepWorkOf(org, sdk, [...org.withComputers(people), ...org.left().map((m) => m.pubkey)]);
  await org.remove(people);
}

/** For an admin's app to call now and then: after somebody left, keep their work and renew the keys. */
export async function shutOutLeavers(org: Org, sdk: KanbanSDK): Promise<void> {
  await org.sync();
  if (!org.left().length || !org.can(CAN.BAN | CAN.MANAGE_CHANNELS)) return;
  await keepWorkOf(
    org,
    sdk,
    org.left().map((m) => m.pubkey),
  );
  await org.shutOutLeavers();
}

async function keepWorkOf(org: Org, sdk: KanbanSDK, people: string[]): Promise<void> {
  if (!org.can(CAN.BAN | CAN.MANAGE_CHANNELS)) return;
  const gone = new Set(people);
  const me = await org.signer.getPublicKey();
  for (const project of org.projects()) {
    const board = boardOf(org, project);
    for (const card of await sdk.fetchCards(board))
      if (gone.has(card.pubkey) || Object.values(card.changedBy ?? {}).some((p) => gone.has(p)))
        await sdk.updateCard(board, card, {});
    for (const c of await sdk.fetchComments(board))
      if (gone.has(c.pubkey)) await sdk.updateComment(board, underTheirName(c, me), {});
  }
}
