/**
 * Ids of the messages agents have been given. A device that lost the
 * connection while sending doesn't know whether its message arrived, so it
 * sends it again with the same id, and here the second copy is recognised.
 *
 * Kept on disk because Karm restarting is one of the ways a connection is
 * lost. Only ids and times, never what was said.
 */
import { readFileSync, renameSync, writeFileSync } from "node:fs";

/** A device asks before sending anything older than minutes, so this is plenty. */
const KEEP = 2000;

export class AcceptedMessages {
  private readonly ids = new Map<string, number>();

  /** Without a file (tests), remembered until the process ends. */
  constructor(
    private readonly file?: string,
    private readonly log: (line: string) => void = () => {},
  ) {
    if (!file) return;
    try {
      const saved = JSON.parse(readFileSync(file, "utf8")) as { ids?: Array<[string, number]> };
      for (const [id, at] of saved.ids ?? []) this.ids.set(id, at);
    } catch {
      // The first run, or damaged: at worst one message could be repeated.
    }
  }

  has(id: string): boolean {
    return this.ids.has(id);
  }

  add(id: string): void {
    this.ids.set(id, Date.now());
    for (const old of this.ids.keys()) {
      if (this.ids.size <= KEEP) break;
      this.ids.delete(old);
    }
    if (!this.file) return;
    try {
      const next = `${this.file}.new`;
      writeFileSync(next, JSON.stringify({ ids: [...this.ids] }), { mode: 0o600 });
      renameSync(next, this.file);
    } catch (e) {
      this.log(`couldn't remember a message id: ${(e as Error).message}`);
    }
  }
}
