/**
 * Conversations that were started for somebody else. They never get the
 * person's connections or Drive, and the person's own work never goes on in one.
 *
 * Kept apart from the connections, so it holds without them. If it can't be
 * known, every conversation from before counts as somebody else's, and a file
 * that can't be read isn't written over.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export class ForOthers {
  private readonly theirs = new Set<string>();
  /** Started for the person since Karm started. */
  private readonly own = new Set<string>();
  /** Everything from before is in `theirs`. */
  private complete = true;
  private readable = true;

  constructor(
    private readonly file: string | undefined,
    /** Those the connections remember, from versions that kept them only there. Undefined: can't be read. */
    earlier: readonly string[] | undefined,
    log?: (line: string) => void,
  ) {
    if (!file) {
      for (const id of earlier ?? []) this.theirs.add(id);
      return;
    }
    this.complete = !!earlier;
    try {
      if (existsSync(file)) {
        const raw = JSON.parse(readFileSync(file, "utf8")) as {
          sessions?: unknown;
          complete?: unknown;
        } | null;
        if (!Array.isArray(raw?.sessions) || !raw.sessions.every((s) => typeof s === "string"))
          throw new Error("it isn't what Karm wrote");
        for (const id of raw.sessions as string[]) this.theirs.add(id);
        this.complete ||= raw.complete === true;
      }
    } catch (e) {
      this.complete = this.readable = false;
      log?.(
        `Which conversations were for somebody else can't be read (${file}), so none from before ` +
          `gets your Drive: ${(e as Error).message}`,
      );
    }
    for (const id of earlier ?? []) this.theirs.add(id);
    try {
      this.save();
    } catch (e) {
      log?.(`${file} can't be written: ${(e as Error).message}`);
    }
  }

  /** Throws if that can't be kept: then it mustn't start. */
  add(sessionId: string): void {
    this.theirs.add(sessionId);
    this.save();
  }
  /** Just started, for the person here. */
  mine(sessionId: string): void {
    this.own.add(sessionId);
  }
  has = (sessionId: string): boolean =>
    this.theirs.has(sessionId) || (!this.complete && !this.own.has(sessionId));

  private save(): void {
    if (!this.file || !this.readable) return;
    mkdirSync(dirname(this.file), { recursive: true });
    const { complete } = this;
    const text = JSON.stringify({ complete, sessions: [...this.theirs] });
    writeFileSync(`${this.file}.tmp`, `${text}\n`, { mode: 0o600 });
    renameSync(`${this.file}.tmp`, this.file);
  }
}
