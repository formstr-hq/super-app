/**
 * Finding words in the boards and conversations on this computer, for the
 * search in the app (`_karm/search`). The answer is only where they are and the
 * words around them, so a phone doesn't have to fetch everything to look.
 */
import type { Dirent } from "node:fs";
import { open, readdir, stat } from "node:fs/promises";
import { basename, join } from "node:path";

import type { BoardStore, Card } from "./boards.js";
import type { Project } from "./projects.js";
import { claudeProjectsDir, SESSION_ID } from "./transcripts.js";

const MAX_HITS = 20;
const MAX_QUERY = 200;
const AROUND = 60;

export interface CardHit {
  projectId: string;
  cardId: string;
  title: string;
  /** Where it was found, if not in the title. */
  text?: string;
}

export interface MessageHit {
  sessionId: string;
  cwd?: string;
  text: string;
}

/** What was typed as words, all of which have to be found. None if it's too short to look for. */
export function wordsOf(query: unknown): string[] {
  const text = typeof query === "string" ? query.slice(0, MAX_QUERY).trim().toLowerCase() : "";
  return text.length < 2 ? [] : text.split(/\s+/);
}

const has = (text: string, words: string[]) => {
  const lower = text.toLowerCase();
  return words.every((w) => lower.includes(w));
};

/** The text around the first word, on one line. */
export function around(text: string, words: string[]): string {
  const at = Math.max(0, text.toLowerCase().indexOf(words[0]));
  const from = Math.max(0, at - AROUND);
  const to = at + words[0].length + AROUND * 2;
  const part = text.slice(from, to).replace(/\s+/g, " ").trim();
  return `${from > 0 ? "…" : ""}${part}${to < text.length ? "…" : ""}`;
}

/** Cards with all the words in their title, description, links or comments. Titles first, then the latest. */
export function searchCards(projects: Project[], boards: BoardStore, words: string[]): CardHit[] {
  if (!words.length) return [];
  const found: Array<{ hit: CardHit; card: Card }> = [];
  for (const { id: projectId } of projects) {
    let cards: Card[] = [];
    try {
      cards = boards.get(projectId).cards;
    } catch {
      /* a damaged board says so when it's opened */
    }
    for (const card of cards) {
      const hit = { projectId, cardId: card.id, title: card.title };
      if (has(card.title, words)) {
        found.push({ hit, card });
        continue;
      }
      const texts = [
        card.description,
        ...card.links.map((l) => `${l.title ?? ""} ${l.target}`),
        ...card.comments.map((c) => c.text).reverse(),
      ];
      // In one of them, or spread over the card.
      const text = texts.find((t) => has(t, words));
      if (text !== undefined) found.push({ hit: { ...hit, text: around(text, words) }, card });
      else if (has([card.title, ...texts].join("\n"), words)) found.push({ hit, card });
    }
  }
  return found
    .sort(
      (a, b) =>
        Number(!!a.hit.text) - Number(!!b.hit.text) ||
        b.card.updatedAt.localeCompare(a.card.updatedAt),
    )
    .slice(0, MAX_HITS)
    .map(({ hit }) => hit);
}

interface Transcript {
  /** How much of the file has been read, up to the end of a line. */
  read: number;
  changedAt: number;
  cwd?: string;
  messages: string[];
}

/** Things Karm and Claude Code add to what you say. */
const ADDED = /<(karm-[\w-]+|system-reminder|command-[\w-]+|local-command-[\w-]+)>[\s\S]*?<\/\1>/g;
const NEWLINE = 10;
const CHUNK = 4 * 1024 * 1024;

/** What was said in one line of a transcript: not tool steps, thinking or its own bookkeeping. */
function saidIn(line: Buffer): { text: string; cwd?: string } | null {
  // Most of a transcript is what tools answered; don't parse that.
  if (!line.includes('"type":"user"') && !line.includes('"type":"assistant"')) return null;
  if (line.includes('"type":"tool_result"')) return null;
  try {
    const { type, isMeta, isSidechain, isCompactSummary, cwd, message } = JSON.parse(
      line.toString("utf8"),
    );
    if ((type !== "user" && type !== "assistant") || isMeta || isSidechain || isCompactSummary)
      return null;
    const parts: unknown = message?.content;
    const text = (
      typeof parts === "string"
        ? parts
        : Array.isArray(parts)
          ? parts.map((p) => (p?.type === "text" ? String(p.text) : "")).join("\n")
          : ""
    )
      .replace(ADDED, " ")
      .trim();
    return text ? { text, ...(typeof cwd === "string" ? { cwd } : {}) } : null;
  } catch {
    return null;
  }
}

/**
 * What you and Claude Code said, from its transcripts. Kept in memory once
 * read; after that only what was added to a file is read.
 */
export class ClaudeMessages {
  private known = new Map<string, Transcript>();
  private reading: Promise<void> | null = null;

  constructor(private readonly dir = claudeProjectsDir()) {}

  /** The latest message with all the words, of each conversation; the latest conversation first. */
  async search(words: string[]): Promise<MessageHit[]> {
    if (!words.length) return [];
    this.reading ??= this.refresh().finally(() => (this.reading = null));
    await this.reading;
    const hits: MessageHit[] = [];
    for (const [file, t] of [...this.known].sort(([, a], [, b]) => b.changedAt - a.changedAt)) {
      const text = [...t.messages].reverse().find((m) => has(m, words));
      if (text === undefined) continue;
      hits.push({
        sessionId: basename(file, ".jsonl"),
        ...(t.cwd ? { cwd: t.cwd } : {}),
        text: around(text, words),
      });
      if (hits.length === MAX_HITS) break;
    }
    return hits;
  }

  private async refresh(): Promise<void> {
    const list = (dir: string): Promise<Dirent[]> =>
      readdir(dir, { withFileTypes: true }).catch(() => []);
    const now = new Map<string, Transcript>();
    for (const folder of await list(this.dir)) {
      if (!folder.isDirectory()) continue;
      for (const entry of await list(join(this.dir, folder.name))) {
        if (!entry.isFile() || !entry.name.endsWith(".jsonl")) continue;
        if (!SESSION_ID.test(basename(entry.name, ".jsonl"))) continue;
        const file = join(this.dir, folder.name, entry.name);
        const t = await this.readNew(file).catch(() => null);
        if (t) now.set(file, t);
      }
    }
    this.known = now;
  }

  private async readNew(file: string): Promise<Transcript> {
    const { size, mtimeMs } = await stat(file);
    const before = this.known.get(file);
    if (before && before.changedAt === mtimeMs) return before;
    // Shorter than it was: written anew.
    const t: Transcript =
      before && before.read <= size
        ? { ...before, messages: [...before.messages] }
        : { read: 0, changedAt: 0, messages: [] };
    const handle = await open(file, "r");
    try {
      let rest: Buffer[] = [];
      let at = t.read;
      while (at < size) {
        const chunk = Buffer.allocUnsafe(Math.min(CHUNK, size - at));
        const { bytesRead } = await handle.read(chunk, 0, chunk.length, at);
        if (!bytesRead) break;
        at += bytesRead;
        let start = 0;
        for (;;) {
          const end = chunk.subarray(0, bytesRead).indexOf(NEWLINE, start);
          if (end < 0) break;
          const line = Buffer.concat([...rest, chunk.subarray(start, end)]);
          rest = [];
          t.read += line.length + 1;
          start = end + 1;
          const said = saidIn(line);
          if (!said) continue;
          t.messages.push(said.text);
          t.cwd ??= said.cwd;
        }
        if (start < bytesRead) rest.push(chunk.subarray(start, bytesRead));
      }
    } finally {
      await handle.close();
    }
    t.changedAt = mtimeMs;
    return t;
  }
}
