/**
 * How cards belong together: a card can be part of an epic, and wait for other
 * cards. Both may be on other projects' boards.
 *
 * It's kept on the card itself (`parent`, `after`), by id alone: nothing on a
 * board says anything about another project. What an epic holds is found by
 * looking through the boards someone may see, so two people who see different
 * projects see different parts of it.
 *
 * Two levels for now, as MAX_LEVELS: only saving looks at it. Everything that
 * reads follows parents to any depth, and survives loops made by two people at once.
 *
 * packages/app/src/karm/epics.ts reads them the same way.
 */
import type { Card } from "./boards.js";
import { isFinished, type Column } from "./columns.js";

/** An epic and its cards. */
export const MAX_LEVELS = 2;
export const MAX_AFTER = 20;

const ID = /^[\w-]{1,100}$/;

/** A card's id someone sent; undefined for none. */
export const cleanParent = (id: unknown): string | undefined =>
  typeof id === "string" && ID.test(id) ? id : undefined;

/** Ids of cards to wait for, always in the same order, so two copies can be compared. */
export const cleanAfter = (ids: unknown): string[] =>
  Array.isArray(ids)
    ? [...new Set(ids.filter((id): id is string => cleanParent(id) === id))]
        .sort()
        .slice(0, MAX_AFTER)
    : [];

export interface GroupBoard {
  projectId: string;
  cards: Card[];
  columns: Column[];
}
export interface Found {
  projectId: string;
  card: Card;
  finished: boolean;
}
/** A card it waits for; without `found`, nobody here can tell whether it's finished. */
export interface Wait {
  id: string;
  found?: Found;
}
/** How a card would be placed. */
export interface Place {
  kind?: "epic";
  parent?: string;
  after?: string[];
}

/** The cards of some boards, by how they belong together. */
export class Groups {
  private readonly byId = new Map<string, Found[]>();
  private readonly inside = new Map<string, Found[]>();

  constructor(boards: GroupBoard[]) {
    for (const { projectId, cards, columns } of boards)
      for (const card of cards) {
        const found = { projectId, card, finished: isFinished(columns, card.column) };
        push(this.byId, card.id, found);
        if (card.parent && card.parent !== card.id) push(this.inside, card.parent, found);
      }
  }

  /** Undefined too if two boards have one with this id: someone copied it, so it can't be trusted. */
  find(id: string | undefined): Found | undefined {
    const all = id ? this.byId.get(id) : undefined;
    return all?.length === 1 ? all[0] : undefined;
  }

  /** In the order they can be done. */
  children(id: string): Found[] {
    return this.inOrder(this.inside.get(id) ?? []);
  }

  /** What a card waits for comes before it; otherwise they stay as they are. */
  inOrder(list: Found[]): Found[] {
    const left = new Set(list);
    const out: Found[] = [];
    const seen = new Set<Found>();
    const put = (f: Found) => {
      if (seen.has(f)) return;
      seen.add(f);
      for (const id of f.card.after ?? []) {
        const first = this.find(id);
        if (first) put(first);
      }
      if (left.has(f)) out.push(f);
    };
    list.forEach(put);
    return out;
  }

  epics(): Found[] {
    return [...this.byId.values()].flat().filter((f) => f.card.kind === "epic");
  }

  /** The cards with the work in them, however deep. */
  work(id: string, seen = new Set([id])): Found[] {
    return this.children(id).flatMap((f) => {
      if (seen.has(f.card.id)) return [];
      seen.add(f.card.id);
      return f.card.kind === "epic" ? this.work(f.card.id, seen) : [f];
    });
  }

  progress(id: string): { done: number; total: number } {
    const all = this.work(id);
    return { done: all.filter((f) => f.finished).length, total: all.length };
  }

  /** What has to be finished before this card. */
  waits(card: Card): Wait[] {
    return (card.after ?? [])
      .map((id) => ({ id, found: this.find(id) }))
      .filter(({ found }) => !found?.finished);
  }

  /** Throws, in plain words, if a card can't be placed like this. Only looks at what changes. */
  check(id: string, place: Place, before: Place = {}): void {
    const { kind, parent, after = [] } = place;
    if (before.kind === "epic" && !kind && this.children(id).length)
      throw new Error("There are cards in this epic. Take them out first.");
    if (parent && (parent !== before.parent || kind !== before.kind)) {
      const into = this.find(parent)?.card;
      if (parent === id) throw new Error("A card can't be in itself.");
      if (!into) throw new Error("There's no such epic on the boards that can be used here.");
      if (into.kind !== "epic") throw new Error(`"${into.title}" isn't an epic.`);
      if (this.above(parent).includes(id)) throw new Error("That epic is inside this one.");
      if (this.above(parent).length + 1 + this.height(id, kind) > MAX_LEVELS - 1)
        throw new Error("An epic can't be in another epic.");
    }
    for (const first of after) {
      if (before.after?.includes(first)) continue;
      if (first === id) throw new Error("A card can't wait for itself.");
      const found = this.find(first);
      if (!found)
        throw new Error("There's no such card to wait for on the boards that can be used here.");
      if (this.reaches(first, id))
        throw new Error(`"${found.card.title}" is already waiting for this card.`);
    }
  }

  /** The epics an epic is in, nearest first. */
  private above(id: string): string[] {
    const out: string[] = [];
    for (let at = this.find(id)?.card.parent; at && at !== id && !out.includes(at); ) {
      out.push(at);
      at = this.find(at)?.card.parent;
    }
    return out;
  }

  /** How many levels have to fit under it. An epic needs one, also while it's empty. */
  private height(id: string, kind: Place["kind"], seen = new Set([id])): number {
    if (kind !== "epic") return 0;
    const below = this.children(id)
      .filter((f) => !seen.has(f.card.id) && seen.add(f.card.id))
      .map((f) => this.height(f.card.id, f.card.kind, seen));
    return 1 + Math.max(0, ...below);
  }

  /** Does `from` wait for `to`, also by way of others? */
  private reaches(from: string, to: string, seen = new Set<string>()): boolean {
    if (from === to) return true;
    if (seen.has(from)) return false;
    seen.add(from);
    return (this.find(from)?.card.after ?? []).some((next) => this.reaches(next, to, seen));
  }
}

function push(map: Map<string, Found[]>, key: string, found: Found): void {
  const all = map.get(key);
  if (all) all.push(found);
  else map.set(key, [found]);
}
