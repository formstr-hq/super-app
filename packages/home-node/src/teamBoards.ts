/**
 * Projects shared with other people. The board is an encrypted Formstr Kanban
 * team board; this keeps the copy on this computer and the shared one the same.
 *
 * Everything that works on a board (the app, agents, reviews) keeps using the
 * local one, so it's as fast as before and works offline. After each change,
 * and whenever someone else changes something, the two are compared with what
 * they last agreed on: our differences go out, theirs come in, field by field.
 *
 * It signs with a key made here for this project. The person allowed it once,
 * in the app; their own key never comes here. It can only write cards and
 * comments, and counts only while they're on the project.
 *
 * In an organization the person's bot does this, with its own key (botsHere.ts).
 * Until they let it in, or once it was taken out, this computer isn't in there
 * and has no key for it: the person's app does the talking, asks about each
 * change, and signs (orgCards.ts).
 *
 * Being on a project gives nobody access to this computer. Requests to run an
 * agent arrive here, but only teamRuns.ts decides about them, and about
 * comments that tag the bot only botRequests.ts.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";

import { RemovedError } from "@formstr/concord";
import { readBoard, withLeavers, withoutLate } from "@formstr/concord/board";
import { isFinal, mainRelays, SharedRelays, type RelayCopy } from "@formstr/core";
import {
  boardPointer,
  KANBAN_KINDS,
  KanbanSDK,
  LocalSigner,
  viewKeyFromNsec,
  type KanbanBoard,
  type KanbanComment,
  type SubscriptionHandle,
} from "@formstr/kanban-sdk";
import { RUN_KIND, sealRunAnswer, type RunAnswer } from "@formstr/nostr-transport";
import { nip19, type Event } from "nostr-tools";
import WebSocket from "ws";

import type { BoardStore } from "./boards.js";
import { BotsHere, DeletedError } from "./botsHere.js";
import { OrgCards } from "./orgCards.js";
import type { Project, ProjectStore } from "./projects.js";
import {
  applyRemote,
  changedFields,
  columnsOn,
  commentTags,
  draftOf,
  FIELDS,
  fieldsOf,
  readRemote,
  withRanks,
  type Synced,
} from "./sharedCards.js";

// The relay library uses the platform's; older Node versions have none.
(globalThis as { WebSocket?: unknown }).WebSocket ??= WebSocket;

/** How a shared project is doing, for the app. */
export interface SharedStatus {
  coordinate: string;
  /** The organization it's in, if it's in one. */
  org?: string;
  /** The person's bot is in there, so their app doesn't have to ask and sign. */
  bot?: boolean;
  /** Not sent yet: it goes out when the relays can be reached. */
  waiting: boolean;
  /** While a lot is being sent: how much of it a relay has taken. */
  progress?: { done: number; total: number };
  /** Why it isn't up to date, in plain words. */
  problem?: string;
  /** We're no longer on it, or this computer isn't. The board stays as it was. */
  removed?: boolean;
  /** Because it was deleted for everyone. */
  deleted?: boolean;
}

/** Something on a card that no relay is known to have yet. */
export interface Unpublished {
  state: "waiting" | "failed";
  /** Why it couldn't be sent, in plain words. It's tried again. */
  problem?: string;
}

interface State {
  secret: string;
  /** What both sides last agreed on, by card. */
  agreed: Record<string, Synced>;
  /** The newest change to the board's people or keys we've seen. */
  lastChange: number;
  /** Relays that were given everything already on the board, once. */
  filled?: string[];
}

interface Running {
  board?: KanbanBoard;
  sdk: KanbanSDK;
  relays: SharedRelays;
  watch?: SubscriptionHandle;
  /** Requests from teammates to this computer. */
  requests?: SubscriptionHandle;
  timer?: NodeJS.Timeout;
  syncing?: Promise<void>;
  again: boolean;
  /** When relays new to this board were last given what's on it. */
  filledAt?: number;
  status: Omit<SharedStatus, "coordinate" | "org">;
  /** Cards that couldn't be sent the last time, and why. */
  refused: Map<string, string>;
  /** The last time didn't get through, so what's here may be old. */
  behind?: boolean;
  /** The people and computers on it when we began listening. */
  watched?: string;
  /** The status devices were last told. */
  told?: string;
  /** How often in a row the bot wasn't among the members. */
  missing?: number;
}

/** What a bot's organization said, just now: for deciding who asks it for something. */
export interface BotRead {
  board: KanbanBoard;
  comments: KanbanComment[];
  /** Its public key, and whose it is. */
  bot: string;
  person: string;
}

const SOON_MS = 400;
/** Also without news: a relay connection can die quietly. */
const POLL_MS = 60_000;
/** Relays hand out events by date, a few hundred at a time, so don't write faster than that. */
const PER_SECOND = 90;
/** Fewer changes than this are over before anyone could read a count. */
const WORTH_COUNTING = 5;
/** Every device is told, over relays, so not for each card. */
const TELL_MS = 1000;
/** A relay that couldn't be given what's on a board is tried again after this. */
const FILL_AGAIN_MS = 30 * 60_000;

/** Once can be a relay that doesn't have everything. */
const MISSING = 3;

export class TeamBoards {
  private readonly running = new Map<string, Running>();
  private readonly poll: NodeJS.Timeout;
  /** Organizations' projects where the person's app does the talking. */
  private readonly orgs: OrgCards;
  private readonly bots: BotsHere;
  private stopped = false;
  /** Somebody asks this computer to run an agent. Not checked at all yet. */
  onRunEvent?: (projectId: string, event: Event) => void;
  /** A bot's board was just read, from the relays. */
  onBotRead?: (projectId: string, read: BotRead) => void;
  /** The bot is in there from now on, or isn't any more: whatever it does has to stop. */
  onBot?: (projectId: string, here: boolean) => void;

  constructor(
    private readonly deps: {
      dir: string;
      projects: ProjectStore;
      boards: BoardStore;
      relays: string[];
      /** A board, or how sharing is going, changed. */
      changed: (projectId: string) => void;
      /** Have the person's Karm app bring an organization's project up to date, now. */
      askApp?: (projectId: string, enough: () => boolean) => Promise<void>;
      log?: (line: string) => void;
    },
  ) {
    this.orgs = new OrgCards({
      dir: join(deps.dir, "organization-projects"),
      projects: deps.projects,
      boards: deps.boards,
      changed: deps.changed,
    });
    this.bots = new BotsHere({
      dir: join(deps.dir, "bots"),
      relays: deps.relays,
      changed: (person, org) => {
        for (const p of deps.projects.list())
          if (p.shared?.org === org && p.shared.bot && p.account?.pubkey === person)
            this.soon(p.id);
      },
    });
    // The organizations' keys this computer had while it was a member of its own.
    rmSync(join(deps.dir, "organizations"), { recursive: true, force: true });
    deps.boards.onChange = (projectId) => {
      // The app hears of it, and asks for what changed.
      if (this.viaApp(projectId)) return deps.changed(projectId);
      this.soon(projectId);
      const run = this.running.get(projectId);
      if (!run || run.status.removed) return;
      run.status = { ...run.status, waiting: true };
      this.tell(projectId, run);
    };
    this.poll = setInterval(() => {
      for (const p of deps.projects.list()) {
        if (!p.shared || this.viaApp(p.id)) continue;
        this.wake(p.id);
        void this.sync(p.id, true);
      }
    }, POLL_MS);
    this.poll.unref();
    for (const p of deps.projects.list()) if (p.shared && !this.viaApp(p.id)) this.soon(p.id);
  }

  stop(): void {
    this.stopped = true;
    clearInterval(this.poll);
    for (const id of [...this.running.keys()]) this.close(id);
    this.bots.stop();
  }

  private wake(projectId: string): void {
    this.run(projectId).relays.wake();
    const place = this.botPlace(projectId);
    if (place) this.bots.wake(...place);
  }

  /** In an organization without the person's bot, so their app does the talking. */
  private viaApp(projectId: string): boolean {
    return this.deps.projects
      .list()
      .some((p) => p.id === projectId && !!p.shared?.org && !p.shared.bot);
  }

  /** Whose bot is in which organization, for a project that uses one. */
  private botPlace(projectId: string): [person: string, org: string] | undefined {
    const { shared, account } = this.deps.projects.find(projectId);
    if (!shared?.org || !shared.bot) return undefined;
    if (!account) throw new Error("Choose your account in this project first.");
    return [account.pubkey, shared.org];
  }

  /** The board as it is now, or null if the relays don't have it. DeletedError if it's gone for good. */
  private async openBoard(
    projectId: string,
    { coordinate, key }: NonNullable<Project["shared"]>,
  ): Promise<KanbanBoard | null> {
    const [, owner, id] = coordinate.split(":");
    const place = this.botPlace(projectId);
    if (place) return this.bots.board(...place, id);
    const { sdk, relays } = this.run(projectId);
    const board = await sdk.openTeam(coordinate, key);
    if (board) return board;
    const deletions = await relays.querySync(this.deps.relays, {
      kinds: [KANBAN_KINDS.deletion],
      authors: [owner],
      "#a": [coordinate],
    });
    if (deletions.length) throw new DeletedError();
    return null;
  }

  status(projectId: string): SharedStatus | undefined {
    const shared = this.deps.projects.find(projectId).shared;
    if (!shared) return undefined;
    if (this.viaApp(projectId))
      return { coordinate: shared.coordinate, org: shared.org, ...this.orgs.status(projectId) };
    const status = this.running.get(projectId)?.status ?? { waiting: true };
    const { coordinate, org } = shared;
    return { coordinate, ...(org ? { org, bot: true } : {}), ...status };
  }

  /** `_karm/share/*`, from a device. */
  async request(method: string, params: Record<string, unknown>): Promise<unknown> {
    // For an organization itself, with or without a local project of it.
    if (method === "_karm/share/org-bot") return this.orgBot(params);
    if (method === "_karm/share/org-bot-start") return this.startOrgBot(params);
    const project = this.deps.projects.find(params.projectId);
    switch (method) {
      case "_karm/share/ready":
        // For organizations the way they work now; older ones don't know this.
        return {};
      case "_karm/share/bot": {
        // For their app, which lets it in.
        const me = this.deps.projects.accountOf(project.id);
        if (!me) throw new Error("Choose your account in this project first.");
        this.nothingToAnswer(project.id);
        return { pubkey: await this.bots.signer(me.pubkey).getPublicKey(), name: hostname() };
      }
      case "_karm/share/bot-start":
        return this.startBot(project.id);
      case "_karm/share/bring":
        if (project.shared?.bot) throw new Error("Your bot does this by itself now.");
        return this.orgs.bring(project.id, params);
      case "_karm/share/computer": {
        // An app from before computers stopped being members of organizations.
        if (params.org || project.shared?.org)
          throw new Error("This Karm app is too old for organizations. Update it.");
        return { pubkey: await this.signer(project.id).getPublicKey(), name: hostname() };
      }
      case "_karm/share/start":
        return this.start(project.id, params);
      case "_karm/share/move":
        return this.move(project.id, params);
      case "_karm/share/info":
        if (!project.shared) throw new Error("This project isn't shared.");
        return {
          ...this.status(project.id),
          ...(project.shared.org ? {} : { key: project.shared.key }),
          people: this.people(project.id),
          admins: this.admins(project.id),
        };
      case "_karm/share/refresh":
        if (this.viaApp(project.id)) {
          await this.askApp(project.id);
          return { ...this.status(project.id) };
        }
        this.wake(project.id);
        // One that was already going may have read the cards before the latest change.
        await this.running.get(project.id)?.syncing;
        // Listening again too, in case that had quietly stopped.
        await this.sync(project.id, true);
        return { ...this.status(project.id) };
      case "_karm/share/stop":
        this.forget(project.id);
        this.deps.projects.setShared(project.id, undefined);
        this.deps.changed(project.id);
        return {};
      default:
        throw new Error("This computer's Karm doesn't know how to do that. Update it there.");
    }
  }

  /** Who may change the board itself, its owner included. Not known until it's been opened. */
  private admins(projectId: string): string[] | undefined {
    if (this.viaApp(projectId)) return this.orgs.admins(projectId);
    const board = this.running.get(projectId)?.board;
    return board && [board.pubkey, ...board.admins];
  }

  /** Who is on it, as last seen on the relays; undefined before they first answered. */
  private people(projectId: string): string[] | undefined {
    if (this.viaApp(projectId)) return this.orgs.people(projectId);
    const board = this.running.get(projectId)?.board;
    if (!board) return undefined;
    // An organization's own key is nobody to give a card to.
    const owner = this.botPlace(projectId) ? [] : [board.pubkey];
    return [...owner, ...board.admins, ...board.participants];
  }

  /**
   * Is this person on the project, as last seen? Only asks the relays about
   * someone new to us. Not for access to this computer: that's `isOnProject`.
   */
  async isMember(projectId: string, pubkey: string): Promise<boolean> {
    if (this.viaApp(projectId)) return !!this.people(projectId)?.includes(pubkey);
    if (this.running.get(projectId)?.status.removed)
      throw new Error("You're no longer on this shared project.");
    return !!this.people(projectId)?.includes(pubkey) || this.isOnProject(projectId, pubkey);
  }

  /**
   * Is this person on the project right now? Asks the relays, and brings the
   * cards up to date. Throws if they can't say: an old answer isn't good enough.
   */
  async isOnProject(projectId: string, pubkey: string): Promise<boolean> {
    const { shared } = this.deps.projects.find(projectId);
    // In an organization everyone's agents work only for them.
    if (!shared || shared.org) return false;
    const board = await this.openBoard(projectId, shared).catch((e: unknown) => {
      if (e instanceof RemovedError || e instanceof DeletedError) return null;
      throw e;
    });
    if (!board || board.team!.lastChange < this.state(projectId).lastChange)
      throw new Error("The shared project can't be reached from that computer right now.");
    if (![board.pubkey, ...board.admins, ...board.participants].includes(pubkey)) return false;
    // One that was already going may have read the cards before the latest change.
    await this.running.get(projectId)?.syncing;
    await this.sync(projectId);
    const status = this.running.get(projectId)?.status;
    return !!status && !status.removed;
  }

  /**
   * Make sure what's here is what others have, and that a card is with them as
   * it is here. Throws if that can't be said right now.
   */
  async upToDate(projectId: string, cardId: string): Promise<void> {
    if (this.viaApp(projectId)) {
      // What one device was allowed to send, another has to ask about.
      await this.askApp(projectId, () => !this.orgs.waiting(projectId).includes(cardId));
      if (this.orgs.status(projectId).removed)
        throw new Error("You're no longer on this organization's project.");
      if (this.orgs.waiting(projectId).includes(cardId))
        throw new Error("This card has changes that wait for your OK in the Karm app.");
      return;
    }
    const run = this.run(projectId);
    // One that was already going may have read the cards before the latest change.
    await run.syncing;
    await this.sync(projectId);
    if (run.status.removed) throw new Error("You're no longer on this shared project.");
    if (run.behind || this.unsentCards(projectId).includes(cardId))
      throw new Error("The shared board can't be reached right now. Try again in a moment.");
  }

  /** Read a bot's board from the relays now, or throw. */
  async refreshBot(projectId: string): Promise<void> {
    const run = this.run(projectId);
    await run.syncing;
    await this.sync(projectId);
    if (!this.deps.projects.find(projectId).shared?.bot)
      throw new Error("Your bot isn't in the organization any more.");
    if (run.behind || run.status.removed)
      throw new Error("The organization can't be reached right now. Try again in a moment.");
  }

  /** What the person said no to, on an organization's project, since this was started. */
  denied = (projectId: string): string[] => this.orgs.denials(projectId);

  private async askApp(projectId: string, enough = () => true): Promise<void> {
    if (!this.deps.askApp) throw new Error("This needs the Karm app.");
    await this.deps.askApp(projectId, enough);
  }

  /** The bot would send what still waits for the person's yes, without asking. */
  private nothingToAnswer(projectId: string): void {
    if (this.viaApp(projectId) && this.orgs.waiting(projectId).length)
      throw new Error(
        "Changes by your agents still wait for your OK in this project. Answer those first, then add your bot.",
      );
  }

  /** An account on this computer, as the app says it is. */
  private accountOnComputer(value: unknown): string {
    const account = String(value ?? "");
    if (!/^[0-9a-f]{64}$/.test(account) || !this.deps.projects.accounts().includes(account))
      throw new Error("That account isn't on this computer. Add it under Devices first.");
    return account;
  }

  /** The computer's bot key for an account, for the app to let it into an organization. */
  private async orgBot(params: Record<string, unknown>): Promise<{ pubkey: string; name: string }> {
    const org = String(params.org ?? "");
    if (!/^[0-9a-f]{64}$/.test(org)) throw new Error("That isn't an organization.");
    const account = this.accountOnComputer(params.account);
    return { pubkey: await this.bots.signer(account).getPublicKey(), name: hostname() };
  }

  /** Switch a local project to its account's bot, keeping what both sides agreed on. */
  private useBot(projectId: string): void {
    const project = this.deps.projects.find(projectId);
    if (!project.shared) throw new Error("This project isn't shared.");
    const agreed = this.orgs.agreed(projectId);
    this.close(projectId);
    this.save(projectId, { ...this.state(projectId), agreed, lastChange: 0 });
    this.orgs.forget(projectId);
    this.deps.projects.setShared(projectId, { ...project.shared, bot: true });
    this.onBot?.(projectId, true);
    this.deps.changed(projectId);
  }

  /**
   * The person's app let their bot into an organization, without needing a
   * project here: it joins, and any local projects of that account in it
   * switch to the bot, except where changes wait for the person.
   */
  private async startOrgBot(params: Record<string, unknown>): Promise<unknown> {
    const org = String(params.org ?? "");
    if (!/^[0-9a-f]{64}$/.test(org)) throw new Error("That isn't an organization.");
    const account = this.accountOnComputer(params.account);
    await this.bots.join(account, org);
    const started: string[] = [];
    for (const p of this.deps.projects.list()) {
      if (p.shared?.org !== org || p.shared.bot || p.account?.pubkey !== account) continue;
      if (this.orgs.waiting(p.id).length) continue;
      this.useBot(p.id);
      started.push(p.id);
      this.soon(p.id);
    }
    return { projects: started };
  }

  /**
   * The person's app let their bot in: from now on it does the talking for all
   * their projects in that organization, also while no app is open. Except where
   * changes wait for the person: there their app goes on asking.
   */
  private async startBot(projectId: string): Promise<unknown> {
    const { projects } = this.deps;
    const me = projects.accountOf(projectId);
    const { shared } = projects.find(projectId);
    if (!me || !shared?.org) throw new Error("This project isn't in an organization.");
    if (shared.bot) return { ...this.status(projectId) };
    this.nothingToAnswer(projectId);
    await this.bots.join(me.pubkey, shared.org);
    this.nothingToAnswer(projectId);
    for (const p of projects.list()) {
      if (p.shared?.org !== shared.org || p.shared.bot || p.account?.pubkey !== me.pubkey) continue;
      if (this.orgs.waiting(p.id).length) continue;
      this.useBot(p.id);
      if (p.id !== projectId) this.soon(p.id);
    }
    await this.sync(projectId);
    return { ...this.status(projectId) };
  }

  /** Taken out, by its person or an admin. Their app asks and signs again, if they're still in it. */
  private botGone(projectId: string): void {
    const { shared } = this.deps.projects.find(projectId);
    if (!shared?.bot) return;
    this.orgs.resume(projectId, this.state(projectId).agreed);
    this.close(projectId);
    rmSync(this.file(projectId), { force: true });
    const { bot: _, ...rest } = shared;
    this.deps.projects.setShared(projectId, rest);
    this.onBot?.(projectId, false);
    this.deps.changed(projectId);
  }

  async answerRun(projectId: string, person: string, answer: RunAnswer): Promise<void> {
    const event = await sealRunAnswer(this.signer(projectId), person, answer);
    await this.run(projectId).relays.publish(this.deps.relays, event);
  }

  /** The project was deleted here. Others keep the shared board. */
  forget(projectId: string): void {
    this.close(projectId);
    this.orgs.forget(projectId);
    rmSync(this.file(projectId), { force: true });
  }

  private async start(projectId: string, params: Record<string, unknown>): Promise<unknown> {
    const coordinate = String(params.coordinate ?? "");
    const key = String(params.key ?? "");
    if (!/^32301:[0-9a-f]{64}:[\w-]+$/.test(coordinate))
      throw new Error("That isn't a shared project.");
    const project = this.deps.projects.find(projectId);
    if (project.shared?.org) throw new Error("This project is in an organization.");
    viewKeyFromNsec(key); // throws if it isn't one
    if (project.shared && project.shared.coordinate !== coordinate)
      throw new Error("This project is already shared.");
    if (!this.deps.projects.accountOf(projectId))
      throw new Error("Choose your account in this project first.");
    try {
      this.wake(projectId);
      const board = await this.openBoard(projectId, { coordinate, key });
      if (!board) throw new Error("The shared project can't be reached right now. Try again.");
      const me = await this.signer(projectId).getPublicKey();
      const mine = board.team!.computers.find((c) => c.pubkey === me);
      if (mine?.person !== this.deps.projects.accountOf(projectId)!.pubkey)
        throw new Error("This computer hasn't been added to the shared project yet. Try again.");
    } catch (e) {
      // Not shared after all: don't keep its connections.
      if (!project.shared) this.close(projectId);
      throw e;
    }
    this.deps.projects.setShared(projectId, { coordinate, key });
    await this.sync(projectId);
    return { ...this.status(projectId) };
  }

  /**
   * From now on the project's board is one in an organization, as the person's
   * app reads it. Cards that aren't there are asked for like other changes; of a
   * shared one, its owner's app copied them before.
   */
  private async move(projectId: string, params: Record<string, unknown>): Promise<unknown> {
    const { projects } = this.deps;
    const coordinate = String(params.coordinate ?? "");
    const org = String(params.org ?? "");
    if (!/^32301:[0-9a-f]{64}:[\w-]+$/.test(coordinate) || !org)
      throw new Error("That isn't an organization's project.");
    const { shared } = projects.find(projectId);
    if (shared?.coordinate === coordinate) return this.orgs.bring(projectId, params);
    if (shared?.org) throw new Error("This project is already in an organization.");
    if (projects.list().some((p) => p.shared?.coordinate === coordinate))
      throw new Error(
        "This computer already has that project from the organization. Use that one.",
      );
    await this.running.get(projectId)?.syncing;
    // Another device moved it meanwhile.
    if (projects.find(projectId).shared?.org)
      throw new Error("This project is already in an organization.");
    const agreed = shared ? this.state(projectId).agreed : {};
    const result = this.orgs.adopt(projectId, { coordinate, org }, agreed, params);
    this.close(projectId);
    // With the key this computer had on the old board.
    rmSync(this.file(projectId), { force: true });
    this.deps.changed(projectId);
    return result;
  }

  private soon(projectId: string): void {
    if (this.stopped || this.viaApp(projectId)) return;
    if (!this.deps.projects.list().some((p) => p.id === projectId && p.shared)) return;
    const run = this.run(projectId);
    clearTimeout(run.timer);
    run.timer = setTimeout(() => void this.sync(projectId), SOON_MS);
  }

  private tell(projectId: string, run: Running): void {
    // Left or deleted meanwhile: there's no board to say anything about.
    if (this.running.get(projectId) !== run) return;
    // By card too: one can get through while another keeps the whole board waiting.
    const status = JSON.stringify([run.status, this.unpublished(projectId)]);
    if (status === run.told) return;
    run.told = status;
    this.deps.changed(projectId);
  }

  /** Bring both sides together. One at a time per project; asked again meanwhile, once more after. */
  private async sync(projectId: string, rewatch = false): Promise<void> {
    const run = this.run(projectId);
    if (run.syncing) {
      run.again = true;
      return run.syncing;
    }
    run.syncing = this.syncOnce(projectId, run, rewatch)
      .then(() => void (run.behind = false))
      .catch((e: Error) => {
        run.behind = true;
        const { progress: _, ...status } = run.status;
        run.status = { ...status, waiting: this.unsent(projectId), problem: e.message };
        this.deps.log?.(`shared project ${projectId}: ${e.message}`);
      })
      .finally(() => {
        run.syncing = undefined;
        this.tell(projectId, run);
        if (run.again) {
          run.again = false;
          this.soon(projectId);
        }
      });
    return run.syncing;
  }

  private async syncOnce(projectId: string, run: Running, rewatch: boolean): Promise<void> {
    const { projects, boards } = this.deps;
    const project = projects.find(projectId);
    if (!project.shared || this.viaApp(projectId)) return;
    const inOrg = !!project.shared.org;
    const me = projects.accountOf(projectId);
    if (!me) throw new Error("Your account in this project was removed from this computer.");

    const { sdk } = run;
    const state = this.state(projectId);
    const gone = (deleted = false) => {
      run.status = { waiting: false, removed: true, ...(deleted ? { deleted } : {}) };
      run.watch?.unsub();
      run.watch = undefined;
      run.requests?.unsub();
      run.requests = undefined;
    };
    let board: KanbanBoard | null;
    try {
      board = await this.openBoard(projectId, project.shared);
    } catch (e) {
      if (e instanceof RemovedError) return inOrg ? this.botGone(projectId) : gone();
      if (e instanceof DeletedError) return gone(true);
      throw e;
    }
    // A relay that can't be reached answers "nothing", which mustn't look like being removed.
    if (!board || board.team!.lastChange < state.lastChange)
      throw new Error("The shared project can't be reached right now.");

    const computer = await this.signer(projectId).getPublicKey();
    if (!board.team!.computers.some((c) => c.pubkey === computer && c.person === me.pubkey)) {
      if (!inOrg) return gone();
      run.missing = (run.missing ?? 0) + 1;
      if (run.missing >= MISSING) return this.botGone(projectId);
      run.again = true;
      throw new Error("Your bot isn't among the organization's members right now.");
    }
    run.missing = 0;

    // Who to listen to, and under which keys, comes from the board.
    const { lastChange, computers, keys } = board.team!;
    const watched = [
      lastChange,
      keys.length,
      ...board.admins,
      ...board.participants,
      ...computers.map((c) => c.pubkey),
    ].join();
    if (!run.watch || rewatch || run.watched !== watched) {
      run.watched = watched;
      run.watch?.unsub();
      run.watch = sdk.watchTeam(board, () => this.soon(projectId));
    }
    // In an organization people ask by tagging the bot.
    if (!inOrg && (!run.requests || rewatch)) {
      run.requests?.unsub();
      run.requests = run.relays.subscribe(
        this.deps.relays,
        [{ kinds: [RUN_KIND], "#p": [computer] }],
        { onEvent: (event: Event) => this.onRunEvent?.(projectId, event) },
      );
    }
    run.board = board;

    // Whoever left isn't on it, but what they wrote is.
    const read = async () => {
      if (inOrg) return readBoard(sdk, board);
      const on = await withLeavers(sdk, board);
      const [c, said] = await Promise.all([sdk.fetchCards(on), sdk.fetchComments(on)]);
      return { all: on, cards: c, comments: said };
    };
    const { all, cards, comments } = await read();
    // Nor may what somebody saved while they were out of the organization come along with a change.
    const writer = inOrg ? await withoutLate(sdk, board) : sdk;
    const there = new Map(readRemote(all, cards, comments).map((r) => [r.id, r]));
    const raw = new Map(cards.map((c) => [c.id, c]));

    if (boards.replaceColumns(projectId, columnsOn(board))) this.deps.changed(projectId);
    const ranked = withRanks(boards.get(projectId).cards);
    boards.replace(projectId, ranked);
    const before = ranked;

    const refused = new Map<string, string>();
    const writes: { card: string; title: string; write: () => Promise<unknown> }[] = [];
    // Comments wait for the cards: those are what others look for first.
    const later: typeof writes = [];
    for (const card of before) {
      const agreed = state.agreed[card.id];
      const remote = there.get(card.id);
      const fields = fieldsOf(card);
      const { id, title } = card;
      if (!agreed && !remote) {
        const agent = card.author?.agent;
        const { extraTags, ...draft } = draftOf(fields, FIELDS, card, me);
        writes.push({
          card: id,
          title,
          write: () =>
            sdk.createCard(board, {
              ...draft,
              title,
              id,
              extraTags: [
                ...extraTags.filter((t) => t.length > 1),
                ["karm-created", card.createdAt],
                ...(agent ? [["karm-author", agent]] : []),
              ],
            }),
        });
      } else if (remote && !remote.removed) {
        const changed = changedFields(fields, agreed?.fields ?? remote.fields, remote.fields);
        if (changed.length > 0)
          writes.push({
            card: id,
            title,
            write: () => writer.updateCard(board, raw.get(id)!, draftOf(fields, changed, card, me)),
          });
      } else continue; // removed there, or this relay doesn't have it just now

      const known = new Set([
        ...(agreed?.comments ?? []),
        ...(remote?.comments ?? []).map((c) => c.id),
      ]);
      for (const c of card.comments) {
        // Only what was written here: other people's came from the board.
        if (known.has(c.id) || (c.account && c.account.pubkey !== me.pubkey)) continue;
        later.push({
          card: id,
          title,
          write: () =>
            sdk.createComment(board, id, {
              id: c.id,
              content: c.text,
              extraTags: commentTags(c, me),
            }),
        });
      }
    }
    const here = new Set(before.map((c) => c.id));
    // A bot deletes no cards: one that's only gone here comes back.
    for (const id of inOrg ? [] : Object.keys(state.agreed)) {
      const remote = raw.get(id);
      if (!here.has(id) && remote && !remote.binned)
        writes.push({ card: id, title: remote.title, write: () => sdk.binCard(board, remote) });
    }
    writes.push(...later);

    const total = writes.length;
    const notCreated = new Set<string>();
    let told = 0;
    for (const [done, { card, title, write }] of writes.entries()) {
      if (total >= WORTH_COUNTING && Date.now() - told >= TELL_MS) {
        told = Date.now();
        run.status = { ...run.status, waiting: true, progress: { done, total } };
        this.tell(projectId, run);
      }
      // Its comments go next time, with the card.
      if (notCreated.has(card)) continue;
      if ((done + 1) % PER_SECOND === 0) await new Promise((r) => setTimeout(r, 1000));
      try {
        await write();
      } catch (e) {
        if (!state.agreed[card] && !there.has(card)) notCreated.add(card);
        refused.set(
          card,
          /too large/.test((e as Error).message)
            ? `"${title}" is too long to share.`
            : `"${title}" couldn't be sent.`,
        );
        this.deps.log?.(`shared project ${projectId}: ${(e as Error).message}`);
      }
    }

    // Read again after writing: what's on the board now is what both sides agree on.
    const { cards: cardsNow, comments: commentsNow } = total ? await read() : { cards, comments };
    const now = readRemote(all, cardsNow, commentsNow);
    const next = applyRemote(boards.get(projectId).cards, before, now, me);
    if (JSON.stringify(next) !== JSON.stringify(boards.get(projectId).cards)) {
      boards.replace(projectId, next);
      this.deps.changed(projectId);
    }
    const agreed = { ...state.agreed };
    for (const r of now) {
      if (r.removed) delete agreed[r.id];
      else agreed[r.id] = { fields: r.fields, comments: r.comments.map((c) => c.id) };
    }
    // Left or deleted meanwhile: its file must stay gone.
    if (this.running.get(projectId) !== run) return;
    this.save(projectId, {
      ...this.state(projectId),
      agreed,
      lastChange: board.team!.lastChange,
    });
    if (inOrg)
      this.onBotRead?.(projectId, {
        board,
        comments: commentsNow,
        bot: computer,
        person: me.pubkey,
      });
    void this.fill(projectId, run, all).catch((e: Error) =>
      this.deps.log?.(`shared project ${projectId}: ${e.message}`),
    );
    const waiting = this.unsent(projectId);
    run.refused = refused;
    run.status = {
      waiting,
      ...(refused.size ? { problem: [...new Set(refused.values())].slice(0, 3).join(" ") } : {}),
    };
    // Something changed here meanwhile. What failed waits for the next change or poll.
    if (waiting && !refused.size) run.again = true;
  }

  /**
   * Changes only go to the relays in use when they're made. Give ones that came
   * later what was on the board before, so it doesn't depend on the old ones.
   */
  private async fill(projectId: string, run: Running, board: KanbanBoard): Promise<void> {
    // Cards are no use to a relay without the organization they're in.
    if (this.botPlace(projectId)) return;
    const filled = this.state(projectId).filled ?? [];
    if (this.deps.relays.every((url) => filled.includes(url))) return;
    if (run.filledAt && Date.now() - run.filledAt < FILL_AGAIN_MS) return;
    run.filledAt = Date.now();
    const pointers = board.team!.keys.map((key) => boardPointer(board, key));
    const authors = [
      board.pubkey,
      ...board.admins,
      ...board.participants,
      ...board.team!.computers.map((c) => c.pubkey),
    ];
    const copies = await run.relays.compare([
      { kinds: [KANBAN_KINDS.privateBoard], authors: [board.pubkey], "#d": [board.id] },
      { kinds: [KANBAN_KINDS.privateCard, KANBAN_KINDS.privateComment], authors, "#b": pointers },
      { kinds: [KANBAN_KINDS.teamChange], "#b": pointers },
    ]);
    const relays = copies.relays.filter((r: RelayCopy) => r.missing && !filled.includes(r.url));
    const problems = await run.relays.resend({ ...copies, relays });
    const done = relays
      .map((r: RelayCopy) => r.url)
      .filter((url: string) => !problems.has(url) || isFinal(problems.get(url)!));
    if (!done.length || this.running.get(projectId) !== run) return;
    this.save(projectId, { ...this.state(projectId), filled: [...filled, ...done] });
  }

  /** Is there anything here the others don't have yet? */
  private unsent(projectId: string): boolean {
    const { agreed } = this.state(projectId);
    const ids = new Set(this.deps.boards.get(projectId).cards.map((c) => c.id));
    return Object.keys(agreed).some((id) => !ids.has(id)) || this.unsentCards(projectId).length > 0;
  }

  /** Cards with something on them that wasn't read back from a relay yet. */
  private unsentCards(projectId: string): string[] {
    const { agreed } = this.state(projectId);
    const me = this.deps.projects.accountOf(projectId);
    return this.deps.boards
      .get(projectId)
      .cards.filter((card) => {
        const a = agreed[card.id];
        if (!a) return true;
        const fields = fieldsOf(card);
        const known = new Set(a.comments);
        return (
          changedFields(fields, a.fields, a.fields).length > 0 ||
          card.comments.some(
            (c) => !known.has(c.id) && (!c.account || c.account.pubkey === me?.pubkey),
          )
        );
      })
      .map((c) => c.id);
  }

  /**
   * The cards of a shared project that aren't, or not wholly, on a relay yet.
   * Undefined if it isn't shared: then there's nothing to say about any card.
   */
  unpublished(projectId: string): Record<string, Unpublished> | undefined {
    if (this.viaApp(projectId))
      return this.orgs.status(projectId).removed
        ? undefined
        : Object.fromEntries(
            this.orgs
              .waiting(projectId)
              .map((id): [string, Unpublished] => [id, { state: "waiting" }]),
          );
    const run = this.running.get(projectId);
    if (!this.deps.projects.find(projectId).shared || run?.status.removed) return undefined;
    return Object.fromEntries(
      this.unsentCards(projectId).map((id): [string, Unpublished] => {
        const problem = run?.refused.get(id);
        return [id, problem ? { state: "failed", problem } : { state: "waiting" }];
      }),
    );
  }

  private run(projectId: string): Running {
    let run = this.running.get(projectId);
    if (!run) {
      const { relays: urls } = this.deps;
      const relays = new SharedRelays({
        relays: urls,
        copied: [KANBAN_KINDS.teamChange],
        main: mainRelays(urls),
      });
      const sdk = new KanbanSDK({ signer: this.signer(projectId), runtime: relays, relays: urls });
      run = { sdk, relays, again: false, refused: new Map(), status: { waiting: true } };
      this.running.set(projectId, run);
    }
    return run;
  }

  private close(projectId: string): void {
    const run = this.running.get(projectId);
    if (!run) return;
    clearTimeout(run.timer);
    run.watch?.unsub();
    run.requests?.unsub();
    run.relays.dispose();
    this.running.delete(projectId);
  }

  /** This computer's key for a project: a new one each, so relays can't link them. */
  signer(projectId: string): LocalSigner {
    if (this.viaApp(projectId)) throw new Error("This computer has no key in an organization.");
    const place = this.botPlace(projectId);
    if (place) return this.bots.signer(place[0]);
    const decoded = nip19.decode(this.state(projectId).secret);
    if (decoded.type !== "nsec") throw new Error("This project's key is damaged.");
    return new LocalSigner(decoded.data);
  }

  private state(projectId: string): State {
    const file = this.file(projectId);
    if (existsSync(file)) return JSON.parse(readFileSync(file, "utf8")) as State;
    const state: State = {
      secret: nip19.nsecEncode(new LocalSigner().getSecretKey()),
      agreed: {},
      lastChange: 0,
    };
    this.save(projectId, state);
    return state;
  }

  private save(projectId: string, state: State): void {
    mkdirSync(this.deps.dir, { recursive: true, mode: 0o700 });
    const file = this.file(projectId);
    writeFileSync(`${file}.tmp`, JSON.stringify(state) + "\n", { mode: 0o600 });
    renameSync(`${file}.tmp`, file);
  }

  private file(projectId: string): string {
    if (!/^[\w-]+$/.test(projectId)) throw new Error("That project no longer exists.");
    return join(this.deps.dir, `${projectId}.json`);
  }
}
