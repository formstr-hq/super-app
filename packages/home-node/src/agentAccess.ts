/**
 * Which projects agents can use from conversations that aren't about them.
 *
 * The person chooses how: every project is open except the ones they hide, or
 * hidden except the ones they open. Both lists are kept, so trying the other
 * way loses nothing. A conversation always has its own project.
 *
 * Writing to another project that other people see is asked about first
 * (hub.ts). `always` holds the answers that go beyond one conversation.
 *
 * If the file can't be read, no other project is open: one that was hidden
 * mustn't turn up because of a damaged file.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export interface Always {
  from: string;
  to: string;
}
export interface AccessSettings {
  mode: "open" | "hidden";
  /** Hidden while the rest is open. */
  hidden: string[];
  /** Open while the rest is hidden. */
  opened: string[];
  always: Always[];
}

const ids = (value: unknown): string[] =>
  Array.isArray(value)
    ? [
        ...new Set(
          value.filter((v): v is string => typeof v === "string" && /^[\w-]{1,100}$/.test(v)),
        ),
      ]
    : [];
const same = (a: Always, b: Always) => a.from === b.from && a.to === b.to;

export class AgentAccess {
  private now: AccessSettings = { mode: "open", hidden: [], opened: [], always: [] };
  private readable = true;

  constructor(
    private readonly file?: string,
    log?: (line: string) => void,
  ) {
    if (!file || !existsSync(file)) return;
    try {
      const raw = JSON.parse(readFileSync(file, "utf8")) as Partial<AccessSettings> | null;
      if (raw?.mode !== "open" && raw?.mode !== "hidden")
        throw new Error("it isn't what Karm wrote");
      const always = (Array.isArray(raw.always) ? raw.always : []).filter(
        (a) => typeof a?.from === "string" && typeof a?.to === "string",
      );
      this.now = { mode: raw.mode, hidden: ids(raw.hidden), opened: ids(raw.opened), always };
    } catch (e) {
      this.readable = false;
      log?.(
        `Which projects agents may use can't be read (${file}), so they only get their own: ` +
          (e as Error).message,
      );
    }
  }

  settings(): AccessSettings {
    this.check();
    return structuredClone(this.now);
  }

  /** Change how it works, or one project. `always` can only be taken back here. */
  change(input: Record<string, unknown>): AccessSettings {
    this.check();
    const next = structuredClone(this.now);
    if (input.mode !== undefined) {
      if (input.mode !== "open" && input.mode !== "hidden")
        throw new Error("Projects can be open or hidden.");
      next.mode = input.mode;
    }
    const [id] = ids([input.projectId]);
    if (id && typeof input.open === "boolean") {
      const list = next.mode === "open" ? "hidden" : "opened";
      const listed = next.mode === "open" ? !input.open : input.open;
      next[list] = next[list].filter((x) => x !== id).concat(listed ? [id] : []);
    }
    if (input.forget) next.always = next.always.filter((a) => !same(a, input.forget as Always));
    return this.save(next);
  }

  open(projectId: string): boolean {
    if (!this.readable) return false;
    return this.now.mode === "open"
      ? !this.now.hidden.includes(projectId)
      : this.now.opened.includes(projectId);
  }

  allowed = (from: string, to: string): boolean =>
    this.readable && this.now.always.some((a) => same(a, { from, to }));

  allow(from: string, to: string): void {
    this.check();
    if (!this.allowed(from, to))
      this.save({ ...this.now, always: [...this.now.always, { from, to }] });
  }

  /** The project was deleted. */
  forget(projectId: string): void {
    if (!this.readable) return;
    const { hidden, opened, always } = this.now;
    const other = (id: string) => id !== projectId;
    if (![...hidden, ...opened, ...always.flatMap((a) => [a.from, a.to])].includes(projectId))
      return;
    this.save({
      ...this.now,
      hidden: hidden.filter(other),
      opened: opened.filter(other),
      always: always.filter((a) => other(a.from) && other(a.to)),
    });
  }

  private check(): void {
    if (!this.readable)
      throw new Error("Which projects agents may use can't be read on this computer.");
  }

  private save(next: AccessSettings): AccessSettings {
    if (this.file) {
      mkdirSync(dirname(this.file), { recursive: true });
      writeFileSync(`${this.file}.tmp`, JSON.stringify(next, null, 2) + "\n", { mode: 0o600 });
      renameSync(`${this.file}.tmp`, this.file);
    }
    this.now = next;
    return structuredClone(next);
  }
}
