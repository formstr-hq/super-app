/**
 * A shared project's cards, straight from and to the relays, for a device that
 * can't reach a computer. The same tags as home-node/src/sharedCards.ts: a
 * change there belongs here too. Here the person's own key signs, and their
 * computers take the changes in like anyone else's.
 *
 * Nothing on the board is trusted to say who wrote it: accounts come from the
 * signature, never from the text.
 */
import { botsOn, readBoard, withoutLate } from "@formstr/concord/board";
import {
  computeRank,
  personOf,
  type KanbanBoard,
  type KanbanCard,
  type KanbanComment,
} from "@formstr/kanban-team";

import { formatNpub } from "../lib/npub";
import { profileName } from "../lib/profileCache";

import type { Account, Author } from "./accounts";
import {
  cleanDriveRef,
  type CardComment,
  type CardLink,
  type CardMedia,
  type CardWrites,
  type PlaceChange,
  type ProjectCard,
} from "./boards";
import { columnsOn } from "./columns";
import { cleanAfter, cleanParent } from "./epics";
import { peopleOn, teamSdk } from "./sharing";

const HEX = /^[0-9a-f]{64}$/;
const isoOf = (seconds: number) => new Date(seconds * 1000).toISOString();
const tagOf = (tags: string[][], name: string) => tags.find((t) => t[0] === name);
/** Names are other people's text: one line, and not too long. */
const nameOf = (text: string | undefined) =>
  text
    ?.replace(/[\p{Cc}\p{Zl}\p{Zp}\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu, " ")
    .trim()
    .slice(0, 80) || undefined;

/** A date someone wrote, unless it's nonsense or later than the event it's in. */
function claimed(at: string | undefined, seconds: number): string {
  const ms = Date.parse(at ?? "");
  return ms > 0 && ms <= seconds * 1000 ? new Date(ms).toISOString() : isoOf(seconds);
}

/** Where a card belongs, as tags. A name on its own takes it away. */
function placeTags({ kind, parent, after }: PlaceChange, made = false): string[][] {
  const tags = [
    ...(kind === undefined ? [] : [kind ? ["karm-kind", kind] : ["karm-kind"]]),
    ...(parent === undefined ? [] : [parent ? ["karm-parent", parent] : ["karm-parent"]]),
    ...(after === undefined ? [] : [["karm-after", ...cleanAfter(after)]]),
  ];
  return made ? tags.filter((t) => t.length > 1) : tags;
}

export function readCards(
  board: KanbanBoard,
  cards: KanbanCard[],
  comments: KanbanComment[],
): ProjectCard[] {
  const columns = columnsOn(board);
  // People's names, only as their own computers give them.
  const names = new Map<string, string>();
  const nameIt = (signer: string, name: string | undefined) => {
    const clean = nameOf(name);
    if (clean) names.set(personOf(board, signer), clean);
  };
  for (const c of cards) nameIt(c.pubkey, tagOf(c.rawTags, "karm-name")?.[1]);
  for (const c of comments) if (!c.rotated) nameIt(c.pubkey, tagOf(c.rawTags, "karm-by")?.[3]);
  const account = (signer: string): Account => {
    const pubkey = personOf(board, signer);
    return { pubkey, name: names.get(pubkey) };
  };

  const bots = new Set(botsOn(board).map((b) => b.pubkey));
  const said = new Map<string, CardComment[]>();
  for (const c of comments) {
    if (!c.content.trim()) continue;
    const [, kind, name, , at] = tagOf(c.rawTags, "karm-by") ?? [];
    // A bot has a name of its own, and can't pass for its person.
    const isBot = !c.rotated && bots.has(c.pubkey);
    const by = kind === "agent" || kind === "karm" ? kind : isBot ? "agent" : "person";
    const comment: CardComment = {
      id: c.id,
      by,
      name: by === "karm" ? "Karm" : (nameOf(name) ?? "An agent"),
      account: account(c.authorPubkey),
      text: c.content.trim(),
      at: claimed(at, c.createdAt),
    };
    said.set(c.cardId, [...(said.get(c.cardId) ?? []), comment]);
  }

  // Drive copies saved on comments travel as card tags (with their keys, for
  // everyone on the shared board) so they still play without the computer.
  const commentMedia = new Map<string, CardMedia[]>();
  for (const c of cards) {
    for (const t of c.rawTags) {
      if (t[0] !== "karm-media" || t.length < 8) continue;
      const [, commentId, kind, mime, name, mediaPath, sizeText, driveJson] = t;
      if (!commentId || !name) continue;
      if (kind !== "video" && kind !== "image" && kind !== "audio") continue;
      let raw: unknown;
      try {
        raw = JSON.parse(driveJson ?? "");
      } catch {
        continue;
      }
      const drive = cleanDriveRef(raw);
      if (!drive) continue;
      const size = Number(sizeText);
      const key = `${c.id}:${commentId}`;
      commentMedia.set(key, [
        ...(commentMedia.get(key) ?? []),
        {
          name: name.slice(0, 200),
          ...(mediaPath ? { path: mediaPath.slice(0, 2000) } : {}),
          kind,
          mime: (mime || "application/octet-stream").slice(0, 120),
          ...(sizeText && Number.isFinite(size) && size >= 0 ? { size } : {}),
          drive,
        },
      ]);
    }
  }

  return cards
    .filter((c) => !c.binned)
    .sort((a, b) => a.rank - b.rank || (a.id < b.id ? -1 : 1))
    .map((c): ProjectCard => {
      const agent = nameOf(tagOf(c.rawTags, "karm-author")?.[1]);
      const author: Author = { agent, account: account(c.authorPubkey) };
      const worker = tagOf(c.rawTags, "karm-agent");
      const links = c.rawTags.flatMap(([name, id, kind, target, title, pubkey]): CardLink[] => {
        if (name !== "karm-link" || !id || !target) return [];
        if (kind !== "doc" && !(kind === "web" && /^https?:\/\//i.test(target))) return [];
        const by = HEX.test(pubkey ?? "") ? { pubkey, name: names.get(pubkey) } : undefined;
        return [{ id, kind, target, title: title || undefined, account: by }];
      });
      return {
        id: c.id,
        title: c.title,
        description: c.description,
        kind: tagOf(c.rawTags, "karm-kind")?.[1] === "epic" ? "epic" : undefined,
        parent: cleanParent(tagOf(c.rawTags, "karm-parent")?.[1]),
        after: cleanAfter(tagOf(c.rawTags, "karm-after")?.slice(1)),
        author,
        column: columns.find((x) => x.id === c.status)?.id ?? "todo",
        assignees: c.assignees.filter((p) => HEX.test(p)),
        agent: worker?.[1] || undefined,
        agentName: nameOf(worker?.[4]),
        model: nameOf(worker?.[5]),
        workingUntil: worker?.[6] || undefined,
        runFor: HEX.test(worker?.[2] ?? "")
          ? { pubkey: worker![2], name: names.get(worker![2]) ?? nameOf(worker![3]) }
          : undefined,
        links,
        comments: (said.get(c.id) ?? [])
          .sort((a, b) => a.at.localeCompare(b.at))
          .map((comment) => {
            const media = commentMedia.get(`${c.id}:${comment.id}`);
            return media?.length ? { ...comment, media } : comment;
          }),
        createdAt: claimed(tagOf(c.rawTags, "karm-created")?.[1], c.firstCreatedAt ?? c.createdAt),
        updatedAt: isoOf(c.createdAt),
      };
    });
}

export interface SharedBoard {
  board: KanbanBoard;
  /** As the SDK has them, to change them. */
  raw: KanbanCard[];
  comments: KanbanComment[];
  cards: ProjectCard[];
}

/** Something just saved. */
export interface Change {
  card?: KanbanCard;
  comment?: KanbanComment;
}

/** The board with a change already on it, without asking the relays again. */
export function withChange({ board, ...before }: SharedBoard, change: Change): SharedBoard {
  const { card, comment } = change;
  const raw = card ? [...before.raw.filter((c) => c.id !== card.id), card] : before.raw;
  const comments = comment ? [...before.comments, comment] : before.comments;
  return { board, raw, comments, cards: readCards(board, raw, comments) };
}

export async function fetchShared(board: KanbanBoard, sdk = teamSdk): Promise<SharedBoard> {
  const { all, cards: raw, comments } = await readBoard(sdk, board);
  return { board, raw, comments, cards: readCards(all, raw, comments) };
}

// What a computer keeps (home-node/src/boards.ts). It would cut off anything longer.
const MAX = { title: 200, description: 20_000, comment: 8000, target: 2000 };
const MAX_LINKS = 50;
const MAX_ASSIGNEES = 50;
function text(value: string, field: keyof typeof MAX): string {
  const v = value.trim();
  if (v.length > MAX[field]) throw new Error(`That ${field} is too long.`);
  if (!v && field !== "description") throw new Error(`The ${field} can't be empty.`);
  return v;
}

/**
 * Changes to a shared board, signed by the person `me`. Each is done once a relay
 * has it; `changed` gets what was saved, so nobody waits for a new read.
 *
 * `current` has to be the board as the relays have it, not a saved copy: that may
 * have an old key, which people who were removed can read.
 */
/** What this account is called, for others to see on what it signs. */
export function ownName(me: string): string {
  const called = profileName(me);
  return called && called !== formatNpub(me) ? called : "";
}

export function sharedWrites(
  current: () => Promise<SharedBoard>,
  me: string,
  changed: (change: Change) => void,
): CardWrites & { move: (cardId: string, column: string, index?: number) => Promise<void> } {
  const myName = ownName(me);
  const signed = ["karm-name", myName];
  const find = ({ raw }: SharedBoard, id: string) => {
    const card = raw.find((c) => c.id === id && !c.binned);
    if (!card) throw new Error("That card is no longer on the board.");
    return card;
  };
  const change = async (id: string, draft: Parameters<typeof teamSdk.updateCard>[2]) => {
    const now = await current();
    const sdk = await withoutLate(teamSdk, now.board);
    const card = await sdk.updateCard(now.board, find(now, id), {
      ...draft,
      extraTags: [...(draft.extraTags ?? []), signed],
    });
    changed({ card });
  };
  const linkTags = async (id: string) =>
    find(await current(), id).rawTags.filter((t) => t[0] === "karm-link" && t.length > 1);
  // The bare one says "none left" when there are no others.
  const setLinks = (id: string, links: string[][]) =>
    change(id, { extraTags: [["karm-link"], ...links] });

  return {
    away: true,
    async addCard(_, { id, title, description = "", column = "todo", ...place }) {
      const draft = { title: text(title, "title"), description: text(description, "description") };
      const { board, raw } = await current();
      // Said to have failed, but it got there.
      if (raw.some((c) => c.id === id)) return;
      const ranks = raw
        .filter((c) => c.status === column && !c.binned)
        .map((c) => c.rank)
        .sort((a, b) => a - b);
      const card = await teamSdk.createCard(board, {
        ...draft,
        id,
        status: column,
        rank: computeRank(ranks, ranks.length),
        extraTags: [["karm-created", new Date().toISOString()], ...placeTags(place, true), signed],
      });
      changed({ card });
    },
    // The empty names say a person wrote it, not an agent.
    updateCard: async (_, id, { title, description, ...place }) =>
      change(id, {
        ...(title === undefined ? {} : { title: text(title, "title") }),
        ...(description === undefined ? {} : { description: text(description, "description") }),
        extraTags: [
          ...(title === undefined ? [] : [["karm-title-by", ""]]),
          ...(description === undefined ? [] : [["karm-text-by", ""]]),
          ...placeTags(place),
        ],
      }),
    async commentOnCard(_, id, said, mentions = []) {
      const content = text(said, "comment");
      const now = await current();
      const at = new Date().toISOString();
      const comment = await teamSdk.createComment(now.board, find(now, id).id, {
        content,
        ...(mentions.length ? { mentions } : {}),
        extraTags: [["karm-by", "person", myName, myName, at]],
      });
      changed({ comment });
    },
    async linkToCard(_, id, address, title = "") {
      const target = text(address, "target");
      if (!/^https?:\/\//i.test(target) || !URL.canParse(target))
        throw new Error("That isn't a web address. It starts with https://");
      const links = await linkTags(id);
      if (links.some((t) => t[2] === "web" && t[3] === target)) return;
      if (links.length >= MAX_LINKS) throw new Error("This card has too many links.");
      const name = title.trim().slice(0, MAX.title);
      await setLinks(id, [
        ...links,
        ["karm-link", crypto.randomUUID(), "web", target, name, me, myName],
      ]);
    },
    unlinkFromCard: async (_, id, linkId) =>
      setLinks(
        id,
        (await linkTags(id)).filter((t) => t[1] !== linkId),
      ),
    async assignCard(_, id, person, assigned) {
      const now = await current();
      const { assignees } = find(now, id);
      if (assignees.includes(person) === assigned) return;
      // Someone who left can still be taken off.
      if (assigned && !peopleOn(now.board).some((p) => p.pubkey === person))
        throw new Error("That person isn't on this project.");
      if (assigned && assignees.length >= MAX_ASSIGNEES)
        throw new Error("This card is assigned to too many people.");
      await change(id, {
        assignees: assigned ? [...assignees, person] : assignees.filter((p) => p !== person),
      });
    },
    async deleteCard(_, id) {
      const now = await current();
      const sdk = await withoutLate(teamSdk, now.board);
      changed({ card: await sdk.binCard(now.board, find(now, id)) });
    },
    async move(id, column, index) {
      const now = await current();
      find(now, id);
      const live = now.raw.filter((c) => !c.binned);
      const last = live.filter((c) => c.status === column && c.id !== id).length;
      const sdk = await withoutLate(teamSdk, now.board);
      const card = await sdk.moveCard(now.board, live, id, column, index ?? last);
      changed({ card });
    },
  };
}
