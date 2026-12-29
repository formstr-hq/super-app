/**
 * The columns of a project's board. Four are always there, in this order,
 * because the work depends on them (giving a card to an agent, reviewing and
 * accepting it); they're known by id. People put their own anywhere between.
 * Only their place means something: what's in Done, or in a column after it
 * ("Wontfix"), is finished.
 *
 * home-node/src/columns.ts reads them the same way.
 */
import { createContext } from "react";

export interface Column {
  id: string;
  name: string;
}

export const COLUMNS = [
  { id: "todo", name: "To do" },
  { id: "doing", name: "Doing" },
  { id: "review", name: "Review" },
  { id: "done", name: "Done" },
] as const satisfies Column[];
export type FixedColumn = (typeof COLUMNS)[number]["id"];

export const MAX_COLUMNS = 24;
export const MAX_COLUMN_NAME = 40;
const ID = /^[a-z0-9][\w-]{0,63}$/i;

/** The columns of the board being shown. */
export const ColumnsContext = createContext<Column[]>([...COLUMNS]);

export const isFixed = (id: string) => COLUMNS.some((c) => c.id === id);

/** Columns as they were kept or shared, made usable: the four are always there, and in order. */
export function readColumns(raw: Column[] | undefined): Column[] {
  const out = new Map<string, Column>();
  for (const { id, name } of raw ?? []) {
    if (!ID.test(id) || out.has(id)) continue;
    const called = name
      .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}<>]/gu, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, MAX_COLUMN_NAME);
    if (isFixed(id) || (called && out.size < MAX_COLUMNS)) out.set(id, { id, name: called });
  }
  const all = [...out.values()];
  COLUMNS.forEach((c, i) => {
    if (out.has(c.id)) return;
    // Before the ones it comes before, so what's after Done stays there.
    const at = all.findIndex((x) => COLUMNS.slice(i + 1).some((later) => later.id === x.id));
    all.splice(at < 0 ? all.length : at, 0, c);
  });
  let next = 0;
  return all.map((c) => (isFixed(c.id) ? { ...COLUMNS[next++] } : c));
}

/** The columns of a shared board. */
export const columnsOn = (board: { columns: (Column & { order: number })[] }): Column[] =>
  readColumns([...board.columns].sort((a, b) => a.order - b.order));

export const inOrder = (columns: Column[]) => columns.map((c, order) => ({ ...c, order }));

/** Nothing is left to do on cards here. */
export const isFinished = (columns: Column[], id: string): boolean =>
  columns.findIndex((c) => c.id === id) >= columns.findIndex((c) => c.id === "done");

export const columnName = (columns: Column[], id: string): string | undefined =>
  columns.find((c) => c.id === id)?.name;

/** "todo" is "To do". */
const plain = (name: string) => name.toLowerCase().replace(/\s/g, "");

/** What's wrong with these columns, if anything. */
export function columnsProblem(columns: Column[]): string | null {
  if (columns.some((c) => !c.name.trim())) return "Give every column a name.";
  const twice = columns.find(
    (c, i) => columns.findIndex((x) => plain(x.name) === plain(c.name)) !== i,
  );
  return twice ? `There are two columns called ${twice.name.trim()}.` : null;
}

/**
 * The person's changes to columns, put on a board that may have changed since
 * they opened it: a column someone else added meanwhile stays.
 */
export function withColumnChanges(now: Column[], before: Column[], wanted: Column[]): Column[] {
  const has = (list: Column[], id: string) => list.some((c) => c.id === id);
  const added = now.filter((c) => !has(before, c.id) && !has(wanted, c.id));
  const next = wanted.filter((c) => has(now, c.id) || !has(before, c.id));
  const done = next.findIndex((c) => c.id === "done");
  return [...next.slice(0, done), ...added, ...next.slice(done)];
}
