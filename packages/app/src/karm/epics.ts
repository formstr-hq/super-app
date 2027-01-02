/**
 * How cards belong together: a card can be part of an epic, and wait for other
 * cards, on any board. Both are kept on the card itself, by id alone, so what's
 * in an epic is found by looking through the boards this person has.
 *
 * home-node/src/epics.ts reads them the same way, and says more about why.
 */
import { createContext } from "react";

import type { ProjectCard } from "./boards";
import { isFinished, type Column } from "./columns";

export const MAX_AFTER = 20;
const ID = /^[\w-]{1,100}$/;
export const cleanParent = (id: unknown): string | undefined =>
  typeof id === "string" && ID.test(id) ? id : undefined;
export const cleanAfter = (ids: string[] = []): string[] =>
  [...new Set(ids.filter((id) => ID.test(id)))].sort().slice(0, MAX_AFTER);

export interface GroupBoard {
  projectId: string;
  /** The project's name. */
  name: string;
  cards: ProjectCard[];
  columns: Column[];
}
export interface Found {
  projectId: string;
  project: string;
  card: ProjectCard;
  finished: boolean;
}

export class Groups {
  private readonly byId = new Map<string, Found[]>();
  private readonly inside = new Map<string, Found[]>();

  constructor(boards: GroupBoard[] = []) {
    for (const { projectId, name, cards, columns } of boards)
      for (const card of cards) {
        const finished = isFinished(columns, card.column);
        const found = { projectId, project: name, card, finished };
        push(this.byId, card.id, found);
        if (card.parent && card.parent !== card.id) push(this.inside, card.parent, found);
      }
  }

  /** Undefined too if two boards have one with this id: it can't be trusted. */
  find(id: string | undefined): Found | undefined {
    const all = id ? this.byId.get(id) : undefined;
    return all?.length === 1 ? all[0] : undefined;
  }
  all = (): Found[] => [...this.byId.values()].flat();
  epics = (): Found[] => this.all().filter((f) => f.card.kind === "epic");
  children = (id: string): Found[] => this.inside.get(id) ?? [];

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

  /** What isn't finished yet, or can't be seen from here. */
  waits = (card: ProjectCard): { id: string; found?: Found }[] =>
    (card.after ?? [])
      .map((id) => ({ id, found: this.find(id) }))
      .filter(({ found }) => !found?.finished);

  /** Does `from` wait for `to`, also by way of others? */
  reaches(from: string, to: string, seen = new Set<string>()): boolean {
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

/** For the board being shown. */
export interface Grouping {
  groups: Groups;
  /** False if the computer's Karm is too old to keep epics. */
  can: boolean;
  /** Boards of other projects that couldn't be read or are still coming. */
  partly: boolean;
  open(found: Found): void;
}
export const GroupingContext = createContext<Grouping>({
  groups: new Groups(),
  can: false,
  partly: false,
  open: () => {},
});
