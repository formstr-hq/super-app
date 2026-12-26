/**
 * People who can run agents on this computer: nobody, unless someone at the
 * computer allowed them. Being on a project, or an account on this computer
 * (owner.ts), gives none of this, and being allowed here makes nobody one of
 * the computer's accounts.
 *
 * All or nothing: whoever is allowed can have an agent do anything. So the only
 * way in is `allow`, from this computer's own admin page or app. Agents have no
 * tool for it, and paired devices can't ask for it.
 *
 * If the file can't be read, nobody is allowed and nothing is written over it.
 */
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { dirname } from "node:path";

import { nip19 } from "nostr-tools";

import { json, readJson } from "./admin/server.js";
import { cleanName, type Account } from "./authors.js";
import { decodePublicKey } from "./config.js";

export interface AllowedPerson {
  pubkey: string;
  name?: string;
  addedAt: string;
}

/** One time someone had an agent work here. */
export interface TeamRun {
  id: string;
  by: Account;
  project: string;
  card: string;
  agent: string;
  model?: string;
  startedAt: string;
  endedAt?: string;
  /** How it ended, in plain words. */
  end?: string;
}

interface AccessFile {
  people: AllowedPerson[];
  runs: TeamRun[];
  /** Requests already acted on, until they'd be too old anyway (seconds). */
  used: Record<string, number>;
}

const MAX_RUNS = 200;
const HEX = /^[0-9a-f]{64}$/;
const now = () => new Date().toISOString();

function check(raw: unknown): AccessFile {
  const { people, runs, used } = (raw ?? {}) as Partial<AccessFile>;
  if (
    !Array.isArray(people) ||
    !people.every((p) => HEX.test(p?.pubkey ?? "")) ||
    !Array.isArray(runs) ||
    !used ||
    typeof used !== "object"
  )
    throw new Error("it isn't what Karm wrote");
  return { people, runs, used };
}

/** Is a request from a program on this computer, not over a network? */
export const isLocal = (address: string | undefined) =>
  !!address && /^(::1|(::ffff:)?127(\.\d+){3})$/.test(address);

export class RunAccess {
  private data: AccessFile = { people: [], runs: [], used: {} };
  private problem?: string;
  private readonly listeners: ((pubkey: string) => void)[] = [];

  constructor(
    private readonly file: string,
    log: (line: string) => void = () => {},
  ) {
    if (!existsSync(file)) return;
    try {
      this.data = check(JSON.parse(readFileSync(file, "utf8")));
    } catch (e) {
      this.problem = `Who can run agents here can't be read, so nobody can (${file}).`;
      log(`${this.problem} ${(e as Error).message}`);
      return;
    }
    // Agents stop with Karm.
    this.data.runs = this.data.runs.map((r) =>
      r.endedAt ? r : { ...r, endedAt: now(), end: "Karm closed" },
    );
  }

  allows(pubkey: string): boolean {
    return !this.problem && this.data.people.some((p) => p.pubkey === pubkey);
  }

  /** Someone allowed, as an account. */
  account(pubkey: string): Account {
    const name = this.data.people.find((p) => p.pubkey === pubkey)?.name;
    return name ? { pubkey, name } : { pubkey };
  }

  allow(key: string, name?: string): void {
    const pubkey = decodePublicKey(key);
    const known = cleanName(name);
    const person = { pubkey, ...(known ? { name: known } : {}), addedAt: now() };
    this.write({
      ...this.data,
      people: [...this.data.people.filter((p) => p.pubkey !== pubkey), person],
    });
  }

  /** From now on they can't, and what they started stops. */
  remove(key: string): void {
    const pubkey = decodePublicKey(key);
    if (!this.data.people.some((p) => p.pubkey === pubkey))
      throw new Error("They can't run agents here.");
    const people = this.data.people.filter((p) => p.pubkey !== pubkey);
    // In effect even if it can't be saved.
    this.data = { ...this.data, people };
    for (const listener of this.listeners) listener(pubkey);
    this.write(this.data);
  }

  onRemoved(listener: (pubkey: string) => void): void {
    this.listeners.push(listener);
  }

  /** Act on a request once: false if it was before, also before a restart. */
  use(pubkey: string, id: string, expiresAt: number): boolean {
    const key = `${pubkey}:${id}`;
    if (this.data.used[key]) return false;
    const seconds = Date.now() / 1000;
    const used = Object.fromEntries(
      Object.entries(this.data.used).filter(([, until]) => until >= seconds),
    );
    this.write({ ...this.data, used: { ...used, [key]: expiresAt } });
    return true;
  }

  began(run: Omit<TeamRun, "id" | "startedAt">): string {
    const id = randomUUID();
    this.write({
      ...this.data,
      runs: [...this.data.runs, { ...run, id, startedAt: now() }].slice(-MAX_RUNS),
    });
    return id;
  }

  ended(id: string, end: string): void {
    this.write({
      ...this.data,
      runs: this.data.runs.map((r) =>
        r.id === id && !r.endedAt ? { ...r, endedAt: now(), end: end.slice(0, 300) } : r,
      ),
    });
  }

  status() {
    return {
      people: this.data.people.map((p) => ({ ...p, npub: nip19.npubEncode(p.pubkey) })),
      runs: [...this.data.runs].reverse(),
      ...(this.problem ? { problem: this.problem } : {}),
    };
  }

  /** GET /api/run-access, POST /api/run-access/allow and /remove. */
  routes = (req: IncomingMessage, res: ServerResponse, url: URL): boolean => {
    if (req.method === "GET" && url.pathname === "/api/run-access") {
      json(res, 200, { ok: true, ...this.status() });
      return true;
    }
    const what = /^\/api\/run-access\/(allow|remove)$/.exec(url.pathname)?.[1];
    if (req.method !== "POST" || !what) return false;
    // The admin page can be opened from other computers; this has to be done here.
    if (what === "allow" && !isLocal(req.socket.remoteAddress)) {
      json(res, 403, { ok: false, error: "Do this on the computer itself." });
      return true;
    }
    void readJson(req).then((body) => {
      try {
        if (typeof body.npub !== "string") throw new Error("Who?");
        if (what === "allow") this.allow(body.npub, body.name as string | undefined);
        else this.remove(body.npub);
        json(res, 200, { ok: true, ...this.status() });
      } catch (e) {
        json(res, 400, { ok: false, error: (e as Error).message });
      }
    });
    return true;
  };

  private write(data: AccessFile): void {
    if (this.problem) throw new Error(this.problem);
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(`${this.file}.tmp`, JSON.stringify(data, null, 2) + "\n", { mode: 0o600 });
    renameSync(`${this.file}.tmp`, this.file);
    this.data = data;
  }
}
