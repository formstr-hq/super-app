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
const CONTENT_TAGS = ["karm-title-by", "karm-text-by", "karm-link", "karm-media"];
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
  return value.map((tag: unknown) => {
    if (!Array.isArray(tag) || !tag.length || tag.length > 12) return refuse();
    const clean = tag.map((part) => text(part, MAX.tag));
    return TAGS[kind].includes(clean[0]) ? clean : refuse();
  });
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
    // It may not pass for the person's own words.
    if (!content.trim() || !ID.test(commentId) || !["agent", "karm"].includes(extraTags[0]?.[1]))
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

const agentIn = (r: OrgRequest): string | undefined => {
  const tag = (name: string) => r.draft.extraTags.find((t) => t[0] === name);
  return (
    (r.kind === "comment"
      ? tag("karm-by")?.[2]
      : tag("karm-author")?.[1] || tag("karm-title-by")?.[1] || tag("karm-text-by")?.[1]) ||
    undefined
  );
};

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
  }: {
    card?: Pick<KanbanCard, "title" | "status" | "assignees">;
    columnName: (id: string) => string;
    personName: (pubkey: string) => string;
  },
): Shown {
  const who = agentIn(r) ?? "An agent";
  const on = `“${card?.title || r.draft.title || "a card"}”`;
  const details: Shown["details"] = [];
  const add = (label: string, value: string) => details.push({ label, text: value });
  const { title, description, status, assignees, extraTags } = r.draft;
  if (r.comment) add("Comment", r.comment.content);
  if (title !== undefined) add("Title", title);
  if (description !== undefined && (description || r.kind !== "create"))
    add("Description", description || "(empty)");
  if (status !== undefined && status !== card?.status) add("Column", columnName(status));
  if (assignees !== undefined && (assignees.length || r.kind !== "create"))
    add("Assigned to", assignees.map(personName).join(", ") || "Nobody");
  const links = extraTags.filter((t) => t[0] === "karm-link");
  const left = links.filter((t) => t.length > 1).map((t) => (t[4] ? `${t[4]}: ${t[3]}` : t[3]));
  if (links.length) add("Links", left.join("\n") || "None");
  const media = extraTags.filter((t) => t[0] === "karm-media");
  if (media.length)
    add(
      "Recordings",
      media
        .filter((t) => t.length > 1)
        .map((t) => t[4])
        .join("\n") || "None",
    );
  const agent = extraTags.find((t) => t[0] === "karm-agent");
  if (agent) add("Agent", agent[1] ? agent[4] || agent[1] : "None");
  const review = extraTags.find((t) => t[0] === "karm-review");
  if (review) add("Reviewer", review[1] || "None");
  const says = {
    create: `${who} wants to add the card ${on}`,
    status: `${who} wants to change where ${on} stands`,
    content: `${who} wants to change ${on}`,
    comment: `${who} wants to comment on ${on}`,
    delete: `${who} wants to delete ${on}`,
  }[r.kind];
  return { says, details };
}

/** Recordings have to be ones others can open. */
export const mediaIsSound = (r: OrgRequest): boolean =>
  r.draft.extraTags
    .filter((t) => t[0] === "karm-media" && t.length > 1)
    .every((t) => {
      try {
        return !!cleanDriveRef(JSON.parse(t[7] ?? ""));
      } catch {
        return false;
      }
    });

// ── What you allowed ──

/**
 * "Allow for this card", by project and card. Only on this device, and not kept
 * when Karm restarts. Giving a card to an agent allows its status (whose it is,
 * that an agent is on it, where it stands), which is what giving it means.
 */
export type Scope = "status" | "card";
const allowed = new Map<string, Scope>();
const key = (projectId: string, cardId: string) => `${projectId} ${cardId}`;

export function allowCard(projectId: string, cardId: string, scope: Scope): void {
  const at = key(projectId, cardId);
  if (allowed.get(at) !== "card") allowed.set(at, scope);
}
export const endAllowance = (projectId: string, cardId: string): void =>
  void allowed.delete(key(projectId, cardId));
/** Another account, or signed out. */
export const forgetAllowances = (): void => allowed.clear();

export function isAllowed(projectId: string, r: OrgRequest): boolean {
  const scope = allowed.get(key(projectId, r.cardId));
  // A new card, or losing one, is always asked about.
  if (r.kind === "create" || r.kind === "delete") return false;
  return scope === "card" || (scope === "status" && r.kind === "status");
}
