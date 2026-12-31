/**
 * A project's board in an organization. The cards are the same as on any shared
 * board; who may write them, and the keys they're under, come from the
 * organization instead of from whoever made the board. Prototype.
 */
import { groupFromSecret, type Channel, type Org } from "@formstr/concord";
import type { KanbanSDK } from "@formstr/kanban-sdk";
import { type Column, type KanbanBoard } from "@formstr/kanban-sdk";
import { nip19 } from "nostr-tools";

const CARDS = "karm/cards";

export function boardOf(org: Org, project: Channel): KanbanBoard {
  const keys = org
    .secretsFor(project.id, CARDS)
    .map((s) => nip19.nsecEncode(groupFromSecret(s).sk));
  const owner = org.membership().owner;
  const members = org.members();
  const people = members.filter((m) => !m.computerOf).map((m) => m.pubkey);
  const columns = (project.custom?.["karm/project"] as { columns?: Column[] } | undefined)?.columns;
  return {
    id: project.id,
    pubkey: owner,
    title: project.name,
    description: "",
    columns: columns ?? [],
    admins: [],
    participants: people.filter((p) => p !== owner),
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
  } as unknown as KanbanBoard;
}

/**
 * Remove people, and keep the work they did: only members' cards count, so
 * theirs are signed again by whoever removes them.
 */
export async function removeFromOrg(org: Org, sdk: KanbanSDK, people: string[]): Promise<void> {
  await org.sync();
  const cards = await Promise.all(
    org.projects().map(async (p) => ({ id: p.id, cards: await sdk.fetchCards(boardOf(org, p)) })),
  );
  const gone = new Set(await org.remove(people));
  for (const { id, cards: all } of cards) {
    const board = boardOf(org, org.projects().find((p) => p.id === id)!);
    for (const card of all)
      if (gone.has(card.pubkey) || Object.values(card.changedBy ?? {}).some((p) => gone.has(p)))
        await sdk.updateCard(board, card, {});
  }
}
