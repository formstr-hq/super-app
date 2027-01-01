/**
 * Notifications from agents on this computer to the person's devices.
 *
 * The hub sends each one to every connected device right away and keeps the
 * most recent ones here, so a device that was away (a phone in the background,
 * or Karm closed) can collect them when it reconnects. Kept in a file beside
 * the config: ids and text only, as plain as the conversation they came from.
 */
import { randomUUID } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";

export const MAX_NOTIFICATIONS = 50;
export const MAX_TITLE = 120;
export const MAX_BODY = 1000;

export interface Notification {
  id: string;
  title: string;
  body?: string;
  /** Milliseconds since the epoch, the computer's clock. */
  at: number;
  /** Where it came from: "agent", "turn_done", "permission", "question", "scheduled", … */
  kind?: string;
  sessionId?: string;
  projectId?: string;
  cardId?: string;
  agent?: string;
}

export interface NotificationInput {
  title: string;
  body?: string;
  kind?: string;
  sessionId?: string;
  projectId?: string;
  cardId?: string;
  agent?: string;
}

function clean(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  return text ? text.slice(0, max) : undefined;
}

function valid(n: unknown): n is Notification {
  if (!n || typeof n !== "object") return false;
  const x = n as Partial<Notification>;
  return (
    typeof x.id === "string" &&
    x.id.length > 0 &&
    typeof x.title === "string" &&
    x.title.length > 0 &&
    typeof x.at === "number" &&
    Number.isFinite(x.at)
  );
}

export class NotificationStore {
  private items: Notification[] = [];

  /** Without a file (tests), remembered until the process ends. */
  constructor(
    private readonly file?: string,
    private readonly now: () => number = () => Date.now(),
    private readonly log: (line: string) => void = () => {},
  ) {
    if (!file) return;
    try {
      const saved = JSON.parse(readFileSync(file, "utf8")) as { notifications?: unknown };
      if (Array.isArray(saved.notifications))
        this.items = saved.notifications.filter(valid).slice(-MAX_NOTIFICATIONS);
    } catch {
      // The first run, or a damaged file: start empty rather than not notify.
    }
  }

  /** Oldest first, so a device receiving missed ones can show them in order. */
  list(): Notification[] {
    return this.items.map((n) => ({ ...n }));
  }

  add(input: NotificationInput): Notification {
    const title = clean(input.title, MAX_TITLE);
    if (!title) throw new Error("A notification needs a title.");
    const body = clean(input.body, MAX_BODY);
    const kind = clean(input.kind, 32);
    const sessionId = clean(input.sessionId, 128);
    const projectId = clean(input.projectId, 128);
    const cardId = clean(input.cardId, 128);
    const agent = clean(input.agent, 128);
    const notification: Notification = {
      id: randomUUID(),
      title,
      at: this.now(),
      ...(body ? { body } : {}),
      ...(kind ? { kind } : {}),
      ...(sessionId ? { sessionId } : {}),
      ...(projectId ? { projectId } : {}),
      ...(cardId ? { cardId } : {}),
      ...(agent ? { agent } : {}),
    };
    this.items.push(notification);
    if (this.items.length > MAX_NOTIFICATIONS) this.items = this.items.slice(-MAX_NOTIFICATIONS);
    this.persist();
    return { ...notification };
  }

  /** One approval was answered, while its conversation may still wait on others. */
  remove(id: string): void {
    const next = this.items.filter((n) => n.id !== id);
    if (next.length === this.items.length) return;
    this.items = next;
    this.persist();
  }

  /** A permission or form question was answered or cancelled: don't show it as still waiting. */
  removePermissions(sessionId: string): void {
    const next = this.items.filter(
      (n) => !((n.kind === "permission" || n.kind === "question") && n.sessionId === sessionId),
    );
    if (next.length === this.items.length) return;
    this.items = next;
    this.persist();
  }

  private persist(): void {
    if (!this.file) return;
    try {
      const next = `${this.file}.tmp`;
      writeFileSync(next, JSON.stringify({ notifications: this.items }) + "\n", { mode: 0o600 });
      renameSync(next, this.file);
    } catch (e) {
      this.log(`couldn't save notifications: ${(e as Error).message}`);
    }
  }
}
