/**
 * Who may have a bot do something. People ask by tagging it in a comment on a
 * card. This decides before any agent sees it, from who signed the comment:
 *
 * - Its own person: it starts.
 * - Anyone else in the organization, or any other bot: its person is asked, in
 *   Karm, and nothing starts until they allow exactly what was written.
 * - Anything else isn't a request. So isn't a comment an admin kept for somebody
 *   under that person's name: that's their word, and not that person's signature.
 *
 * Each tag counts once, also after a restart. When in doubt, it asks or waits.
 * If the file can't be read, nothing starts and nothing is written over it.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import type { KanbanComment } from "@formstr/kanban-sdk";

import { accountName, cleanName, type Account } from "./authors.js";
import type { CardWork } from "./cardWork.js";
import type { BotRead } from "./teamBoards.js";

interface Request {
  /** Made from who wrote what where, so a yes can't be for anything else. */
  id: string;
  projectId: string;
  cardId: string;
  /** Who signed the comment, and its id. */
  key: string;
  from: Account;
  /** It was somebody's bot that wrote it: whose. */
  botOf?: string;
  /** The person's own, from while this computer was off. */
  late?: boolean;
  text: string;
  /** When it was written, in seconds. */
  at: number;
  /** When it came here, in milliseconds. */
  seen: number;
  /** It starts as soon as the card is free. */
  allowed?: boolean;
  notificationId?: string;
}

/** A question for the person, as their app shows it. */
export interface BotAsk extends Pick<
  Request,
  "id" | "projectId" | "cardId" | "from" | "botOf" | "late" | "text" | "at"
> {
  project: string;
  card: string;
  /** Who has to answer. */
  account: string;
}

interface ForProject {
  /** In seconds. What was written before the bot came in isn't for it. */
  since: number;
  /** Comments that were dealt with, and when they were written. */
  done: Record<string, number>;
  /** Comments whose writer was told that it waits for the person. */
  told: string[];
  /** "person card": allowed until the card is done. */
  always: string[];
}
interface Saved {
  projects: Record<string, ForProject>;
  requests: Request[];
}

const DAY = 24 * 60 * 60;
/** The person's own words older than this are asked about: they may have moved on. */
const LATE = DAY;
const EXPIRES_MS = 7 * DAY * 1000;
/** Clocks differ a little. */
const SLACK = 5 * 60;
const MOST_OPEN = 20;
const MOST_DONE = 5000;
const MOST_TOLD = 500;

export class BotRequests {
  private saved: Saved = { projects: {}, requests: [] };
  private problem?: string;
  private readonly starting = new Set<string>();

  constructor(
    private readonly deps: {
      file?: string;
      cards: Pick<CardWork, "botState" | "botAsked" | "botNote" | "stopAll">;
      project: (id: string) => { name: string; account?: Account; bot: boolean };
      cardTitle: (projectId: string, cardId: string) => string;
      /** Read the board from the relays now. Throws if that can't be done. */
      refresh: (projectId: string) => Promise<void>;
      notify: (ask: BotAsk) => string;
      clear: (notificationId?: string) => void;
      changed: () => void;
      log?: (line: string) => void;
      now?: () => number;
    },
  ) {
    const { file } = deps;
    if (!file || !existsSync(file)) return;
    try {
      const raw = JSON.parse(readFileSync(file, "utf8")) as Partial<Saved> | null;
      if (!raw || typeof raw.projects !== "object" || !raw.projects || !Array.isArray(raw.requests))
        throw new Error("it isn't what Karm wrote");
      this.saved = { projects: raw.projects, requests: raw.requests };
    } catch (e) {
      this.problem = `What was asked of your bot can't be read, so it takes no requests (${file}).`;
      deps.log?.(`${this.problem} ${(e as Error).message}`);
    }
  }

  private readonly now = () => this.deps.now?.() ?? Date.now();

  /** The bot came in, or was taken out. */
  bot(projectId: string, here: boolean): void {
    if (this.problem) {
      if (!here) this.deps.cards.stopAll(projectId);
      return;
    }
    if (here) {
      const before = this.saved.projects[projectId] as ForProject | undefined;
      const since = Math.floor(this.now() / 1000) - SLACK;
      const { done = {}, told = [] } = before ?? {};
      this.saved.projects[projectId] = { done, told, since, always: [] };
    } else {
      for (const r of this.of(projectId)) this.drop(r);
      this.deps.cards.stopAll(projectId);
    }
    this.save();
    this.deps.changed();
  }

  /** What waits for the person's answer. */
  asks(): BotAsk[] {
    return this.saved.requests.filter((r) => !r.allowed).flatMap((r) => this.shown(r) ?? []);
  }

  private shown(r: Request): BotAsk | undefined {
    try {
      const { name, account } = this.deps.project(r.projectId);
      if (!account) return undefined;
      const { id, projectId, cardId, from, botOf, late, text, at } = r;
      const card = this.deps.cardTitle(projectId, cardId);
      return {
        ...{ id, projectId, cardId, from, botOf, late, text, at },
        ...{ project: name, card, account: account.pubkey },
      };
    } catch {
      return undefined; // the project or card is gone
    }
  }

  private readonly of = (projectId: string) =>
    this.saved.requests.filter((r) => r.projectId === projectId);

  /** The board was just read: `read` is who's in the organization and what they signed, now. */
  heard(projectId: string, read: BotRead): void {
    if (this.problem) return;
    const before = JSON.stringify(this.saved);
    const state = (this.saved.projects[projectId] ??= {
      since: Math.floor(this.now() / 1000) - SLACK,
      done: {},
      told: [],
      always: [],
    });
    const people = new Set([...read.board.admins, ...read.board.participants]);
    const computers = new Map(read.board.team?.computers.map((c) => [c.pubkey, c.person]));
    const tags = read.comments.filter(
      (c) =>
        c.mentions.includes(read.bot) &&
        !c.rotated &&
        c.pubkey !== read.bot &&
        c.createdAt >= state.since &&
        (people.has(c.pubkey) || computers.has(c.pubkey)),
    );
    const there = new Map(tags.map((c) => [requestId(projectId, c), c]));

    // Taken back, changed, or from somebody who's no longer in it.
    for (const r of this.of(projectId)) if (!there.has(r.id)) this.drop(r);
    for (const r of this.of(projectId)) {
      if (r.allowed || this.now() - r.seen < EXPIRES_MS) continue;
      this.finish(r);
      this.say(r, `Nobody answered what ${this.called(r)} asked for, so it wasn't done.`);
    }
    state.always = state.always.filter((a) => {
      const how = this.deps.cards.botState(projectId, a.split(" ")[1]);
      return how !== "done" && how !== "gone";
    });

    const fresh: Request[] = [];
    for (const [id, c] of [...there].sort(([, a], [, b]) => a.createdAt - b.createdAt)) {
      const key = keyOf(c);
      if (Object.hasOwn(state.done, key) || this.of(projectId).some((r) => r.id === id)) continue;
      const own = c.pubkey === read.person;
      const late = own && this.now() / 1000 - c.createdAt > LATE;
      const name = cleanName(c.rawTags.find((t) => t[0] === "karm-by")?.[3]);
      const botOf = computers.get(c.pubkey);
      const request: Request = {
        id,
        projectId,
        cardId: c.cardId,
        key,
        from: { pubkey: c.pubkey, ...(name && !botOf ? { name } : {}) },
        ...(botOf ? { botOf } : {}),
        ...(late ? { late } : {}),
        text: c.content.trim(),
        at: c.createdAt,
        seen: this.now(),
        ...((own && !late) || (!botOf && state.always.includes(`${c.pubkey} ${c.cardId}`))
          ? { allowed: true }
          : {}),
      };
      const how = this.deps.cards.botState(projectId, c.cardId);
      if (how === "gone") continue;
      if (!request.allowed) {
        // One question for each person and card: the newest.
        for (const r of this.of(projectId))
          if (!r.allowed && r.from.pubkey === c.pubkey && r.cardId === c.cardId) this.finish(r);
        // The others wait until some of these are answered.
        if (this.of(projectId).filter((r) => !r.allowed).length >= MOST_OPEN) continue;
      }
      this.saved.requests.push(request);
      if (request.allowed) continue;
      fresh.push(request);
      if (!own && !state.told.includes(key)) {
        state.told = [...state.told, key].slice(-MOST_TOLD);
        this.say(request, `Waiting for ${this.person(projectId)} to allow this.`);
      }
    }
    if (JSON.stringify(this.saved) !== before) {
      this.save();
      this.deps.changed();
    }
    // The question itself first, so an open app needs no notification on top of it.
    for (const r of fresh) {
      const ask = this.saved.requests.includes(r) && this.shown(r);
      if (ask) r.notificationId = this.deps.notify(ask);
    }
    if (fresh.length) this.save();
    this.startAllowed(projectId);
  }

  /** `_karm/bot/*`, from one of the person's devices. Agents have no way to ask for this. */
  async request(method: string, params: Record<string, unknown>): Promise<unknown> {
    if (this.problem) throw new Error(this.problem);
    if (method === "_karm/bot/list") return { asks: this.asks() };
    if (method !== "_karm/bot/answer")
      throw new Error("This computer's Karm doesn't know how to do that. Update it there.");
    const find = () => this.saved.requests.find((r) => r.id === params.id && !r.allowed);
    const found = find();
    if (!found) throw new Error("This was already answered, changed or taken back.");
    const { projectId } = found;
    if (params.account !== this.deps.project(projectId).account?.pubkey)
      throw new Error("Only the person this bot belongs to can answer.");
    if (params.answer === "deny") {
      this.finish(found);
      this.save();
      this.deps.changed();
      if (!found.late)
        this.say(found, `${this.person(projectId)} didn't allow what ${this.called(found)} asked.`);
      return {};
    }
    if (params.answer !== "once" && params.answer !== "card") throw new Error("Allow it or not?");
    // They may have changed it, or left, a moment ago.
    await this.deps.refresh(projectId);
    const r = find();
    if (!r) throw new Error("This was changed or taken back meanwhile. Nothing was started.");
    r.allowed = true;
    this.deps.clear(r.notificationId);
    const { always } = this.saved.projects[projectId];
    const who = `${r.from.pubkey} ${r.cardId}`;
    if (params.answer === "card" && !r.botOf && !r.late && !always.includes(who)) always.push(who);
    this.save();
    this.deps.changed();
    this.startAllowed(projectId);
    return {};
  }

  /** What's allowed starts once nothing else works on the card. */
  private startAllowed(projectId: string): void {
    for (const r of this.of(projectId)) {
      if (!r.allowed || this.starting.has(`${projectId} ${r.cardId}`)) continue;
      const how = this.deps.cards.botState(projectId, r.cardId);
      if (how === "busy") continue;
      // Before it starts: if anything goes wrong after this, it still doesn't start twice.
      this.finish(r);
      this.save();
      if (how === "gone") continue;
      if (how === "done") {
        this.say(r, "This card is done. Move it back first if there's more to do.");
        continue;
      }
      const own = r.from.pubkey === this.deps.project(projectId).account?.pubkey;
      const at = `${projectId} ${r.cardId}`;
      this.starting.add(at);
      if (!own) this.say(r, `${this.person(projectId)} allowed what ${this.called(r)} asked for.`);
      void this.deps.cards
        .botAsked(projectId, r.cardId, {
          text: r.text,
          ...(own
            ? {}
            : {
                from: r.from,
                called: this.called(r),
                by: r.botOf ? { pubkey: r.botOf } : r.from,
              }),
        })
        .catch((e: Error) => this.say(r, `The agent couldn't start: ${e.message}`.slice(0, 1000)))
        .finally(() => this.starting.delete(at));
    }
  }

  private person(projectId: string): string {
    const { account } = this.deps.project(projectId);
    return account ? accountName(account, account) : "its person";
  }
  private readonly called = (r: Request) =>
    r.botOf ? `the bot of ${accountName({ pubkey: r.botOf })}` : accountName(r.from);

  private say(r: Request, text: string): void {
    try {
      this.deps.cards.botNote(r.projectId, r.cardId, text);
    } catch (e) {
      this.deps.log?.((e as Error).message);
    }
  }

  private finish(r: Request): void {
    this.drop(r);
    const state = this.saved.projects[r.projectId];
    state.done[r.key] = r.at;
    const all = Object.entries(state.done).sort(([, a], [, b]) => b - a);
    if (all.length <= MOST_DONE) return;
    // What's forgotten must not count again.
    state.since = Math.max(state.since, all[MOST_DONE][1] + 1);
    state.done = Object.fromEntries(all.slice(0, MOST_DONE));
  }

  private drop(r: Request): void {
    this.deps.clear(r.notificationId);
    this.saved.requests = this.saved.requests.filter((x) => x !== r);
  }

  private save(): void {
    const { file } = this.deps;
    if (!file) return;
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(`${file}.tmp`, JSON.stringify(this.saved) + "\n", { mode: 0o600 });
    renameSync(`${file}.tmp`, file);
  }
}

const keyOf = (c: KanbanComment) => `${c.pubkey}:${c.id}`;
const requestId = (projectId: string, c: KanbanComment) =>
  createHash("sha256")
    .update(JSON.stringify([projectId, c.cardId, keyOf(c), c.content]))
    .digest("hex")
    .slice(0, 32);
