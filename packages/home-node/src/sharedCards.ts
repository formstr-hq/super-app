/**
 * A project's cards as they travel to other people, and how both sides' changes
 * come together. Pure: teamBoards.ts does the talking.
 *
 * Conversations, and which review comments the agent has been given, mean
 * nothing on another computer and stay here.
 *
 * Nothing a teammate sends is trusted to be well formed, or to say who wrote
 * it: accounts come from the signature, never from the text.
 */
import { botsOn } from "@formstr/concord/board";
import {
  personOf,
  type KanbanBoard,
  type KanbanCard,
  type KanbanComment,
} from "@formstr/kanban-sdk";

import { cleanName, type Account, type Author } from "./authors.js";
import {
  cleanAssignees,
  cleanDriveRef,
  MAX,
  type Card,
  type CardComment,
  type CardLink,
  type DriveFileRef,
} from "./boards.js";
import { readColumns, type Column } from "./columns.js";
import { cleanAfter, cleanParent } from "./epics.js";

export interface SharedRecording {
  commentId: string;
  name: string;
  path?: string;
  kind: "video" | "image" | "audio";
  mime: string;
  size?: number;
  drive: DriveFileRef;
}

/** What of a card is shared, one entry per thing that changes on its own. */
export interface SharedFields {
  title: string;
  description: string;
  place: { column: Card["column"]; rank: number };
  links: CardLink[];
  assignees: string[];
  media: SharedRecording[];
  agent: { id: string; for?: Account; name?: string; model?: string; until?: string } | null;
  review: { agent: string; account?: Account } | null;
  kind: "epic" | null;
  parent: string | null;
  after: string[];
}
export type Field = keyof SharedFields;
export const FIELDS: Field[] = [
  "title",
  "description",
  "place",
  "links",
  "assignees",
  "media",
  "agent",
  "review",
  "kind",
  "parent",
  "after",
];
/** How cards belong together. An app that's too old to show these won't sign them. */
export const GROUPING: Field[] = ["kind", "parent", "after"];

const MAX_SHARED_MEDIA = 50;

/** A card as it was when both sides last agreed. */
export interface Synced {
  fields: SharedFields;
  comments: string[];
}

export interface RemoteCard {
  id: string;
  fields: SharedFields;
  removed: boolean;
  author: Author;
  titleBy: Author;
  descriptionBy: Author;
  createdAt: string;
  updatedAt: string;
  comments: CardComment[];
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const plain = (a: Account): Account =>
  a.name ? { pubkey: a.pubkey, name: a.name } : { pubkey: a.pubkey };

const STEP = 10;

/**
 * Give every card a place in its column that others can sort by. Cards that
 * have one keep it, so moving a card changes only that card.
 */
export function withRanks(cards: Card[]): Card[] {
  const ranks = new Map<Card, number>();
  for (const column of new Set(cards.map((c) => c.column))) {
    const own = cards.filter((c) => c.column === column);
    let before: number | undefined;
    let crowded = false;
    own.forEach((card, i) => {
      let rank = card.rank;
      if (rank === undefined || (before !== undefined && rank <= before)) {
        const after = own
          .slice(i + 1)
          .find((c) => c.rank !== undefined && (before === undefined || c.rank > before))?.rank;
        if (before === undefined) rank = after === undefined ? STEP : after - STEP;
        else rank = after === undefined ? before + STEP : (before + after) / 2;
        if (rank === before || rank === after) crowded = true;
      }
      ranks.set(card, rank);
      before = rank;
    });
    if (crowded) own.forEach((card, i) => ranks.set(card, (i + 1) * STEP));
  }
  return cards.map((c) => (ranks.get(c) === c.rank ? c : { ...c, rank: ranks.get(c) }));
}

export function fieldsOf(card: Card): SharedFields {
  return {
    title: card.title,
    description: card.description,
    place: { column: card.column, rank: card.rank ?? 0 },
    links: card.links.map((l) => ({
      id: l.id,
      kind: l.kind,
      target: l.target,
      ...(l.title ? { title: l.title } : {}),
      ...(l.account ? { account: plain(l.account) } : {}),
    })),
    assignees: cleanAssignees(card.assignees),
    media: (card.recordings ?? [])
      .slice()
      .sort((a, b) =>
        `${a.commentId}:${a.name}:${a.drive.blobHash ?? a.drive.hash ?? ""}`.localeCompare(
          `${b.commentId}:${b.name}:${b.drive.blobHash ?? b.drive.hash ?? ""}`,
        ),
      )
      .map((r) => ({
        commentId: r.commentId,
        name: r.name,
        ...(r.path ? { path: r.path } : {}),
        kind: r.kind,
        mime: r.mime,
        ...(r.size !== undefined ? { size: r.size } : {}),
        drive: r.drive,
      })),
    agent: card.agent
      ? {
          id: card.agent,
          ...(card.runFor ? { for: plain(card.runFor) } : {}),
          ...(card.agentName ? { name: card.agentName } : {}),
          ...(card.model ? { model: card.model } : {}),
          ...(card.workingUntil ? { until: card.workingUntil } : {}),
        }
      : null,
    review: card.review
      ? {
          agent: card.review.agent,
          ...(card.review.account ? { account: plain(card.review.account) } : {}),
        }
      : null,
    kind: card.kind ?? null,
    parent: card.parent ?? null,
    after: cleanAfter(card.after),
  };
}

/** What changed here since both sides last agreed, and isn't already so there. */
export const changedFields = (
  here: SharedFields,
  agreed: SharedFields,
  there: SharedFields,
): Field[] => {
  // Saved before cards could be assigned, hold Drive recordings or be in an epic:
  // nobody/none were, so what others did since comes in.
  const before = {
    ...agreed,
    assignees: agreed.assignees ?? [],
    media: agreed.media ?? [],
    kind: agreed.kind ?? null,
    parent: agreed.parent ?? null,
    after: agreed.after ?? [],
  };
  return FIELDS.filter((f) => !same(here[f], before[f]) && !same(here[f], there[f]));
};

const accountTags = (a: Account | undefined) => [a?.pubkey ?? "", a?.name ?? ""];

/** Fields as the SDK wants them. */
export function draftOf(fields: SharedFields, only: Field[], card: Card, me: Account) {
  const extraTags: string[][] = [];
  const draft: Record<string, unknown> = {};
  const agentOf = (by: Author[] | undefined) => by?.at(-1)?.agent ?? "";
  for (const field of only) {
    if (field === "title") {
      draft.title = fields.title;
      extraTags.push(["karm-title-by", agentOf(card.titleBy)]);
    } else if (field === "description") {
      draft.description = fields.description;
      extraTags.push(["karm-text-by", agentOf(card.descriptionBy)]);
    } else if (field === "place") {
      draft.status = fields.place.column;
      draft.rank = fields.place.rank;
    } else if (field === "links") {
      extraTags.push(["karm-link"]);
      for (const l of fields.links)
        extraTags.push([
          "karm-link",
          l.id,
          l.kind,
          l.target,
          l.title ?? "",
          ...accountTags(l.account),
        ]);
    } else if (field === "assignees") {
      draft.assignees = fields.assignees;
    } else if (field === "media") {
      extraTags.push(["karm-media"]);
      for (const m of fields.media)
        extraTags.push([
          "karm-media",
          m.commentId,
          m.kind,
          m.mime,
          m.name,
          m.path ?? "",
          m.size !== undefined ? String(m.size) : "",
          JSON.stringify(m.drive),
        ]);
    } else if (field === "agent") {
      extraTags.push(
        fields.agent
          ? [
              "karm-agent",
              fields.agent.id,
              ...accountTags(fields.agent.for),
              fields.agent.name ?? "",
              fields.agent.model ?? "",
              fields.agent.until ?? "",
            ]
          : ["karm-agent"],
      );
    } else if (field === "kind") {
      extraTags.push(fields.kind ? ["karm-kind", fields.kind] : ["karm-kind"]);
    } else if (field === "parent") {
      extraTags.push(fields.parent ? ["karm-parent", fields.parent] : ["karm-parent"]);
    } else if (field === "after") {
      extraTags.push(["karm-after", ...fields.after]);
    } else {
      extraTags.push(
        fields.review
          ? ["karm-review", fields.review.agent, ...accountTags(fields.review.account)]
          : ["karm-review"],
      );
    }
  }
  extraTags.push(["karm-name", me.name ?? ""]);
  return { ...draft, extraTags };
}

export const commentTags = (c: CardComment, me: Account): string[][] => [
  ["karm-by", c.by, c.name, me.name ?? "", c.at],
];

const HEX = /^[0-9a-f]{64}$/;
const cut = (text: string | undefined, max: number) => (text ?? "").slice(0, max);
const isoOf = (seconds: number) => new Date(seconds * 1000).toISOString();

/** A date someone wrote, unless it's nonsense or later than the event it's in. */
function claimed(at: string | undefined, seconds: number): string {
  const ms = Date.parse(at ?? "");
  return ms > 0 && ms <= seconds * 1000 ? new Date(ms).toISOString() : isoOf(seconds);
}

/** The shared board's columns, in our own terms. */
export const columnsOn = (board: KanbanBoard): Column[] =>
  readColumns([...board.columns].sort((a, b) => a.order - b.order));

/** What's on the shared board, read into our own terms. */
export function readRemote(
  board: KanbanBoard,
  cards: KanbanCard[],
  comments: KanbanComment[],
): RemoteCard[] {
  const columns = new Set<string | undefined>(columnsOn(board).map((c) => c.id));
  // People's names, only as their own computers give them.
  const names = new Map<string, string>();
  const nameIt = (signer: string, name: string | undefined) => {
    const clean = cleanName(name);
    if (clean) names.set(personOf(board, signer), clean);
  };
  for (const c of cards) nameIt(c.pubkey, c.rawTags.find((t) => t[0] === "karm-name")?.[1]);
  for (const c of comments)
    if (!c.rotated) nameIt(c.pubkey, c.rawTags.find((t) => t[0] === "karm-by")?.[3]);

  const bots = new Set(botsOn(board).map((b) => b.pubkey));
  const account = (pubkey: string): Account => {
    const person = personOf(board, pubkey);
    const name = names.get(person);
    return name ? { pubkey: person, name } : { pubkey: person };
  };
  const mentioned = (pubkey?: string, name?: string): { account?: Account } => {
    if (!pubkey || !HEX.test(pubkey)) return {};
    const known = names.get(pubkey) ?? cleanName(name);
    return { account: known ? { pubkey, name: known } : { pubkey } };
  };

  const said = new Map<string, CardComment[]>();
  for (const c of comments) {
    const [, by, name, , at] = c.rawTags.find((t) => t[0] === "karm-by") ?? [];
    const who = account(c.authorPubkey);
    const text = cut(c.content.trim(), MAX.comment);
    if (!text) continue;
    // A bot has a name of its own, and can't pass for its person.
    const kind =
      by === "agent" || by === "karm" ? by : !c.rotated && bots.has(c.pubkey) ? "agent" : "person";
    said.set(c.cardId, [
      ...(said.get(c.cardId) ?? []),
      {
        id: c.id,
        by: kind,
        name: kind === "karm" ? "Karm" : (cleanName(name) ?? (kind === "agent" ? "An agent" : "")),
        account: who,
        text,
        at: claimed(at, c.createdAt),
      },
    ]);
  }

  return cards.map((card) => {
    const tag = (name: string) => card.rawTags.find((t) => t[0] === name);
    const by = (field: string, label: string): Author => {
      const agent = cleanName(tag(label)?.[1]);
      return {
        ...(agent ? { agent } : {}),
        account: account(card.changedBy?.[field] ?? card.pubkey),
      };
    };
    const links = card.rawTags.flatMap((t): CardLink[] => {
      const [name, id, kind, target, title, pubkey, who] = t;
      if (name !== "karm-link" || !id || !target || target.length > MAX.target) return [];
      if (kind !== "doc" && !(kind === "web" && /^https?:\/\//i.test(target))) return [];
      return [
        {
          id,
          kind,
          target,
          ...(title ? { title: cut(title, MAX.title) } : {}),
          ...mentioned(pubkey, who),
        },
      ];
    });
    const media = card.rawTags
      .flatMap((t): SharedRecording[] => {
        const [name, commentId, kind, mime, mediaName, mediaPath, sizeText, driveJson] = t;
        if (name !== "karm-media" || !commentId || !mediaName) return [];
        if (kind !== "video" && kind !== "image" && kind !== "audio") return [];
        let raw: unknown;
        try {
          raw = JSON.parse(driveJson ?? "");
        } catch {
          return [];
        }
        const drive = cleanDriveRef(raw);
        if (!drive) return [];
        const size = Number(sizeText);
        return [
          {
            commentId: cut(commentId, 100),
            name: cut(mediaName, MAX.title),
            ...(mediaPath ? { path: cut(mediaPath, MAX.target) } : {}),
            kind,
            mime: cut(mime || "application/octet-stream", 120),
            ...(Number.isFinite(size) && size >= 0 && sizeText ? { size } : {}),
            drive,
          },
        ];
      })
      .slice(-MAX_SHARED_MEDIA);
    const agent = tag("karm-agent");
    const review = tag("karm-review");
    const agentName = cleanName(tag("karm-author")?.[1]);
    const runFor = agent && mentioned(agent[2], agent[3]).account;
    const [called, model] = [cleanName(agent?.[4]), cleanName(agent?.[5])];
    return {
      id: card.id,
      removed: card.binned,
      fields: {
        title: cut(card.title, MAX.title),
        description: cut(card.description, MAX.description),
        place: { column: columns.has(card.status) ? card.status! : "todo", rank: card.rank },
        links,
        assignees: cleanAssignees(card.assignees),
        media,
        agent: agent?.[1]
          ? {
              id: cut(agent[1], 100),
              ...(runFor ? { for: runFor } : {}),
              ...(called ? { name: called } : {}),
              ...(model ? { model } : {}),
              ...(Date.parse(agent[6] ?? "") > 0 ? { until: cut(agent[6], 30) } : {}),
            }
          : null,
        review: review?.[1]
          ? { agent: cut(review[1], 100), ...mentioned(review[2], review[3]) }
          : null,
        kind: tag("karm-kind")?.[1] === "epic" ? "epic" : null,
        parent: cleanParent(tag("karm-parent")?.[1]) ?? null,
        after: cleanAfter(tag("karm-after")?.slice(1)),
      },
      author: { ...(agentName ? { agent: agentName } : {}), account: account(card.authorPubkey) },
      titleBy: by("title", "karm-title-by"),
      descriptionBy: by("description", "karm-text-by"),
      createdAt: claimed(tag("karm-created")?.[1], card.firstCreatedAt ?? card.createdAt),
      updatedAt: isoOf(card.createdAt),
      comments: said.get(card.id) ?? [],
    };
  });
}

/**
 * The cards here after a sync. `before` is what was here when it began: what
 * changed since then stays, and goes out with the next one.
 */
export function applyRemote(
  here: Card[],
  before: Card[],
  remote: RemoteCard[],
  me: Account,
): Card[] {
  const started = new Map(before.map((c) => [c.id, c]));
  const incoming = new Map(remote.map((r) => [r.id, r]));
  const next: Card[] = [];

  for (const card of here) {
    const r = incoming.get(card.id);
    if (!r) next.push(card);
    else if (!r.removed) next.push(merge(card, started.get(card.id) ?? card, r, me));
  }
  const have = new Set(here.map((c) => c.id));
  for (const r of remote) {
    // Removed here while syncing: that goes out next time.
    if (r.removed || have.has(r.id) || started.has(r.id)) continue;
    const blank: Card = {
      id: r.id,
      title: "",
      description: "",
      column: "todo",
      links: [],
      comments: [],
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    };
    next.push(merge(blank, blank, r, me));
  }
  return next.sort((a, b) => (a.rank ?? 0) - (b.rank ?? 0) || (a.id < b.id ? -1 : 1));
}

function merge(card: Card, started: Card, r: RemoteCard, me: Account): Card {
  const now = fieldsOf(card);
  const then = fieldsOf(started);
  const take = (f: Field) => same(now[f], then[f]) && !same(now[f], r.fields[f]);
  const next: Card = { ...card, author: card.author ?? r.author, createdAt: r.createdAt };
  let changed = false;
  const mark = () => (changed = true);

  // Our own text keeps the finer record we have of it (person or which agent).
  const ours = (by: Author) => by.account?.pubkey === me.pubkey;
  if (take("title") && mark()) next.title = r.fields.title;
  if (next.title === r.fields.title && (!ours(r.titleBy) || !next.titleBy))
    next.titleBy = [r.titleBy];
  if (take("description") && mark()) next.description = r.fields.description;
  if (!next.description) delete next.descriptionBy;
  else if (
    next.description === r.fields.description &&
    (!ours(r.descriptionBy) || !next.descriptionBy)
  )
    next.descriptionBy = [r.descriptionBy];
  if (take("place") && mark()) {
    next.column = r.fields.place.column;
    next.rank = r.fields.place.rank;
  }
  if (take("links") && mark()) next.links = r.fields.links;
  if (take("assignees") && mark()) {
    if (r.fields.assignees.length) next.assignees = r.fields.assignees;
    else delete next.assignees;
  }
  if (take("media") && mark()) {
    if (r.fields.media.length) next.recordings = r.fields.media.map((m) => ({ ...m }));
    else delete next.recordings;
  }
  if (take("agent") && mark()) {
    // Somebody else's agent has it now: our conversation about it isn't the card's any more.
    if (r.fields.agent?.for?.pubkey !== me.pubkey || r.fields.agent.id !== card.agent)
      delete next.sessionId;
    next.agent = r.fields.agent?.id;
    next.runFor = r.fields.agent?.for;
    next.agentName = r.fields.agent?.name;
    next.model = r.fields.agent?.model;
    next.workingUntil = r.fields.agent?.until;
    for (const key of ["agent", "runFor", "agentName", "model", "workingUntil"] as const)
      if (!next[key]) delete next[key];
  }
  if (take("review") && mark()) {
    if (!r.fields.review) delete next.review;
    // No conversation here: it's on another computer.
    else next.review = { ...r.fields.review, sessionId: "" };
  }
  if (take("kind") && mark()) next.kind = r.fields.kind ?? undefined;
  if (take("parent") && mark()) next.parent = r.fields.parent ?? undefined;
  if (take("after") && mark()) next.after = r.fields.after.length ? r.fields.after : undefined;
  for (const key of ["kind", "parent", "after"] as const) if (!next[key]) delete next[key];

  const known = new Map(card.comments.map((c) => [c.id, c]));
  const comments = [...card.comments];
  for (const c of r.comments) if (!known.has(c.id)) comments.push(c);
  if (comments.length > card.comments.length) {
    comments.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
    next.comments = comments;
    changed = true;
  }
  if (changed) next.updatedAt = r.updatedAt;
  return next;
}
