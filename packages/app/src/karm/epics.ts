/**
 * How cards belong together: a card can be part of an epic, and wait for other
 * cards, on any board. Both are kept on the card itself, by id alone, so what's
 * in an epic is found by looking through the boards this person has.
 *
 * home-node/src/epics.ts reads them the same way, and says more about why.
 */
import { createContext } from "react";

import type { CardWrites, ProjectCard } from "./boards";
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
  /** In the order they can be done. */
  children = (id: string): Found[] => this.inOrder(this.inside.get(id) ?? []);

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
  /** Only this one board can be read here, so nobody can tell what's on others. */
  alone?: boolean;
  open(found: Found): void;
  /** Read the other projects' boards, if that hasn't been done yet. */
  look?(): void;
  /** Where cards can be added and changed from here. Only the board itself if it's missing. */
  places?: Place[];
}
/** A project, and how its cards are changed. */
export interface Place {
  projectId: string;
  name: string;
  writes: Pick<CardWrites, "addCard" | "updateCard">;
}

/** Said where there may be cards this device can't see. */
export const missing = ({ partly, alone }: Pick<Grouping, "partly" | "alone">): string | false =>
  alone
    ? "Only this project’s cards can be seen here. There may be more in others."
    : partly && "Some projects couldn’t be read, so there may be more.";

/**
 * Before a card is deleted: take the cards out that were in it, and let the ones
 * that wait for it go on. Those on boards that can't be seen from here keep the
 * link, and say that the card isn't there.
 */
export async function letGo({ groups, places = [] }: Grouping, id: string): Promise<void> {
  for (const { projectId, card } of groups.all()) {
    const inIt = card.parent === id;
    const waits = !!card.after?.includes(id);
    const writes = places.find((p) => p.projectId === projectId)?.writes;
    if (!writes || card.id === id || (!inIt && !waits)) continue;
    await writes.updateCard(projectId, card.id, {
      ...(inIt ? { parent: null } : {}),
      ...(waits ? { after: card.after!.filter((x) => x !== id) } : {}),
    });
  }
}
export const GroupingContext = createContext<Grouping>({
  groups: new Groups(),
  can: false,
  partly: false,
  open: () => {},
});
