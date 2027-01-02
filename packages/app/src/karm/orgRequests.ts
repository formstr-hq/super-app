/**
 * What agents on the computer would like to change on an organization's project.
 *
 * The computer isn't in the organization. This app reads the board, hands over
 * the cards, and gets back changes. It asks the person about them and signs the
 * ones they allow, as them. Nothing else can be asked for this way: only cards
 * and comments of that one project, made from the fields checked below.
 *
 * What the person is shown is made from exactly what would be signed.
 */
import type { KanbanCard } from "@formstr/kanban-team";

import { cleanDriveRef } from "./boards";
import { MAX_AFTER } from "./epics";

export type RequestKind = "create" | "status" | "content" | "comment" | "delete";

/** A change as it would be signed: only what's known here, in known forms. */
export interface OrgRequest {
  id: string;
  cardId: string;
  kind: RequestKind;
  draft: {
    title?: string;
    description?: string;
    status?: string;
    rank?: number;
    assignees?: string[];
    extraTags: string[][];
  };
  comment?: { id: string; content: string };
}

const HEX = /^[0-9a-f]{64}$/;
const ID = /^[\w-]{1,100}$/;
const MAX = { title: 200, description: 20_000, comment: 8000, tags: 200, tag: 4000 };
/** Hides or reorders what it's next to, so the person would read something else. */
const HIDING = /[\u200e\u200f\u202a-\u202e\u2066-\u2069]/u;

const STATUS_TAGS = ["karm-agent", "karm-review"];
const PLACE_TAGS = ["karm-kind", "karm-parent", "karm-after"];
const CONTENT_TAGS = ["karm-title-by", "karm-text-by", "karm-link", "karm-media", ...PLACE_TAGS];
/** How long each can be, so nothing rides along that isn't shown. */
const LENGTH: Record<string, number> = {
  "karm-agent": 7,
  "karm-review": 4,
  "karm-title-by": 2,
  "karm-text-by": 2,
  "karm-link": 7,
  "karm-media": 8,
  "karm-created": 2,
  "karm-author": 2,
  "karm-name": 2,
  "karm-kind": 2,
  "karm-parent": 2,
  "karm-after": 1 + MAX_AFTER,
  "karm-by": 5,
};
/** One tag per link or recording. Of the others only the first would be shown. */
const LISTS = ["karm-link", "karm-media"];
const TAGS: Record<RequestKind, string[]> = {
  create: [...STATUS_TAGS, ...CONTENT_TAGS, "karm-created", "karm-author", "karm-name"],
  status: [...STATUS_TAGS, "karm-name"],
  content: [...CONTENT_TAGS, "karm-name"],
  comment: ["karm-by"],
  delete: [],
};
const FIELDS: Record<RequestKind, string[]> = {
  create: ["title", "description", "status", "rank", "assignees"],
  status: ["status", "rank", "assignees"],
  content: ["title", "description"],
  comment: [],
  delete: [],
};

const refuse = (): never => {
  throw new Error("The computer asked for something Karm doesn't sign for agents.");
};
const text = (value: unknown, max: number): string =>
  typeof value === "string" && value.length <= max && !HIDING.test(value) ? value : refuse();

function tags(value: unknown, kind: RequestKind): string[][] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX.tags) return refuse();
  const seen = new Set<string>();
  return value.map((tag: unknown) => {
    if (!Array.isArray(tag) || !tag.length) return refuse();
    const clean = tag.map((part) => text(part, MAX.tag));
    const [name] = clean;
    if (!TAGS[kind].includes(name) || clean.length > LENGTH[name]) return refuse();
    if (seen.has(name) && !LISTS.includes(name)) return refuse();
    seen.add(name);
    if (name === "karm-kind" && clean.length > 1 && clean[1] !== "epic") return refuse();
    if (
      (name === "karm-parent" || name === "karm-after") &&
      !clean.slice(1).every((id) => ID.test(id))
    )
      return refuse();
    return name === "karm-media" && clean.length > 1 ? recording(clean) : clean;
  });
}

/** A recording others can open, with nothing else in what says where it is. */
function recording(tag: string[]): string[] {
  const [name, commentId, kind, mime, called, path, size, drive] = tag;
  if (!called || !["video", "image", "audio"].includes(kind) || !/^\d{0,15}$/.test(size ?? ""))
    return refuse();
  let raw: unknown;
  try {
    raw = JSON.parse(drive ?? "");
  } catch {
    return refuse();
  }
  const ref = cleanDriveRef(raw) ?? refuse();
  return [name, commentId, kind, mime, called, path, size, JSON.stringify(ref)];
}

/** Read what the computer asks for. Throws at anything that isn't exactly a change to a card. */
export function readRequest(raw: unknown): OrgRequest {
  const r = (raw ?? {}) as Record<string, unknown>;
  const kind = r.kind as RequestKind;
  if (!Object.hasOwn(TAGS, String(r.kind))) return refuse();
  const [id, cardId] = [text(r.id, 100), text(r.cardId, 100)];
  if (!ID.test(id) || !ID.test(cardId)) return refuse();

  if (kind === "comment") {
    const c = (r.comment ?? {}) as Record<string, unknown>;
    const content = text(c.content, MAX.comment);
    const commentId = text(c.id, 100);
    const extraTags = tags(c.extraTags, kind);
    const by = extraTags[0]?.[1];
    if (!content.trim() || !ID.test(commentId) || !["agent", "karm", "person"].includes(by))
      return refuse();
    return { id, cardId, kind, draft: { extraTags }, comment: { id: commentId, content } };
  }

  const d = (r.draft ?? {}) as Record<string, unknown>;
  if (Object.keys(d).some((k) => k !== "extraTags" && !FIELDS[kind].includes(k))) return refuse();
  const draft: OrgRequest["draft"] = { extraTags: tags(d.extraTags, kind) };
  if (d.title !== undefined) draft.title = text(d.title, MAX.title);
  if (d.description !== undefined) draft.description = text(d.description, MAX.description);
  if (d.status !== undefined) draft.status = text(d.status, 100);
  if (d.rank !== undefined) {
    if (typeof d.rank !== "number" || !Number.isFinite(d.rank)) return refuse();
    draft.rank = d.rank;
  }
  if (d.assignees !== undefined) {
    const all = d.assignees;
    if (!Array.isArray(all) || all.length > 50 || !all.every((p) => HEX.test(String(p))))
      return refuse();
    draft.assignees = all.map(String);
  }
  if (kind === "create" && !draft.title?.trim()) return refuse();
  if (draft.title !== undefined && !draft.title.trim()) return refuse();
  return { id, cardId, kind, draft };
}

/**
 * It would read as the person's own words, not an agent's. Written on the
 * computer before the project was in the organization, say. Always asked about.
 */
export function asOwnWords({ kind, draft }: OrgRequest): boolean {
  const tag = (name: string) => draft.extraTags.find((t) => t[0] === name);
  if (kind === "comment") return tag("karm-by")?.[1] === "person";
  return (
    (draft.title !== undefined && !tag("karm-title-by")?.[1]) ||
    (!!draft.description && !tag("karm-text-by")?.[1])
  );
}

/** The person's name is what this app knows it as, whatever the computer calls them. */
export const withOwnName = (tags: string[][], name: string): string[][] =>
  tags.map((t) => {
    if (t[0] === "karm-name") return ["karm-name", name];
    if (t[0] !== "karm-by") return t;
    const [tag, by, agent, , ...rest] = t;
    return [tag, by, by === "person" ? name : by === "karm" ? "Karm" : agent, name, ...rest];
  });

const agentIn = (r: OrgRequest): string | undefined => {
  const tag = (name: string) => r.draft.extraTags.find((t) => t[0] === name);
  return (
    (r.kind === "comment"
      ? tag("karm-by")?.[1] === "karm"
        ? "Karm"
        : tag("karm-by")?.[2]
      : tag("karm-author")?.[1] || tag("karm-title-by")?.[1] || tag("karm-text-by")?.[1]) ||
    undefined
  );
};

const DAY_MS = 24 * 60 * 60_000;

export interface Shown {
  /** "Claude wants to comment on …" */
  says: string;
  /** Everything it would write, whole. */
  details: { label: string; text: string }[];
}

/** A request in plain words, with all of what would be signed. */
export function describeRequest(
  r: OrgRequest,
  {
    card,
    columnName,
    personName,
    titleOf,
    me,
  }: {
    card?: Pick<KanbanCard, "title" | "status" | "assignees">;
    columnName: (id: string) => string;
    personName: (pubkey: string) => string;
    /** What another card is called, if this app knows it. */
    titleOf?: (cardId: string) => string | undefined;
    /** Who signs. Anyone else it names is shown. */
    me: string;
  },
): Shown {
  const who = agentIn(r) ?? "An agent";
  const on = `“${card?.title || r.draft.title || "a card"}”`;
  const details: Shown["details"] = [];
  const add = (label: string, value: string) => details.push({ label, text: value });
  const { title, description, status, assignees, extraTags } = r.draft;
  const tag = (name: string) => extraTags.find((t) => t[0] === name);
  const someoneElse = (pubkey = "", name = "") => {
    if (!pubkey || pubkey === me) return "";
    const known = personName(pubkey);
    return name && name !== known ? `${known} (“${name}”)` : known;
  };
  /** Whose words others would take it for, if not the one who asks. */
  const written = (label: string, by: string | undefined) =>
    !by ? `${label}, as your own words` : by === who ? label : `${label}, by ${by}`;
  const ownComment = r.kind === "comment" && asOwnWords(r);
  if (r.comment) add("Comment", r.comment.content);
  const dated = Date.parse(tag(r.comment ? "karm-by" : "karm-created")?.[r.comment ? 4 : 1] ?? "");
  // Others see this date. A while ago is normal, as it waits to be allowed.
  if (Date.now() - dated > DAY_MS) add("Dated", new Date(dated).toLocaleString());
  if (title !== undefined) add(written("Title", tag("karm-title-by")?.[1]), title);
  if (description !== undefined && (description || r.kind !== "create"))
    add(
      description ? written("Description", tag("karm-text-by")?.[1]) : "Description",
      description || "(empty)",
    );
  if (status !== undefined && status !== card?.status) add("Column", columnName(status));
  if (assignees !== undefined && (assignees.length || r.kind !== "create"))
    add("Assigned to", assignees.map(personName).join(", ") || "Nobody");
  const called = (id: string) => {
    const known = titleOf?.(id);
    return known ? `“${known}”` : `A card that isn’t open here (${id})`;
  };
  const [kind, parent, after] = PLACE_TAGS.map(tag);
  if (kind) add("Kind", kind[1] ? "An epic, which holds other cards" : "An ordinary card");
  if (parent) add("Epic", parent[1] ? called(parent[1]) : "None");
  if (after) add("Waits for", after.slice(1).map(called).join("\n") || "Nothing");
  const links = extraTags.filter((t) => t[0] === "karm-link");
  const left = links
    .filter((t) => t.length > 1)
    .map(([, , , target, name, by, called]) => {
      const other = someoneElse(by, called);
      return `${name ? `${name}: ` : ""}${target}${other ? `, added by ${other}` : ""}`;
    });
  if (links.length) add("Links", left.join("\n") || "None");
  const media = extraTags.filter((t) => t[0] === "karm-media");
  if (media.length)
    add(
      "Recordings",
      media
        .filter((t) => t.length > 1)
        .map((t) => (t[5] && t[5] !== t[4] ? `${t[4]} (${t[5]})` : t[4]))
        .join("\n") || "None",
    );
  const agentFor = (name: string, whose: string) => (whose ? `${name}, for ${whose}` : name);
  const agent = tag("karm-agent");
  if (agent)
    add(
      "Agent",
      agent[1]
        ? agentFor(
            [agent[4] || agent[1], agent[5] && `(${agent[5]})`].filter(Boolean).join(" "),
            someoneElse(agent[2], agent[3]),
          )
        : "None",
    );
  const review = tag("karm-review");
  if (review)
    add("Reviewer", review[1] ? agentFor(review[1], someoneElse(review[2], review[3])) : "None");
  const says = {
    create: `${who} wants to add the card ${on}`,
    status: `${who} wants to change where ${on} stands`,
    content: `${who} wants to change ${on}`,
    comment: ownComment
      ? `Add this to ${on} as your own comment?`
      : `${who} wants to comment on ${on}`,
    delete: `${who} wants to delete ${on}`,
  }[r.kind];
  return { says, details };
}

// ── What you allowed ──

/**
 * "Allow for this card", by project and card. Only on this device, and not kept
 * when Karm restarts. Giving a card to an agent allows its status (whose it is,
 * that an agent is on it, where it stands), which is what giving it means.
 *
 * It ends with the agent's work on the card. An agent in an ordinary
 * conversation isn't "on" a card, so nobody says when it's done: that ends
 * after a while.
 */
export type Scope = "status" | "card";
interface Allowance {
  scope: Scope;
  /** An agent is being started on it, so it isn't working yet. */
  starting: boolean;
  until: number;
}
const ALLOWED_MS = 30 * 60_000;
const allowed = new Map<string, Allowance>();
const key = (projectId: string, cardId: string) => `${projectId} ${cardId}`;

export function allowCard(projectId: string, cardId: string, scope: Scope, starting = false): void {
  const at = key(projectId, cardId);
  const before = allowed.get(at);
  allowed.set(at, {
    scope: before?.scope === "card" ? "card" : scope,
    starting: starting || !!before?.starting,
    until: Date.now() + ALLOWED_MS,
  });
}
/** The agent is on the card now, and says itself when it's done. */
export function agentStarted(projectId: string, cardId: string): void {
  const it = allowed.get(key(projectId, cardId));
  if (it) it.starting = false;
}
export const endAllowance = (projectId: string, cardId: string): void =>
  void allowed.delete(key(projectId, cardId));
/** Another account, or signed out. */
export const forgetAllowances = (): void => allowed.clear();

/** After everything allowed was sent: what was allowed for work that's over ends. */
export function endFinished(
  projectId: string,
  /** Is an agent working on it, was one given it, or neither? */
  work: (cardId: string) => "working" | "over" | "none",
): void {
  for (const [at, it] of [...allowed]) {
    const [project, cardId] = at.split(" ");
    if (project !== projectId || it.starting) continue;
    const now = work(cardId);
    if (now === "working") it.until = Date.now() + ALLOWED_MS;
    else if (now === "over" || it.scope === "status") allowed.delete(at);
  }
}

export function isAllowed(projectId: string, r: OrgRequest): boolean {
  const it = allowed.get(key(projectId, r.cardId));
  // A new card, losing one, or speaking as the person is always asked about.
  if (!it || r.kind === "create" || r.kind === "delete" || asOwnWords(r)) return false;
  if (!it.starting && it.until < Date.now()) return false;
  return it.scope === "card" || r.kind === "status";
}
