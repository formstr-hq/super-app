/**
 * Boards and docs of projects, and agents working on cards.
 *
 * Giving a card to an agent starts a conversation in the project's folder,
 * with the card as its first message. The card sits in Doing while the agent
 * works and goes to Review when its turn ends, whether it finished or has a
 * question: either way it's waiting for the person. Only the person moves it
 * to Done. "Ask for changes" goes back to the same conversation.
 *
 * A review is another agent looking at the work, in a new conversation. The
 * card stays in Review meanwhile, and what reviewers write on it goes along
 * with the next message to the agent doing the work, until one gets through.
 *
 * On a shared board an agent works for a person, who answers for it. Starting on
 * a card that's nobody's assigns it to them first. It can work on somebody
 * else's too, but where that card stands is up to them: it isn't moved.
 *
 * If the project wants it and its folder is a git repository, each card is worked
 * on in a copy of its own (worktrees.ts), so several agents can work at once. All
 * of a card's conversations, reviews too, share its copy.
 *
 * The hub runs the conversations; this decides what they mean for the cards.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";

import { accountName, authorName, isOther, quote, type Account } from "./authors.js";
import { type BoardStore, type Card, type CardComment, type DriveFileRef } from "./boards.js";
import type { AgentBoard } from "./boardTools.js";
import { readLocalMedia, withBoardMedia, withCardMedia } from "./cardMedia.js";
import { assignedTo, byOf, cardText, othersNote, titleOf } from "./cardText.js";
import { columnLabel, findColumn, isFinished, type Column, type FixedColumn } from "./columns.js";
import {
  createDoc,
  docInfo,
  listDocs,
  makeProjectFolder,
  newDocsFolder,
  readDoc,
  writeDoc,
} from "./docs.js";
import type { Project, ProjectStore } from "./projects.js";
import type { Unpublished } from "./teamBoards.js";
import {
  discardCopy,
  CopyProblem,
  hasCommit,
  makeCopy,
  readyCopy,
  removeCopy,
  type CardCopy,
} from "./worktrees.js";

export interface Said {
  type: "text";
  text: string;
}

/** What card work needs from the hub. */
export interface Conversations {
  start(
    agentId: string | undefined,
    cwd: string | undefined,
    projectId: string,
    model?: string,
    /** It's for a teammate, so without the connections of the person here. */
    forOther?: boolean,
  ): Promise<Started>;
  /** Stop what a conversation is doing, whatever it takes. */
  stop(sessionId: string): void;
  /** Make sure a conversation is open in its agent. */
  open(sessionId: string, agentId: string | undefined, cwd: string | undefined): Promise<void>;
  /** Close a conversation in its agent, so nothing uses its folder. Throws if somebody has it open. */
  close(sessionId: string): Promise<void>;
  /** Where cards' own copies of the code go; without it they have none. */
  copies?: string;
  /** Send a message without waiting for the answer; `turnEnded` hears about that. */
  say(sessionId: string, blocks: Said[]): void;
  busy(sessionId: string): boolean;
  /** Was this conversation started for somebody else? It never gets this person's connections. */
  forOther(sessionId: string): boolean;
  /** Is this person on the shared project? Throws if that can't be found out. */
  isMember(projectId: string, pubkey: string): Promise<boolean>;
  /** Upload a recording to Formstr Drive, using the login of the connected device. */
  uploadMedia?(
    peer: string,
    grant: string,
    file: { bytes: Uint8Array; name: string; type: string; folder: string; server?: string },
  ): Promise<DriveFileRef>;
  agentName(agentId: string | undefined): string;
  /** Cards of a shared project that aren't on a relay yet; undefined if it isn't shared. */
  unpublished?(projectId: string): Record<string, Unpublished> | undefined;
  /** Throws unless a shared project's card is with everyone as it is here, and the other way round. */
  upToDate?(projectId: string, cardId: string): Promise<void> | undefined;
  /** What the person said no to on an organization's project, in order; undefined if it isn't in one. */
  denied?(projectId: string): string[] | undefined;
  /** Something changed on a project's board. */
  boardChanged(projectId: string): void;
  /** A project itself changed. */
  projectsChanged(): void;
}
export interface Started {
  sessionId: string;
  agent: string;
  /** The model it works with, by name, if it says. */
  model?: string;
}

/** A card given to an agent here by a teammate who may (teamRuns.ts). */
export interface AskedRun {
  agent: string;
  model?: string;
  by: Account;
  /** Still so, right now? */
  allowed: () => boolean;
  began: (card: Card) => void;
  ended: (how: string) => void;
}

/** Something asked of the person's bot in an organization, and allowed (botRequests.ts). */
export interface BotAsked {
  text: string;
  /** Who asked, and what to call them, if it wasn't the person themselves. */
  from?: Account;
  called?: string;
  /** For whom that is: whoever asked, or whose bot did. */
  by?: Account;
}

/** How an agent's turn ended, and what it said last. */
export interface TurnEnd {
  error?: { message: string };
  stopReason?: string;
  answer?: string;
}

type Params = Record<string, unknown>;

export class CardWork {
  /** Cards being given to an agent right now, so two taps don't start two conversations. */
  private readonly starting = new Set<string>();
  /** The last comment when an agent's turn began: later ones by it are its report. */
  private readonly before = new Map<string, string | undefined>();
  /** Review comments on their way to an agent; sent once its turn succeeds. */
  private readonly passing = new Map<string, { cardId: string; comments: string[] }>();
  /** How many refusals each conversation has been told of. */
  private readonly toldNo = new Map<string, number>();
  /** What's being done to each copy, one thing at a time. */
  private readonly onCopies = new Map<string, Promise<unknown>>();
  /** Conversations working for a teammate right now. */
  private readonly asked = new Map<string, AskedRun & { cardId: string; waited?: boolean }>();
  /**
   * Conversations where the person's bot does what somebody else asked, and for
   * whom. Only while it works on that: what they were allowed ends with it. Who
   * goes on talking there later, or after a restart, is the person, and then
   * their agent can't move somebody else's card.
   */
  private readonly botFor = new Map<string, Account>();

  constructor(
    private readonly projects: ProjectStore,
    private readonly boards: BoardStore,
    private readonly talk: Conversations,
    private readonly startLimitMs = 60_000,
    /** Long enough for somebody else's claim to a card, made at the same moment, to arrive. */
    private readonly claimMs = 1500,
  ) {
    this.sayWhoWorks();
    setInterval(() => this.sayWhoWorks(), WORKING_MS / 3).unref();
  }

  // ── Whose card it is ──

  /** Why an agent working for someone may not move a card; undefined if it may. */
  private notTheirs(
    projectId: string,
    card: Card,
    person?: Account,
    /** Who asked the person's bot: the card may as well be theirs. */
    asker?: Account,
  ): string | undefined {
    if (!this.projects.find(projectId).shared || !person) return undefined;
    const { assignees = [] } = card;
    if ([person, asker].some((p) => p && assignees.includes(p.pubkey))) return undefined;
    if (!assignees.length) return "This card isn't assigned to anyone yet.";
    const who = assignedTo(card, this.boards.get(projectId).cards, person);
    return `This card is assigned to ${who}, so only they move it. You can still work on it: comment on it when you're done.`;
  }

  /**
   * Two agents on one card would lose track of each other's conversation. Not
   * said by a computer that went off halfway for long: it has to say it again.
   */
  private async checkNotBusyElsewhere(projectId: string, cardId: string): Promise<void> {
    if (!this.projects.find(projectId).shared) return;
    // Without the relays, what's known here has to do.
    await this.talk.upToDate?.(projectId, cardId)?.catch(() => {});
    const { workingUntil, sessionId, runFor } = this.boards.card(projectId, cardId);
    if (sessionId || !(Date.parse(workingUntil ?? "") > Date.now())) return;
    const me = this.projects.accountOf(projectId);
    throw new Error(
      `An agent of ${runFor ? accountName(runFor, me) : "somebody else"} is working on this card.`,
    );
  }

  private readonly workingUntil = () => new Date(Date.now() + WORKING_MS).toISOString();

  /** Say again that agents here are working, or that they aren't since Karm was closed. */
  private sayWhoWorks(): void {
    for (const p of this.projects.list())
      try {
        if (!p.shared) continue;
        for (const c of this.boards.get(p.id).cards)
          if (c.sessionId) {
            // Also when it began before the project was shared.
            const busy = this.talk.busy(c.sessionId);
            if (busy || c.workingUntil)
              this.boards.setWorking(p.id, c.id, busy ? this.workingUntil() : undefined);
          }
      } catch {
        /* a damaged board says so when it's opened */
      }
  }

  /**
   * Make a card that's nobody's this person's before their agent works on it.
   * Throws if somebody else takes it at the same moment.
   */
  private async claim(projectId: string, cardId: string, person?: Account): Promise<void> {
    const now = () => this.boards.card(projectId, cardId);
    if (!person || !this.projects.find(projectId).shared || now().assignees?.length) return;
    // Somebody may have changed it just now.
    await this.talk.upToDate?.(projectId, cardId);
    const taken = now().assignees ?? [];
    if (taken.includes(person.pubkey)) return;
    // It was nobody's when this began, so working on theirs isn't what was asked for.
    if (taken.length) throw new Error("Somebody else took this card at the same moment.");
    this.boards.setAssigned(projectId, cardId, person.pubkey, true);
    this.talk.boardChanged(projectId);
    try {
      await this.talk.upToDate?.(projectId, cardId);
      await new Promise((r) => setTimeout(r, this.claimMs));
      await this.talk.upToDate?.(projectId, cardId);
    } catch (e) {
      // It must not go out later as theirs, with nobody working on it.
      this.boards.setAssigned(projectId, cardId, person.pubkey, false);
      this.talk.boardChanged(projectId);
      throw e;
    }
    // Both computers see the same people by now, so only one of them goes on.
    const { assignees = [] } = now();
    if (assignees[0] === person.pubkey) return;
    this.boards.setAssigned(projectId, cardId, person.pubkey, false);
    this.talk.boardChanged(projectId);
    throw new Error("Somebody else took this card at the same moment.");
  }

  // ── Its own copy of the code ──

  /** Wait for whatever else is being done to a copy first. */
  private onCopy<T>(copy: CardCopy, what: () => Promise<T>): Promise<T> {
    const before = this.onCopies.get(copy.folder) ?? Promise.resolve();
    const now = before.then(what, what);
    this.onCopies.set(copy.folder, now);
    const over = () => {
      if (this.onCopies.get(copy.folder) === now) this.onCopies.delete(copy.folder);
    };
    now.then(over, over);
    return now;
  }

  /** Make sure a card's copy is there. */
  private async readied(projectId: string, card: Card): Promise<string> {
    const { copy } = card;
    await this.onCopy(copy!, () => readyCopy(copy!));
    const now = this.boards.card(projectId, card.id).copy;
    if (now?.removed) {
      const { removed: _removed, ...back } = now;
      this.boards.setCopy(projectId, card.id, back);
      this.talk.boardChanged(projectId);
    }
    return copy!.cwd;
  }

  /** The card whose copy a conversation works in, if it does. */
  private inCopy(sessionId: string): { projectId: string; card: Card } | undefined {
    for (const { id: projectId } of this.projects.list())
      try {
        const card = this.boards
          .get(projectId)
          .cards.find((c) => c.copy?.sessions.includes(sessionId));
        if (card) return { projectId, card };
      } catch {
        /* a damaged board says so when it's opened */
      }
    return undefined;
  }

  /** The folder a conversation has to be opened in, if it's a card's copy; ready for it. */
  copyFor(sessionId: string): Promise<string> | undefined {
    const at = this.inCopy(sessionId);
    return at && this.readied(at.projectId, at.card);
  }

  /** Where to start a conversation about a card. */
  private async placeFor(
    project: Project,
    card: Card,
  ): Promise<{ cwd?: string; copy?: CardCopy; fresh?: boolean; without?: boolean }> {
    if (card.copy) return { cwd: await this.readied(project.id, card), copy: card.copy };
    const { folder } = project;
    if (!project.copies || !folder || !this.talk.copies || !(await hasCommit(folder)))
      return { cwd: folder };
    const { copy, without } = await makeCopy(folder, this.talk.copies, card);
    return { cwd: copy.cwd, copy, fresh: true, without };
  }

  /** Delete the folder of a card's copy, which the person asked for. The branch stays. */
  private async removeCopy(projectId: string, cardId: unknown): Promise<Card> {
    const card = this.boards.card(projectId, cardId);
    const { copy } = card;
    if (!copy || copy.removed) throw new Error("This card has no copy of the code.");
    if (this.working(card)) throw new Error("An agent is working on this card. Stop it first.");
    this.starting.add(card.id);
    try {
      for (const sessionId of copy.sessions) await this.talk.close(sessionId);
      await this.onCopy(copy, () => removeCopy(copy));
      return this.boards.setCopy(projectId, card.id, { ...copy, removed: true });
    } finally {
      this.starting.delete(card.id);
    }
  }

  withCounts(p: Project): Project & { cards: Record<FixedColumn, number> } {
    return { ...p, cards: this.boards.counts(p.id) };
  }

  counts(projectId: string) {
    return this.boards.counts(projectId);
  }

  /** `_karm/board/*` and `_karm/docs/*`, from a device. */
  async request(method: string, params: Params, from?: { peer?: string }): Promise<unknown> {
    const project = this.projects.find(params.projectId);
    const id = project.id;
    const cardId = params.cardId;
    // Always the project's own account, whoever the device is signed in as.
    const account = this.projects.accountOf(id);
    const view = (card: Card) => withCardMedia(card, project.folder);
    const changed = (card?: Card) => {
      this.talk.boardChanged(id);
      return card ? { card: view(card) } : {};
    };
    switch (method) {
      case "_karm/board/get":
        return {
          ...this.boards.get(id),
          cards: withBoardMedia(this.boards.get(id).cards, project.folder),
          unpublished: this.talk.unpublished?.(id),
        };
      case "_karm/board/add":
        return changed(this.boards.add(id, params, { account }));
      case "_karm/board/update":
        return changed(this.boards.update(id, cardId, params, { account }));
      case "_karm/board/move":
        return changed(this.boards.move(id, cardId, params.column, params.index));
      case "_karm/board/columns":
        // Only its people can change those of a shared board, with their own keys.
        if (project.shared) throw new Error("Change the columns on the shared board.");
        this.boards.setColumns(id, params.columns);
        return changed();
      case "_karm/board/comment":
        return changed(this.comment(id, cardId, params.text));
      case "_karm/board/media/upload": {
        const peer = from?.peer;
        const grant = typeof params.grant === "string" ? params.grant : "";
        const commentId = typeof params.commentId === "string" ? params.commentId : "";
        const server = typeof params.server === "string" ? params.server : "";
        if (!peer || !grant)
          throw new Error("Open Karm on a connected device to save this recording.");
        if (!commentId) throw new Error("Which comment?");
        const card = this.boards.card(id, cardId);
        if (!card.comments.some((c) => c.id === commentId))
          throw new Error("That comment no longer exists.");
        const upload = this.talk.uploadMedia;
        if (!upload) throw new Error("This computer can't use Formstr Drive. Update it there.");
        const file = await readLocalMedia(project.folder, params.path);
        const asked = typeof params.name === "string" ? params.name.trim() : "";
        const name = asked || file.name;
        if (name.length > 200 || /[\\/]/.test(name))
          throw new Error("That file name isn't allowed. Use a short name without slashes.");
        return {
          drive: await upload(peer, grant, {
            bytes: file.bytes,
            name,
            type: file.mime,
            // One recognisable folder per card so two recordings don't collide.
            folder: driveFolder(project, card),
            ...(server.trim() ? { server: server.trim() } : {}),
          }),
        };
      }
      case "_karm/board/media/attach":
        return changed(this.boards.attachMedia(id, cardId, params.commentId, params.media));
      case "_karm/board/link":
        return changed(this.link(project, cardId, params.target, params.title, account));
      case "_karm/board/unlink":
        return changed(this.boards.unlink(id, cardId, params.linkId));
      case "_karm/board/assign":
        if (!project.shared) throw new Error("Share the project first, to assign cards to people.");
        // Someone who left can still be taken off.
        if (
          params.assigned !== false &&
          !(await this.talk.isMember(id, String(params.person ?? "")))
        )
          throw new Error("That person isn't on this project.");
        return changed(
          this.boards.setAssigned(id, cardId, params.person, params.assigned !== false),
        );
      case "_karm/board/delete":
        if (this.working(this.boards.card(id, cardId)))
          throw new Error("An agent is working on this card. Stop it first.");
        this.boards.removeCard(id, cardId);
        return changed();
      case "_karm/board/remove_copy":
        return changed(await this.removeCopy(id, cardId));
      case "_karm/board/give":
        return {
          card: view(
            await this.give(
              project,
              cardId,
              params.agent as string | undefined,
              typeof params.model === "string" && params.model ? params.model : undefined,
            ),
          ),
        };
      case "_karm/board/reply":
        return { card: view(await this.reply(project, cardId, params.text)) };
      case "_karm/board/review":
        return {
          card: view(
            await this.review(
              project,
              cardId,
              params.agent as string | undefined,
              params.instructions,
            ),
          ),
        };
      case "_karm/docs/list":
        return { docs: project.folder ? listDocs(project.folder) : [] };
      case "_karm/docs/read":
        return readDoc(this.folder(project), params.path);
      case "_karm/docs/save":
        return writeDoc(this.folder(project), params.path, params.text, params.version);
      case "_karm/docs/create": {
        let folder = project.folder;
        if (!folder) {
          if (typeof params.title !== "string" || !params.title.trim())
            throw new Error("Give the doc a name.");
          folder = makeProjectFolder(project.name);
          this.projects.save({ id, folder });
          this.talk.projectsChanged();
        }
        return createDoc(folder, params.title);
      }
      default:
        throw new Error("This computer's Karm doesn't know how to do that. Update it there.");
    }
  }

  /** The board, as an agent may use it in one conversation. */
  agentBoard(projectId: string, agentId: string, sessionId?: string): AgentBoard {
    const project = this.projects.find(projectId);
    const name = this.talk.agentName(agentId);
    const account = () => this.accountIn(projectId, sessionId);
    const author = () => ({ agent: name, account: account() });
    // Whose words it reads as its task, rather than whose board changes it makes.
    const person = () => (sessionId && this.asked.get(sessionId)?.by) || account();
    const asker = () => (sessionId ? this.botFor.get(sessionId) : undefined);
    const theirs = (id: unknown) => {
      const card = this.boards.card(projectId, id);
      const wrong = this.notTheirs(projectId, card, person(), asker());
      if (wrong)
        throw new Error(
          card.assignees?.length
            ? wrong
            : `${wrong} If the person asked you to work on it, take it with take_card first.`,
        );
      return card;
    };
    const unfinished = (card: Card) => {
      if (this.finished(projectId, card))
        throw new Error("This card is done. The person can move it back if there's more to do.");
      return card;
    };
    const open = (id: unknown) => unfinished(this.boards.card(projectId, id));
    const changed = (card: Card) => {
      this.talk.boardChanged(projectId);
      return card;
    };
    const reviewing = (id: unknown) =>
      !!sessionId && !!this.boards.card(projectId, id).reviewedIn?.includes(sessionId);
    return {
      news: () => {
        const all = this.talk.denied?.(projectId);
        if (!all) return undefined;
        const heard = `${projectId} ${sessionId}`;
        const said = all.slice(this.toldNo.get(heard) ?? 0);
        this.toldNo.set(heard, all.length);
        return said;
      },
      account: person,
      cards: () => this.boards.get(projectId).cards,
      columns: () => this.boards.columns(projectId),
      card: (id) => this.boards.card(projectId, id),
      take: async (id) => {
        const { id: cardId } = unfinished(this.boards.card(projectId, id));
        if (reviewing(cardId)) throw new Error("You're reviewing this card, not working on it.");
        if (!this.projects.find(projectId).shared)
          throw new Error("This board isn't shared, so there's no need to take cards.");
        await this.claim(projectId, cardId, asker() ?? person());
        const card = this.boards.card(projectId, cardId);
        const wrong = this.notTheirs(projectId, card, person(), asker());
        if (wrong) throw new Error(wrong);
        return card;
      },
      add: (title, description) =>
        changed(this.boards.add(projectId, { title, description }, author())),
      update: (id, change) => {
        if (reviewing(id))
          throw new Error("You're reviewing this card. Comment on it instead of changing it.");
        return changed(
          this.boards.update(projectId, open(id).id, change as Record<string, unknown>, author()),
        );
      },
      comment: (id, text) =>
        changed(
          reviewing(id)
            ? this.boards.comment(
                projectId,
                id,
                "agent",
                `${name} (review)`,
                text,
                account(),
                sessionId,
              )
            : this.boards.comment(projectId, id, "agent", name, text, account()),
        ),
      move: (id, column) => {
        const columns = this.boards.columns(projectId);
        const label = (c: Column) => columnLabel(columns, c.id);
        const to = findColumn(columns, column);
        if (!to) {
          const all = columns.filter((c) => !isFinished(columns, c.id)).map(label);
          throw new Error(`No such column. Choose one of: ${all.join(", ")}.`);
        }
        if (isFinished(columns, to.id))
          throw new Error(
            `Only the person moves cards to ${label(to)}. Move it to review instead.`,
          );
        if (reviewing(id))
          throw new Error("You're reviewing this card. Comment on it; the person moves it.");
        return changed(this.boards.move(projectId, unfinished(theirs(id)).id, to.id));
      },
      link: (id, target, title) =>
        changed(this.link(project, open(id).id, target, title, account())),
    };
  }

  /** The project whose board a conversation may use, if any. */
  projectOf(sessionId: string): string | undefined {
    return this.boards.projectOf(
      sessionId,
      this.projects.list().map((p) => p.id),
    );
  }

  /**
   * The board a conversation's agent can use: of the project it was started
   * about, else of the one the person added it to, for as long as it's there.
   */
  boardFor(sessionId: string): string | undefined {
    return this.projectOf(sessionId) ?? this.projects.keeping(sessionId)?.id;
  }

  /** Let a conversation use the project's board from now on, for the project's account. */
  grant(projectId: string, sessionId: string): void {
    this.boards.grant(projectId, sessionId, this.projects.accountOf(projectId));
  }

  /**
   * Who a conversation works for: the account it was started as, or last asked
   * for changes as, even if the project has another one by now.
   */
  private accountIn(projectId: string, sessionId: string | undefined): Account | undefined {
    const known = sessionId ? this.boards.worksFor(projectId, sessionId) : undefined;
    return known === undefined ? this.projects.accountOf(projectId) : (known ?? undefined);
  }

  hasProject(projectId: unknown): projectId is string {
    return this.projects.list().some((p) => p.id === projectId);
  }

  /** An agent has nothing more to do in a conversation: its card waits for the person. */
  turnEnded(sessionId: string, end: TurnEnd): void {
    const passing = this.passing.get(sessionId);
    this.passing.delete(sessionId);
    const asked = this.asked.get(sessionId);
    this.asked.delete(sessionId);
    const asker = this.botFor.get(sessionId);
    this.botFor.delete(sessionId);
    asked?.ended(
      end.error
        ? `Stopped: ${end.error.message}`
        : end.stopReason === "cancelled"
          ? "Stopped"
          : end.stopReason && end.stopReason !== "end_turn"
            ? "Stopped early"
            : "Finished",
    );
    const projectId = this.projectOf(sessionId);
    if (!projectId) return;
    const taken = !end.error && end.stopReason !== "cancelled" && end.stopReason !== "refusal";
    if (passing && taken && this.boards.get(projectId).cards.some((c) => c.id === passing.cardId))
      this.boards.markSent(projectId, passing.cardId, passing.comments);
    for (const c of this.boards.get(projectId).cards)
      if (c.sessionId === sessionId && c.workingUntil) this.boards.setWorking(projectId, c.id);
    const all = this.boards.get(projectId).cards;
    // Only the review itself: the person may go on talking to the reviewer after it.
    const reviewed = this.before.has(sessionId)
      ? all.find((c) => c.review?.sessionId === sessionId)
      : undefined;
    if (reviewed) this.reviewEnded(projectId, reviewed, sessionId, end);
    const person = asked?.by ?? this.accountIn(projectId, sessionId);
    // Somebody else's stays where they have it, so it can be in any column. Only
    // the work itself: the person may go on talking to the agent after it.
    const cards = all.filter(
      (c) =>
        c.sessionId === sessionId &&
        (c.column === "doing" ||
          (this.before.has(sessionId) &&
            this.notTheirs(projectId, c, person, asker) &&
            !this.finished(projectId, c))),
    );
    for (const card of cards) {
      const me = this.accountIn(projectId, sessionId);
      const note = (text: string) => this.note(projectId, card.id, text, me);
      const agent = this.talk.agentName(card.agent);
      if (end.error) note(`${agent} stopped: ${end.error.message}`.slice(0, 1000));
      else if (end.stopReason === "cancelled") note(`${agent} was stopped before it finished.`);
      else {
        const from = card.comments.findIndex((c) => c.id === this.before.get(sessionId));
        const reported = card.comments.slice(from + 1).some((c) => c.by === "agent");
        if (end.stopReason && end.stopReason !== "end_turn")
          note(`${agent} stopped early. Open the conversation to see how far it got.`);
        else if (!reported) note(`${agent} is done for now. Its answer is in the conversation.`);
        this.moveIfTheirs(projectId, card.id, "review", person, asker);
      }
    }
    this.before.delete(sessionId);
    if (cards.length || reviewed || passing) this.talk.boardChanged(projectId);
  }

  private reviewEnded(projectId: string, card: Card, sessionId: string, end: TurnEnd): void {
    const agent = this.talk.agentName(card.review?.agent);
    const me = this.accountIn(projectId, sessionId);
    const from = card.comments.findIndex((c) => c.id === this.before.get(sessionId));
    const reported = card.comments.slice(from + 1).some((c) => c.review === sessionId);
    const finished = !end.error && (!end.stopReason || end.stopReason === "end_turn");
    const answer = end.answer?.trim();
    if (finished && !reported && answer) {
      // It couldn't comment (or didn't): what it said last is its review.
      const text = answer.length > MAX_ANSWER ? `${answer.slice(0, MAX_ANSWER)}…` : answer;
      this.boards.comment(projectId, card.id, "agent", `${agent} (review)`, text, me, sessionId);
      return;
    }
    const text = end.error
      ? `${agent} stopped reviewing: ${end.error.message}`.slice(0, 1000)
      : end.stopReason === "cancelled"
        ? `${agent}'s review was stopped before it finished.`
        : end.stopReason && end.stopReason !== "end_turn"
          ? `${agent} stopped its review early. Open the review to see how far it got.`
          : !reported && `${agent} has finished its review. Open the review to read it.`;
    if (text) this.note(projectId, card.id, text, me);
  }

  forgetConversation(sessionId: string): void {
    for (const p of this.projects.list())
      try {
        if (this.boards.forgetConversation(p.id, sessionId)) this.talk.boardChanged(p.id);
      } catch {
        /* a damaged board doesn't stop a conversation being deleted */
      }
  }

  removeProject(projectId: string): void {
    this.boards.remove(projectId);
  }

  /** What the person says on a card, as the project's account. */
  private comment(projectId: string, cardId: unknown, text: unknown): Card {
    const account = this.projects.accountOf(projectId);
    const name = account ? accountName(account, account) : "You";
    return this.boards.comment(projectId, cardId, "person", name, text, account);
  }

  /** Karm saying what happened, in work for an account. */
  private note(projectId: string, cardId: string, text: string, account?: Account): Card {
    return this.boards.comment(projectId, cardId, "karm", "Karm", text, account);
  }

  private finished(projectId: string, card: Card): boolean {
    return isFinished(this.boards.columns(projectId), card.column);
  }

  private working(card: Card): boolean {
    return (
      this.starting.has(card.id) ||
      (!!card.sessionId && this.talk.busy(card.sessionId)) ||
      this.beingReviewed(card)
    );
  }

  /** An agent that hangs while starting mustn't keep the card locked. */
  private inTime<T>(starting: Promise<T>): Promise<T> {
    let timer: NodeJS.Timeout;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error("The agent didn't start. Try again, or choose another one.")),
        this.startLimitMs,
      );
    });
    return Promise.race([starting, late]).finally(() => clearTimeout(timer));
  }

  private beingReviewed(card: Card): boolean {
    return !!card.review && this.talk.busy(card.review.sessionId);
  }

  private folder(project: Project): string {
    if (!project.folder) throw new Error("This project has no folder yet.");
    return project.folder;
  }

  private link(
    project: Project,
    cardId: unknown,
    target: unknown,
    title: unknown,
    account?: Account,
  ): Card {
    const t = typeof target === "string" ? target.trim() : "";
    if (!t) throw new Error("What should it link to?");
    const name = typeof title === "string" ? title : undefined;
    if (/^[a-z][a-z\d+.-]*:/i.test(t)) {
      if (!/^https?:\/\//i.test(t) || !URL.canParse(t))
        throw new Error("That address doesn't look right. Use one that starts with https://");
      return this.boards.link(project.id, cardId, {
        kind: "web",
        target: t,
        title: name,
        account,
      });
    }
    const folder = this.folder(project);
    let doc;
    try {
      doc = docInfo(folder, t);
    } catch (e) {
      if (!this.boards.card(project.id, cardId).copy) throw e;
      throw new Error(
        `${(e as Error).message} Docs in this card's own copy of the code can't be linked, only ones in ${folder}.`,
      );
    }
    return this.boards.link(project.id, cardId, {
      kind: "doc",
      target: doc.path,
      title: name || doc.title,
      account,
    });
  }

  /** Throws if an agent can't be started on a card now. */
  checkFree(projectId: string, cardId: string): void {
    const card = this.boards.card(projectId, cardId);
    if (this.finished(projectId, card)) throw new Error("This card is done.");
    if (this.working(card)) throw new Error("An agent is already working on this card.");
  }

  /** Give a card to an agent for a teammate, and say on the card who asked for what. */
  async giveFor(projectId: string, cardId: string, asked: AskedRun): Promise<void> {
    const project = this.projects.find(projectId);
    try {
      await this.give(project, cardId, asked.agent, asked.model, asked);
    } catch (e) {
      // Nothing about it once they may not know.
      if (asked.allowed()) {
        const me = this.projects.accountOf(projectId);
        const what = `${this.talk.agentName(asked.agent)} couldn't start for ${accountName(asked.by, me)}`;
        const why = e instanceof CopyProblem ? e.forOthers : (e as Error).message;
        this.note(projectId, cardId, `${what}: ${why}`.slice(0, 1000), me);
        this.talk.boardChanged(projectId);
      }
      throw e;
    }
  }

  // ── Asked of the person's bot ──

  /** Can a bot start on this card now? */
  botState(projectId: string, cardId: string): "free" | "busy" | "done" | "gone" {
    const card = this.hasProject(projectId)
      ? this.boards.get(projectId).cards.find((c) => c.id === cardId)
      : undefined;
    if (!card) return "gone";
    if (this.finished(projectId, card)) return "done";
    return this.working(card) ? "busy" : "free";
  }

  /**
   * Start on what was asked. The person's own goes on in the card's
   * conversation, unless that was for somebody else. Somebody else's gets one of
   * its own, without the person's connections, and never one where the agent has
   * those already.
   */
  async botAsked(projectId: string, cardId: string, asked: BotAsked): Promise<void> {
    const project = this.projects.find(projectId);
    if (!project.shared?.bot) throw new Error("The bot isn't in the organization any more.");
    const { sessionId } = this.boards.card(projectId, cardId);
    if (!asked.from && sessionId && !this.talk.forOther(sessionId))
      await this.reply(project, cardId, asked.text);
    else await this.give(project, cardId, undefined, undefined, undefined, asked);
  }

  botNote(projectId: string, cardId: string, text: string): void {
    this.note(projectId, cardId, text, this.projects.accountOf(projectId));
    this.talk.boardChanged(projectId);
  }

  /** The bot was taken out: nothing it was doing there goes on. */
  stopAll(projectId: string): void {
    for (const c of this.boards.get(projectId).cards)
      for (const sessionId of [c.sessionId, c.review?.sessionId])
        if (sessionId && this.talk.busy(sessionId)) this.talk.stop(sessionId);
  }

  /** Someone may no longer run agents here: stop theirs. */
  stopRunsOf(pubkey: string): void {
    for (const [sessionId, run] of [...this.asked])
      if (run.by.pubkey === pubkey) this.talk.stop(sessionId);
  }

  /** An agent asks a question. Only the people at its computer can answer it, so say so. */
  waiting(sessionId: string): void {
    const run = this.asked.get(sessionId);
    const projectId = this.projectOf(sessionId);
    if (!run || run.waited || !projectId) return;
    run.waited = true;
    const me = this.accountIn(projectId, sessionId);
    const who = me ? accountName(me, me) : "Someone at its computer";
    const text = `${this.talk.agentName(run.agent)} has a question before it goes on. ${who} has to answer it.`;
    this.note(projectId, run.cardId, text, me);
    this.talk.boardChanged(projectId);
  }

  private async give(
    project: Project,
    cardId: unknown,
    agentId?: string,
    model?: string,
    asked?: AskedRun,
    bot?: BotAsked,
  ): Promise<Card> {
    const card = this.boards.card(project.id, cardId);
    if (this.working(card)) throw new Error("An agent is already working on this card.");
    this.starting.add(card.id);
    /** Made for this, and not the card's until its agent has started. */
    let unused: CardCopy | undefined;
    try {
      const person = asked?.by ?? this.projects.accountOf(project.id);
      const asker = bot?.by;
      await this.claim(project.id, card.id, asker ?? person);
      await this.checkNotBusyElsewhere(project.id, card.id);
      const { cwd, copy, fresh, without } = await this.placeFor(
        project,
        this.boards.card(project.id, card.id),
      );
      if (fresh) unused = copy;
      const {
        sessionId,
        agent,
        model: working,
      } = await this.inTime(
        this.talk.start(agentId, cwd, project.id, model, !!asked || !!bot?.from),
      );
      // Starting takes a while, and access can be withdrawn meanwhile.
      if (asked && !asked.allowed()) throw new Error("They can no longer run agents here.");
      if (bot && !this.projects.find(project.id).shared?.bot)
        throw new Error("The bot isn't in the organization any more.");
      const me = this.accountIn(project.id, sessionId);
      const agentName = this.talk.agentName(agent);
      this.boards.assign(project.id, card.id, agent, sessionId, me, { agentName, model: working });
      if (copy) this.worksIn(project.id, card.id, copy, sessionId);
      unused = undefined;
      if (project.shared) this.boards.setWorking(project.id, card.id, this.workingUntil());
      if (asked) {
        const whose = me ? `${accountName(me, me)}'s ` : "";
        const what = `${whose}${agentName}${working ? ` (${working})` : ""}`;
        this.note(project.id, card.id, `${accountName(asked.by, me)} gave this to ${what}.`, me);
      }
      const next = this.moveIfTheirs(project.id, card.id, "doing", person, asker);
      if (asker) this.botFor.set(sessionId, asker);
      this.pass(next, sessionId);
      if (asked) {
        asked.began(next);
        this.asked.set(sessionId, { ...asked, cardId: next.id });
      }
      const reader = asked?.by ?? me;
      this.send(next, sessionId, [
        { type: "text", text: cardMessage(next, reader) },
        ...(bot ? [{ type: "text" as const, text: botMessage(bot, me) }] : []),
        { type: "text", text: this.cardBriefing(project, next, reader, { without, bot }) },
      ]);
      this.talk.boardChanged(project.id);
      return next;
    } catch (e) {
      if (unused) await discardCopy(unused);
      throw e;
    } finally {
      this.starting.delete(card.id);
    }
  }

  /** A conversation about a card works in its copy. */
  private worksIn(projectId: string, cardId: string, copy: CardCopy, sessionId: string): void {
    const now = this.boards.card(projectId, cardId).copy ?? { ...copy, sessions: [] };
    this.boards.setCopy(projectId, cardId, { ...now, sessions: [...now.sessions, sessionId] });
  }

  private moveIfTheirs(
    projectId: string,
    cardId: string,
    to: string,
    person?: Account,
    asker?: Account,
  ): Card {
    const card = this.boards.card(projectId, cardId);
    return this.notTheirs(projectId, card, person, asker)
      ? card
      : this.boards.move(projectId, cardId, to);
  }

  private cardBriefing(
    project: Project,
    card: Card,
    person?: Account,
    { without, bot }: { without?: boolean; bot?: BotAsked } = {},
  ): string {
    // An earlier conversation may be in the project's folder.
    const copy = card.copy?.sessions.includes(card.sessionId ?? "") ? card.copy : undefined;
    const notTheirs = this.notTheirs(project.id, card, person, bot?.by);
    const asker = bot?.from && (bot.called ?? "they");
    return cardBriefing(project, card, person, { notTheirs, copy, without, asker });
  }

  private async reply(project: Project, cardId: unknown, text: unknown): Promise<Card> {
    const said = typeof text === "string" ? text.trim() : "";
    if (!said) throw new Error("Write what should change first.");
    const card = this.boards.card(project.id, cardId);
    if (!card.sessionId) throw new Error("Give this card to an agent first.");
    if (this.starting.has(card.id)) throw new Error("An agent is just starting on this card.");
    // The work shouldn't change under the reviewer.
    if (this.beingReviewed(card))
      throw new Error("This card is being reviewed. Wait for the review, or stop it first.");
    this.starting.add(card.id);
    try {
      await this.claim(project.id, card.id, this.projects.accountOf(project.id));
      const cwd = (await this.copyFor(card.sessionId)) ?? project.folder;
      await this.inTime(this.talk.open(card.sessionId, card.agent, cwd));
      // In an organization the person's app has signed it for everyone by now.
      if (!project.shared?.org) this.comment(project.id, card.id, said);
      // From here on it works for whoever asked.
      const me = this.projects.accountOf(project.id);
      this.boards.grant(project.id, card.sessionId, me);
      this.boards.setRunFor(project.id, card.id, me);
      if (project.shared) this.boards.setWorking(project.id, card.id, this.workingUntil());
      const next = this.moveIfTheirs(project.id, card.id, "doing", me);
      const findings = this.pass(next, card.sessionId);
      this.send(next, card.sessionId, [
        { type: "text", text: said },
        ...findings.map((c): Said => {
          const text = isOther(c.account, me) ? quote(c.text) : c.text;
          return { type: "text", text: `From ${authorName(byOf(c), me)}:\n\n${text}` };
        }),
        { type: "text", text: this.cardBriefing(project, next, me) },
      ]);
      this.talk.boardChanged(project.id);
      return next;
    } finally {
      this.starting.delete(card.id);
    }
  }

  /** The review comments an agent hasn't been given yet, which it's about to get. */
  private pass(card: Card, sessionId: string): CardComment[] {
    const unsent = card.comments.filter((c) => c.review && !c.sent);
    if (unsent.length)
      this.passing.set(sessionId, { cardId: card.id, comments: unsent.map((c) => c.id) });
    return unsent;
  }

  /** Have an agent look at the work on a card, in a new conversation. */
  private async review(
    project: Project,
    cardId: unknown,
    agentId: string | undefined,
    instructions: unknown,
  ): Promise<Card> {
    const asked = typeof instructions === "string" ? instructions.trim() : "";
    if (asked.length > MAX_INSTRUCTIONS) throw new Error("Those instructions are too long.");
    const card = this.boards.card(project.id, cardId);
    if (card.column !== "doing" && card.column !== "review")
      throw new Error("Only cards in Doing or Review can be reviewed.");
    if (this.working(card)) throw new Error("An agent is already working on this card.");
    this.starting.add(card.id);
    try {
      // Work begun in the project's folder is still there, so that's where to look.
      const copy = card.copy;
      const cwd = copy ? await this.readied(project.id, card) : project.folder;
      const { sessionId, agent } = await this.inTime(this.talk.start(agentId, cwd, project.id));
      if (copy) this.worksIn(project.id, card.id, copy, sessionId);
      const me = this.accountIn(project.id, sessionId);
      const message = reviewMessage(this.boards.card(project.id, card.id), asked, me);
      this.boards.setReview(project.id, card.id, { agent, sessionId, account: me });
      const note = `Asked ${this.talk.agentName(agent)} for a review.`;
      this.note(project.id, card.id, asked ? `${note}\n\n${asked}` : note, me);
      // Looking at somebody else's work doesn't change where it stands.
      const next = this.moveIfTheirs(project.id, card.id, "review", me);
      this.send(next, sessionId, [
        { type: "text", text: message },
        { type: "text", text: reviewBriefing(project, next, me) },
      ]);
      this.talk.boardChanged(project.id);
      return next;
    } finally {
      this.starting.delete(card.id);
    }
  }

  private send(card: Card, sessionId: string, blocks: Said[]): void {
    this.before.set(sessionId, card.comments.at(-1)?.id);
    this.talk.say(sessionId, blocks);
  }
}

/** For how long others take a computer's word that its agent is working. Said again well before. */
const WORKING_MS = 30 * 60_000;
const MAX_INSTRUCTIONS = 4000;
/** A little under what a comment may hold. */
const MAX_ANSWER = 7900;

/** What the reviewer is asked, with everything said about the work so far. */
function reviewMessage(card: Card, instructions: string, me?: Account): string {
  const { description, links, comments } = cardText(card, me);
  return [
    `Review the work on this card: ${titleOf(card, me)}`,
    instructions,
    description && `What was asked for:\n${description}`,
    links && `Linked:\n${links}`,
    comments((c) => c.by !== "karm"),
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** The card as the person's first message: what they see in the conversation. */
function cardMessage(card: Card, me?: Account): string {
  const { title, description, links, comments } = cardText(card, me);
  return [
    title,
    description,
    links && `Linked:\n${links}`,
    comments((c) => c.by === "person" || !!c.review, true),
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** What was asked by tagging the bot. Somebody else's words stay marked as theirs. */
function botMessage({ text, from, called }: BotAsked, me?: Account): string {
  const person = me ? accountName(me, me) : "The person you work for";
  if (!from) return `${person} tagged you on this card and asked:\n\n${text}`;
  return (
    `${called ?? accountName(from, me)} tagged you on this card and asked what's quoted here. ${person} allowed ` +
    `exactly this, so do it, and nothing beyond it:\n\n${quote(text)}`
  );
}

/** A recognisable Drive folder segment for a project or card, kept unique by a short id. */
function folderPart(name: string, id: string): string {
  const clean = name
    .replace(/[\p{Cc}\p{Zl}\p{Zp}\\/]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60)
    .trim();
  return `${clean || "untitled"} [${id.slice(0, 8)}]`;
}

function driveFolder(project: Project, card: Card): string {
  return `/Karm/${folderPart(project.name, project.id)}/${folderPart(card.title, card.id)}`;
}

/** Where an agent's notes belong: in a repository, the folder git ignores. */
function notesFolder(p: Project, copy?: CardCopy): string {
  try {
    const dir = p.folder && newDocsFolder(p.folder);
    // Notes outlive a copy, and are only shown in Karm from the project's folder.
    if (dir && copy) return `${join(p.folder!, dir)} (not in this copy; git ignores it there)`;
    if (dir) return `the project's ${dir}/ folder (git ignores it, so notes aren't committed)`;
  } catch {
    /* the folder is gone or read-only; the agent will find out */
  }
  return "the project's folder";
}

/** For projects that keep their docs on Pages. */
const publishing = (p: Project) =>
  p.docs === "pages"
    ? " This project keeps its docs on Formstr Pages: also publish that file with publish_page, then add " +
      "the page's address to the card with link_to_card (a comment isn't enough). Never publish " +
      "passwords, keys or people's personal data. If publishing fails, say so on the card."
    : "";

/** What the agent also needs to know. The tag keeps it out of the chat. */
function briefing(
  p: Project,
  card: Card,
  me: Account | undefined,
  part: string,
  {
    copy,
    asker,
  }: {
    copy?: CardCopy;
    /** Who asked for what this person allowed. */
    asker?: string;
  } = {},
): string {
  const context =
    p.folder && p.context && copy && !existsSync(join(copy.cwd, p.context))
      ? join(p.folder, p.context)
      : p.context;
  return [
    "<karm-project>",
    `This is a card on the board of the project "${p.name}". Card id: ${card.id}`,
    me && `You work for ${accountName(me, me)}.`,
    p.goal && `What done looks like for the project: ${p.goal}`,
    p.status && `Where it stands: ${p.status}`,
    p.folder && p.context && `Before starting, read ${context} for context.`,
    part,
    othersNote(card, me, asker),
    "</karm-project>",
  ]
    .filter(Boolean)
    .join("\n");
}

/** What an agent has to know to work in a copy. */
function copyBriefing(p: Project, copy: CardCopy, without?: boolean): string {
  return (
    `This folder is the card's own copy of the project: a git worktree on the branch ${copy.branch}, ` +
    `started from commit ${copy.base}. Agents on other cards have theirs, so work only here: stay on this ` +
    `branch, and leave the files in ${p.folder} alone. What git ignores, such as installed packages or ` +
    ".env files, isn't here: install what you need. " +
    (without
      ? "The project's folder also has changes that aren't committed, so they aren't here; if the task " +
        "depends on them, say so instead of guessing. "
      : "") +
    "Commit your work to this branch when you finish, unless the person said not to. Don't merge it; " +
    "the person decides about that.\n"
  );
}

function cardBriefing(
  p: Project,
  card: Card,
  me: Account | undefined,
  {
    notTheirs,
    copy,
    without,
    asker,
  }: { notTheirs?: string; copy?: CardCopy; without?: boolean; asker?: string },
): string {
  return briefing(
    p,
    card,
    me,
    (copy ? copyBriefing(p, copy, without) : "") +
      (notTheirs
        ? `${notTheirs} Don't move it, and leave its title and description as they are. If you have the karm board tools: when you finish or need an ` +
          "answer, comment on the card in a line or two. If you"
        : "The card is in Doing. If you have the karm board tools: when you finish or need an answer, " +
          "comment on the card in a line or two and move it to review. If you") +
      " have notify_user, notify " +
      "the person when you finish or need an answer. Put longer findings in a " +
      `markdown file in ${notesFolder(p, copy)} and link it to the card.${publishing(p)}`,
    { copy, asker },
  );
}

function reviewBriefing(p: Project, card: Card, me?: Account): string {
  const { copy } = card;
  const where = copy
    ? `The work is in this folder, a git worktree on the branch ${copy.branch} that started from commit ` +
      `${copy.base}: look at what changed since then, committed or not. `
    : "Find the work first: it may be " +
      "on another git branch, in another worktree or in a pull request, not only in this folder. ";
  return briefing(
    p,
    card,
    me,
    `Someone else did this work and you are reviewing it with fresh eyes. ${where}Check ` +
      "that it does what the card asks, and look for mistakes. Report problems, don't fix them: leave the " +
      "work's files and branches as they are. Unless the person asked for something else, run it or its " +
      "tests if that's practical, and say plainly what you did and didn't check. If you have the karm " +
      "board tools: when you finish, comment on the card with your verdict and what needs changing, most " +
      "important first, in a few lines; that comment is what gets passed on. If you don't have them, " +
      "end with that as your answer. Don't move the card. Put " +
      `longer findings in a markdown file in ${notesFolder(p, copy)} and link it to the card.${publishing(p)} Save any ` +
      "screenshots or recordings there too, and give their full paths in the comment.",
    { copy },
  );
}
