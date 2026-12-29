/**
 * The columns of a board. Four are always there, in this order, because the
 * work depends on them: an agent given a card moves it to Doing, it waits in
 * Review, and the person moves it to Done. They're known by id.
 *
 * People can put columns of their own anywhere between those. They have no
 * meaning of their own; only their place has: what's in Done, or in a column
 * after it ("Wontfix"), is finished.
 *
 * packages/app/src/karm/columns.ts reads them the same way.
 */
import { cleanName } from "./authors.js";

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

/** Besides the four. */
const MAX_OWN = 20;
const MAX_NAME = 40;
const ID = /^[a-z0-9][\w-]{0,63}$/i;

const fixed = (id: unknown) => COLUMNS.find((c) => c.id === id);

/** Columns someone sent, made usable: the four are always there, and in order. */
export function readColumns(raw: unknown): Column[] {
  const out = new Map<string, Column>();
  let own = 0;
  for (const c of Array.isArray(raw) ? (raw as Partial<Column>[]) : []) {
    const id = c?.id;
    if (typeof id !== "string" || !ID.test(id) || out.has(id)) continue;
    const name = fixed(id)?.name ?? cleanName(c.name)?.slice(0, MAX_NAME);
    if (name && (fixed(id) || own++ < MAX_OWN)) out.set(id, { id, name });
  }
  const all = [...out.values()];
  COLUMNS.forEach((c, i) => {
    if (out.has(c.id)) return;
    // Before the ones it comes before, so what's after Done stays there.
    const at = all.findIndex((x) => COLUMNS.slice(i + 1).some((later) => later.id === x.id));
    all.splice(at < 0 ? all.length : at, 0, c);
  });
  let next = 0;
  return all.map((c) => (fixed(c.id) ? { ...COLUMNS[next++] } : c));
}

/** Columns the person wants. Says what's wrong with them instead of leaving some out. */
export function checkColumns(raw: unknown): Column[] {
  if (!Array.isArray(raw)) throw new Error("Which columns?");
  for (const c of raw as Partial<Column>[]) {
    if (typeof c?.name !== "string" || !c.name.trim()) throw new Error("Give every column a name.");
    if (c.name.trim().length > MAX_NAME) throw new Error("That column name is too long.");
  }
  if (raw.filter((c) => !fixed(c.id)).length > MAX_OWN) throw new Error("That's too many columns.");
  const columns = readColumns(raw);
  if (columns.length < raw.length) throw new Error("Those columns don't look right.");
  // "todo" is "To do".
  const plain = (c: Column) => c.name.toLowerCase().replace(/\s/g, "");
  const twice = columns.find((c, i) => columns.findIndex((x) => plain(x) === plain(c)) !== i);
  if (twice) throw new Error(`There are two columns called ${twice.name}.`);
  return columns;
}

/** Nothing is left to do on cards here. */
export const isFinished = (columns: Column[], id: string): boolean =>
  columns.findIndex((c) => c.id === id) >= columns.findIndex((c) => c.id === "done");

/** What agents call a column. */
export const columnLabel = (columns: Column[], id: string): string =>
  fixed(id) ? id : (columns.find((c) => c.id === id)?.name ?? id);

/** The column an agent means, by id or by name. */
export function findColumn(columns: Column[], wanted: unknown): Column | undefined {
  const w = typeof wanted === "string" ? wanted.trim().toLowerCase() : "";
  return (
    columns.find((c) => c.id.toLowerCase() === w) ?? columns.find((c) => c.name.toLowerCase() === w)
  );
}
