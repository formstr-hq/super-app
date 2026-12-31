/**
 * A project's board in an organization. The cards are the same as on any shared
 * board; who may write them, and the keys they're under, come from the
 * organization instead of from whoever made the board. Prototype.
 */
import type { KanbanSDK } from "@formstr/kanban-sdk";
import { type Column, type KanbanBoard } from "@formstr/kanban-sdk";
import { nip19 } from "nostr-tools";

import { groupFromSecret } from "./derive.js";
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
    for (const c of await sdk.fetchComments(board)) {
      if (!gone.has(c.pubkey)) continue;
      const rest = c.rawTags.filter((t) => t[0] !== "rotated-author" && t[0] !== "written");
      const theirs = [
        ["rotated-author", c.authorPubkey],
        ["written", String(c.createdAt)],
      ];
      // The library only lets authors change comments; the tags say whose it is.
      await sdk.updateComment(board, { ...c, authorPubkey: me, rawTags: [...rest, ...theirs] }, {});
    }
  }
}
