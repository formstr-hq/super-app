/**
 * What a scheduled task's agent may do without asking, chosen per task by the
 * person. It's applied to the agent's permission questions, only while the run
 * works, so it's the same for every agent and never carries over to anything else.
 */
import { lstatSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

/** Unset: it asks about everything it normally asks about. */
export const MAY = ["edit", "anything"] as const;
export type May = (typeof MAY)[number];

/** What a permission question is about. */
export interface AskedCall {
  title?: string;
  kind?: string;
  rawInput?: Record<string, unknown>;
  locations?: Array<{ path?: unknown }> | null;
}

export function allowedUnasked(may: May, folder: string, call: AskedCall | undefined): boolean {
  if (may === "anything") return true;
  const paths = call?.locations?.map((l) => l.path) ?? [];
  return call?.kind === "edit" && paths.length > 0 && paths.every((p) => ordinary(folder, p));
}

/**
 * Really inside the folder, and not hidden: hidden files (`.git/hooks`,
 * `.bashrc`, `.ssh`, `.claude`) are where a changed file runs commands later.
 */
function ordinary(folder: string, path: unknown): boolean {
  if (typeof path !== "string" || !path) return false;
  try {
    const inside = relative(realpathSync(folder), real(resolve(folder, path)));
    return (
      !!inside && !isAbsolute(inside) && !inside.split(sep).some((part) => part.startsWith("."))
    );
  } catch {
    return false;
  }
}

/** Where a path leads, links followed, also for a file that isn't there yet. Throws on a dead link. */
function real(path: string): string {
  if (lstatSync(path, { throwIfNoEntry: false })) return realpathSync(path);
  const parent = dirname(path);
  return parent === path ? path : join(real(parent), basename(path));
}
