/**
 * Your agents, shared by all your devices.
 *
 * The hub runs the ACP agents installed on this computer (Claude Code,
 * opencode, Codex, Gemini, …), each started the first time it's needed, and
 * lets any number of devices talk to them over one connection each:
 *
 * - Every conversation (ACP session) belongs to one agent. A new one goes to
 *   the agent the device asks for (`_meta.karm.agent`), else the default.
 * - Each device views one conversation at a time. Everything the agent says
 *   in it goes to every device viewing it, so you can start on the computer
 *   and carry on from the phone, live.
 * - A message typed on one device is shown on the others (ACP agents don't
 *   echo prompts back, so the hub does).
 * - A permission question goes to every device viewing that conversation; the
 *   first answer counts and the others are told it's settled. If nobody is
 *   looking, it waits and is shown to whoever opens the conversation next.
 * - `session/list` asks every agent and merges the answers, saying which
 *   agent each conversation belongs to and which are open where;
 *   `_karm/live` notifications keep every device up to date.
 * - `initialize` answers with the agents available (`_meta.karm.agents`).
 * - "." as a working folder means the work folder set on the computer now.
 * - If an agent stops, only its conversations are affected: devices viewing
 *   them get `_karm/session_ended` and can reopen (which restarts it).
 *
 * - A message with an id (`_meta.karm.messageId`) reaches the agent once, however
 *   often it's sent: devices send again when they can't tell whether it arrived.
 *   `_karm/accepted` says it did.
 * - A message sent while the agent is working waits its turn. With
 *   `_meta.karm.steer`, or `_karm/steer` for one already queued, the current turn
 *   is interrupted and that message goes next.
 * - Conversations about a project get that project's board as tools (an MCP
 *   server on this computer), and Formstr Pages if it keeps its docs there. A card given to an agent becomes a
 *   conversation the hub starts itself (cardWork.ts), and so does each run of a
 *   scheduled task (scheduled.ts).
 *
 * - Agents reach the person's Formstr Drive only through the hub, which asks each
 *   time (driveTools.ts) and uses the login of the Karm app that said yes.
 *
 * Request ids are rewritten on the way through, because several devices
 * share one id space on each agent's side. Agents never know there's more
 * than one device.
 */
import type { RunAgent } from "@formstr/nostr-transport";

import { AcceptedMessages } from "./acceptedMessages.js";
import { AgentAccess } from "./agentAccess.js";
import { AgentModels, modelChoice, type SessionSetup } from "./agentModels.js";
import { hasPromptAttachments, savePromptAttachments } from "./attachments.js";
import { accountName } from "./authors.js";
import type { BoardStore } from "./boards.js";
import {
  answerMcp,
  isKarmTool,
  MCP_NAME,
  newToken,
  onlyCard,
  type AgentBoard,
  type AgentTools,
} from "./boardTools.js";
import { BotRequests } from "./botRequests.js";
import { CardWork, type Said, type Started, type TurnEnd } from "./cardWork.js";
import type { ConnectionStore } from "./connections.js";
import type { Drive, DriveLogin } from "./driveFiles.js";
import { DriveTools, NotAllowedHere, type Answer, type Question } from "./driveTools.js";
import { ForOthers } from "./forOthers.js";
import type { HomeFiles } from "./homeFiles.js";
import { NotificationStore, type Notification, type NotificationInput } from "./notifications.js";
import { isAllowedPagesTool, type StdioServer } from "./pagesTools.js";
import { listFolders, type Project, type ProjectStore } from "./projects.js";
import { ScheduledTasks, type TaskNews } from "./scheduled.js";
import { searchCards, wordsOf, type ClaudeMessages } from "./search.js";
import { allowedUnasked } from "./taskAccess.js";
import type { TeamBoards } from "./teamBoards.js";

export type RpcId = string | number;
export interface RpcMessage {
  jsonrpc?: "2.0";
  id?: RpcId | null;
  method?: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  params?: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  result?: any;
  error?: { code: number; message: string; data?: unknown };
}

/** An agent process, as the hub sees it: JSON-RPC messages in and out. */
export interface AgentLink {
  send(msg: RpcMessage): void;
  onMessage(handler: (msg: RpcMessage) => void): void;
  /** Called once when the agent exits. */
  onExit(handler: () => void): void;
  stop(): void;
  pid: number | null;
}

/** An agent the hub can start. */
export interface AgentSpec {
  id: string;
  name: string;
  start(): AgentLink;
}

/** A device connected to the hub. */
export interface HubDevice {
  /** Stable id for this connection. */
  id: string;
  /** Friendly name, e.g. "Pixel 9" or "This computer". */
  name: string;
  /** The device itself: the same when it connects again. */
  peer?: string;
  send(msg: RpcMessage): void;
  /** Close this device's connection. */
  close(): void;
}

export interface LiveSessionInfo {
  sessionId: string;
  agent: string;
  busy: boolean;
  devices: string[];
  cwd?: string;
  /** Waiting for someone to answer a permission question. */
  waiting: boolean;
  /** Messages waiting for the current turn: their `_meta.karm.messageId`s. */
  queued?: string[];
}

interface Client {
  device: HubDevice;
  session: string | null;
}

interface Pending {
  agent: string;
  client: Client | null;
  clientId: RpcId | null;
  method: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  params: any;
  /** For a fanned-out session/list: where to collect this agent's answer. */
  list?: ListJob;
  /** A request the hub made itself: called with the answer. */
  done?: (msg: RpcMessage) => void;
  /** The project tools given to the conversation being started or opened. */
  tools?: ProjectTools;
}

/** The MCP servers a conversation about a project gets. */
interface ProjectTools {
  servers: object[];
  /** Opens its board; none if the agent can't use it. */
  token?: string;
  /** It has the Pages tools. */
  pages: boolean;
}

/** What a tools token opens: always notifications, and a project's board if any. */
interface Grant {
  projectId?: string;
  agent: string;
}

interface ListJob {
  client: Client;
  clientId: RpcId;
  waitingFor: Set<string>;
  sessions: Array<Record<string, unknown>>;
  timer: ReturnType<typeof setTimeout>;
  done: boolean;
}

interface Permission {
  key: string;
  agent: string;
  sessionId: string;
  agentId: RpcId;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  params: any;
  /** An ACP `elicitation/create` form question, rather than a tool approval. */
  form?: boolean;
  /** The notification about this question, so it can be taken down again. */
  notificationId?: string;
  /** Hub-side request id used with each device it was shown to. */
  sentTo: Map<Client, string>;
  /** A question of the hub's own: called with the answer, or null if it's no longer asked. */
  own?: (answer: Answer | null) => void;
}

interface Live {
  id: string;
  agent: string;
  busy: boolean;
  /** Messages the agent hasn't finished answering. */
  prompts: number;
  /** Prompts waiting for the one in flight to finish: ACP takes one at a time. */
  queued: Array<{ id: string; pending: Pending }>;
  /** What the agent has said since its last tool call: at the end of its turn, its answer. */
  answer: string;
  cwd?: string;
  /** While a device is loading this conversation, its replay goes only to it. */
  replayTo: Client | null;
  /** The agent used notify_user during this turn, so its end needn't notify again. */
  notified?: boolean;
  idleTimer?: ReturnType<typeof setTimeout>;
  /** Waiting for the agent to stop after a cancel; closed if it doesn't. */
  stopTimer?: ReturnType<typeof setTimeout>;
}

interface Running {
  spec: AgentSpec;
  link: AgentLink;
  /** Its answer to `initialize`. */
  ready: Promise<RpcMessage>;
  /** Once known: the same answer, to build tools without waiting a tick. */
  init?: RpcMessage;
  startedAt: number;
}

export interface HubOptions {
  /** The agents installed, the default first. Read when needed, so it can change. */
  agents(): AgentSpec[];
  /** The work folder "." stands for, right now. */
  workFolder(): string;
  /** Close conversations nobody has looked at for this long. Default 15 min. */
  idleCloseMs?: number;
  /** How long an agent told to stop gets before it's closed. Default 5 s. */
  stopMs?: number;
  /** How long `session/list` waits for slow agents. Default 8 s. */
  listTimeoutMs?: number;
  /** Choices to apply to an agent's new conversations (e.g. its model). */
  defaults?(agentId: string): Record<string, string>;
  /** A device changed a choice: remember it as the agent's default. */
  remember?(agentId: string, configId: string, value: string): void;
  /**
   * Delete a conversation of an agent that can't do it itself (Claude Code's
   * adapter: the hub removes its transcript file). Resolves false if unknown.
   */
  deleteTranscript?(agentId: string, sessionId: string): Promise<boolean>;
  /** What was said in Claude Code's conversations, for `_karm/search`. */
  messages?: ClaudeMessages;
  /** Projects shared by every device (`_karm/projects/*`). */
  projects?: ProjectStore;
  /** Their boards (`_karm/board/*`). Needs `projects`. */
  boards?: BoardStore;
  /** Where scheduled tasks are kept (`_karm/scheduled/*`). Default: remembered until Karm stops. */
  scheduledFile?: string;
  /** Where what was asked of people's bots is kept. Default: remembered until Karm stops. */
  botRequestsFile?: string;
  /** Which conversations are for somebody else. In memory only if not given. */
  forOthers?: ForOthers;
  /** Which projects agents elsewhere can use (`_karm/projects/access`). In memory only if not given. */
  access?: AgentAccess;
  /** Projects shared with other people (`_karm/share/*`), once the hub can announce changes. */
  /** How long an organization's changes wait before the person is notified. */
  waitingMs?: number;
  team?: (
    changed: (projectId: string) => void,
    askApp: (projectId: string, enough: () => boolean) => Promise<void>,
  ) => TeamBoards;
  /** Where agents on this computer reach the board tools (see `mcp`). */
  mcpUrl?: string;
  /** The Pages tools, for projects that keep their docs on Formstr Pages. */
  pages?(): StdioServer;
  /** MCP servers the person added (`_karm/connections/*`). */
  connections?: ConnectionStore;
  /** The person's Formstr Drive, for agents they allow. */
  drive?: Drive;
  /** This computer's files, for the person's other devices (`_karm/files/*`). */
  files?: HomeFiles;
  /** The models agents offer. Default: remembered until Karm stops. */
  models?: AgentModels;
  /** Messages the agents already have. Default: remembered until Karm stops. */
  accepted?: AcceptedMessages;
  /** Recent notifications for devices (`_karm/notifications/*`). Default: remembered until Karm stops. */
  notifications?: NotificationStore;
  log?: (line: string) => void;
}

/** This computer's time zone, e.g. "Europe/Berlin": scheduled tasks go by it. */
const ZONE = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

const INITIALIZE = {
  protocolVersion: 1,
  // No fs/terminal: agents use their own tools on this computer.
  // Form elicitation lets opencode show its question tool's choices.
  clientCapabilities: { elicitation: { form: {} } },
  clientInfo: { name: "karm-home-node", version: "0.1.0" },
};

/** An agent that stops this soon after starting, repeatedly, is left alone for a while. */
const QUICK_EXIT_MS = 10_000;
const REST_MS = 5 * 60_000;
/** Signing in or unlocking on a device can take a while; so can approving in a signer app. */
const SIGN_IN_MS = 5 * 60_000;
const SIGN_MS = 2 * 60_000;
/** For an app to read a board from the relays, sign what it may, and hand it over. */
const SYNC_MS = 45_000;
/** Somebody looking at Karm answers sooner than this. */
const WAITING_MS = 15_000;
/** An agent told to stop gets this long before it's closed. */
const STOP_MS = 5000;

export class AgentHub {
  private readonly running = new Map<string, Running>();
  /** Agents that keep stopping right after they start: id → until when we leave them alone. */
  private readonly resting = new Map<string, { until: number; quickExits: number }>();
  private readonly clients = new Map<string, Client>();
  private readonly pending = new Map<string, Pending>();
  private readonly sessions = new Map<string, Live>();
  private readonly permissions = new Map<string, Permission>();
  /** Board tools tokens, and the one each conversation has. */
  private readonly grants = new Map<string, Grant>();
  private readonly tokens = new Map<string, string>();
  /** Conversations with the Pages tools we gave them. */
  private readonly withPages = new Set<string>();
  /** Prompts are handled one at a time per conversation so files can't reorder them. */
  private readonly promptQueues = new Map<string, Promise<void>>();
  /** What the hub asked a device (`_karm/drive/*`), waiting for its answer. */
  private readonly asked = new Map<string, { client: Client; done(msg: RpcMessage): void }>();
  private readonly drive?: DriveTools;
  /** Drive calls that agents are waiting on, by token and request id. */
  private readonly calls = new Map<string, AbortController>();
  readonly cards: CardWork | null;
  readonly team?: TeamBoards;
  /** Not there if their file can't be read. */
  readonly scheduled?: ScheduledTasks;
  /** What was asked of the bots here, in organizations. */
  readonly botRequests?: BotRequests;
  readonly notifications: NotificationStore;
  private readonly models: AgentModels;
  private readonly accepted: AcceptedMessages;
  private readonly forOthers: ForOthers;
  private readonly access: AgentAccess;
  /** "conversation project": other projects a conversation may change, and questions about that. */
  private readonly mayWrite = new Set<string>();
  private readonly askingFor = new Map<string, Promise<boolean>>();
  /** Organizations' projects with changes that wait for the person. */
  private readonly waitingFor = new Map<
    string,
    { timer: NodeJS.Timeout; notificationId?: string }
  >();
  private seq = 0;

  constructor(private readonly opts: HubOptions) {
    this.accepted = opts.accepted ?? new AcceptedMessages();
    this.models = opts.models ?? new AgentModels();
    this.notifications = opts.notifications ?? new NotificationStore();
    this.access = opts.access ?? new AgentAccess();
    this.forOthers = opts.forOthers ?? new ForOthers(undefined, opts.connections?.withheld());
    if (opts.drive)
      this.drive = new DriveTools(opts.drive, {
        folder: (sessionId) => this.sessions.get(sessionId)?.cwd ?? opts.workFolder(),
        ask: (sessionId, question) => this.askOwn(sessionId, question),
        login: (sessionId, peer) => this.loginOf(sessionId, peer),
      });
    this.cards =
      opts.projects && opts.boards
        ? new CardWork(opts.projects, opts.boards, {
            start: (agent, cwd, projectId, model, forOther) =>
              this.startFor(agent, cwd, projectId, model, forOther),
            stop: (sessionId) => this.stopWork(sessionId),
            open: (sessionId, agent, cwd) => this.openFor(sessionId, agent, cwd),
            say: (sessionId, blocks) => this.say(sessionId, blocks),
            busy: (sessionId) => !!this.sessions.get(sessionId)?.busy,
            forOther: (sessionId) => this.forOthers.has(sessionId),
            usable: (projectId) => this.usable(projectId),
            isMember: async (projectId, pubkey) => !!(await this.team?.isMember(projectId, pubkey)),
            unpublished: (projectId) => this.team?.unpublished?.(projectId),
            denied: (projectId) =>
              this.asksApp(projectId) ? this.team!.denied(projectId) : undefined,
            upToDate: (projectId, cardId) => this.team?.upToDate?.(projectId, cardId),
            uploadMedia: async (peer, grant, file) => {
              if (!opts.drive)
                throw new Error("Formstr Drive isn't available on this computer. Update it there.");
              const done = await opts.drive.upload(this.loginOf(grant, peer), file);
              if (!done.file)
                throw new Error("This computer couldn't read the uploaded recording.");
              return done.file;
            },
            // "Claude Code (yours)" tells copies apart in menus; on a card it's just Claude Code.
            agentName: (id) => this.spec(id)?.name.replace(/ \([^)]*\)$/, "") ?? "The agent",
            boardChanged: (projectId) => this.announceBoard(projectId),
            projectsChanged: () => this.announceProjects(),
          })
        : null;
    try {
      this.scheduled = new ScheduledTasks(
        {
          start: (agent, cwd, projectId, model) => this.startFor(agent, cwd, projectId, model),
          say: (sessionId, blocks) => this.say(sessionId, blocks, "a scheduled task"),
          project: (id) => {
            if (!opts.projects) throw new Error("Projects aren't available on this computer.");
            return opts.projects.find(id);
          },
          discard: (sessionId) => this.discard(sessionId),
          changed: (news) => this.announceScheduled(news),
          notify: (input) => {
            this.notify(input);
          },
        },
        opts.scheduledFile,
      );
    } catch (e) {
      opts.log?.(`scheduled tasks can't be read: ${(e as Error).message}`);
    }
    this.team = opts.team?.(
      (projectId) => {
        this.announceBoard(projectId);
        this.announceProjects();
      },
      (projectId, enough) => this.askApp(projectId, enough),
    );
    const { team, cards } = this;
    const { projects, boards } = opts;
    if (!team || !cards || !projects || !boards) return;
    const requests = new BotRequests({
      file: opts.botRequestsFile,
      cards,
      project: (id) => {
        const { name, shared } = projects.find(id);
        return { name, account: projects.accountOf(id), bot: !!shared?.bot };
      },
      cardTitle: (projectId, cardId) => boards.card(projectId, cardId).title,
      refresh: (projectId) => team.refreshBot(projectId),
      notify: (ask) =>
        this.notify({
          title: ask.late
            ? "Your bot got a request while this computer was off"
            : `${accountName(ask.from)} asks your bot to do something`,
          body: `Open Karm to allow it or not. Project: ${ask.project}`,
          kind: "organization",
          projectId: ask.projectId,
          cardId: ask.cardId,
        }).id,
      clear: (notificationId) => {
        this.clearNotification(notificationId);
        // Nor is it shown later to a device that was away.
        if (notificationId) this.notifications.remove(notificationId);
      },
      changed: () => this.announceBotAsks(),
      log: opts.log,
    });
    this.botRequests = requests;
    team.onBotRead = (projectId, read) => requests.heard(projectId, read);
    team.onBot = (projectId, here) => requests.bot(projectId, here);
  }

  /** An organization's project where the person's app asks about each change, as their bot isn't in there. */
  private asksApp(projectId: string): boolean {
    const status = this.team?.status(projectId);
    return !!status?.org && !status.bot;
  }

  private announceBotAsks(): void {
    const asks = this.botRequests?.asks() ?? [];
    for (const c of this.clients.values())
      c.device.send({ jsonrpc: "2.0", method: "_karm/bot/asks", params: { asks } });
  }

  /** An agent's call to the Karm tools. Undefined if the token opens nothing. */
  mcp(
    token: string,
    msg: object,
    signal?: AbortSignal,
  ): object | null | undefined | Promise<object> {
    const grant = this.grants.get(token);
    if (!grant) return undefined;
    if (grant.projectId && !this.cards?.hasProject(grant.projectId)) return undefined;
    // An agent that gives up on a call may say so and keep the connection open.
    const { method, params } = msg as RpcMessage;
    if (method === "notifications/cancelled")
      this.calls.get(callKey(token, params?.requestId))?.abort();
    const sessionId = [...this.tokens].find(([, t]) => t === token)?.[0];
    // Looked up each time: the person may add the conversation to a project, or take it out, any time.
    // A review stays with the card it's about.
    const review = sessionId ? this.cards?.reviewOf(sessionId) : undefined;
    const projectId =
      grant.projectId ??
      review?.projectId ??
      (sessionId ? this.cards?.boardFor(sessionId) : undefined);
    // Somebody else's work here stays in the project it was started in.
    const own = !!sessionId && !this.forOthers.has(sessionId);
    const home = projectId ? [projectId] : [];
    const usable = own ? this.usable(projectId) : home;
    // A reviewer reads its card's board, and the epic that card is in. Nothing else.
    const epic = review && this.cards!.epicElsewhere(review.projectId, review.cardId, usable);
    const reach = review ? home : usable;
    const at = (id: string) => this.cards!.agentBoard(id, grant.agent, sessionId, reach, epic);
    const others = (): AgentBoard[] =>
      epic
        ? [onlyCard(at(epic.projectId), epic.card.id)]
        : reach.filter((id) => id !== projectId).map(at);
    const board = projectId && this.cards ? at(projectId) : undefined;
    const tools: AgentTools = {
      ...(board ? { board } : {}),
      ...(own && this.cards
        ? {
            others,
            mayChange: (other: AgentBoard, what: string) =>
              this.mayChange(sessionId, projectId, other, what),
          }
        : {}),
      notify: (input) => {
        this.notify({
          ...input,
          kind: "agent",
          sessionId,
          agent: grant.agent,
        });
        return { devices: this.clients.size };
      },
      ...(this.drive && {
        drive: (name: string, args: Record<string, unknown>) => {
          if (!sessionId) throw new Error("This conversation isn't open in Karm.");
          if (this.forOthers.has(sessionId))
            throw new Error(
              "The person's Drive stays closed here: this conversation is for somebody else, or Karm can't tell.",
            );
          const call = new AbortController();
          const key = callKey(token, (msg as RpcMessage).id);
          this.calls.set(key, call);
          signal?.addEventListener("abort", () => call.abort(), { once: true });
          return this.drive!.call(sessionId, name, args, call.signal).finally(
            () => this.calls.get(key) === call && this.calls.delete(key),
          );
        },
      }),
    };
    return answerMcp(tools, msg);
  }

  /**
   * The projects a conversation of the person's own can use: the one it's in, and
   * others that are open to agents. Another account's stay out, as its work isn't
   * to be mixed with this one's. Where nothing says which account it's for, and
   * there are several, those of all of them stay out.
   */
  private usable(projectId: string | undefined): string[] {
    const store = this.opts.projects;
    if (!store) return [];
    const open = store.list().filter((p) => p.id !== projectId && this.access.open(p.id));
    const accounts = new Set(open.flatMap((p) => (p.account ? [p.account.pubkey] : [])));
    const account =
      (projectId && store.find(projectId).account?.pubkey) ||
      (accounts.size === 1 ? [...accounts][0] : undefined);
    const others = open
      .filter(
        (p) =>
          (!p.account || p.account.pubkey === account) &&
          // One whose account was taken off this computer can't be written to as anyone.
          (!p.account || !!store.accountOf(p.id)) &&
          !this.team?.status(p.id)?.removed,
      )
      .map((p) => p.id);
    return [...(projectId ? [projectId] : []), ...others];
  }

  /**
   * Before an agent changes another project's board that other people see: ask
   * the person, once per conversation. Not where their app asks about each change anyway.
   */
  private async mayChange(
    sessionId: string,
    from: string | undefined,
    board: AgentBoard,
    what: string,
  ): Promise<void> {
    const to = board.projectId;
    // Reviewers can't change it at all, so there's nothing to ask (cardWork.ts).
    if (this.cards?.reviewOf(sessionId)) return;
    if (!board.shared() || this.asksApp(to)) return;
    if (from && this.access.allowed(from, to)) return;
    const key = `${sessionId} ${to}`;
    if (this.mayWrite.has(key)) return;
    // An agent that gave up waiting and tries again gets the answer to the same question.
    const asking = this.askingFor.get(key) ?? this.askToChange(sessionId, from, board, what);
    this.askingFor.set(key, asking);
    try {
      if (await asking) return;
    } finally {
      if (this.askingFor.get(key) === asking) this.askingFor.delete(key);
    }
    throw new Error(
      `The person didn't allow changes to ${board.name}. Don't try again unless they ask you to.`,
    );
  }

  private async askToChange(
    sessionId: string,
    from: string | undefined,
    { projectId: to, name }: AgentBoard,
    what: string,
  ): Promise<boolean> {
    const home = from && this.opts.projects?.find(from).name;
    const { answer } = this.askOwn(
      sessionId,
      {
        wants: `${what} ${name}`,
        detail:
          `${name} is another project. Other people on it see what's changed there.` +
          // An app that's too old to say so on the button.
          (home ? ` "Always" is for every conversation in ${home}, until you take it back.` : ""),
        always: !!from,
      },
      { once: "Allow in this conversation", always: `Always from ${home}` },
    );
    const said = (await answer)?.option;
    if (said !== "once" && said !== "always") return false;
    // Hidden from agents, or gone, while the question was open.
    if (!this.usable(from).includes(to)) return false;
    this.mayWrite.add(`${sessionId} ${to}`);
    if (said === "always" && from) this.access.allow(from, to);
    return true;
  }

  /**
   * Notify the person on every connected device, and keep it for devices that
   * were away. An explicit notification from notify_user replaces the automatic
   * "turn finished" one for the same turn.
   */
  notify(input: NotificationInput): Notification {
    const projectId =
      input.projectId ?? (input.sessionId ? this.cards?.projectOf(input.sessionId) : undefined);
    const notification = this.notifications.add({ ...input, projectId });
    if (input.kind === "agent" && input.sessionId) {
      const s = this.sessions.get(input.sessionId);
      if (s) s.notified = true;
    }
    for (const c of this.clients.values())
      c.device.send({ jsonrpc: "2.0", method: "_karm/notification", params: notification });
    return notification;
  }

  /** The default agent's pid (for the dashboard). */
  get agentPid(): number | null {
    const id = this.defaultAgent()?.id;
    return id ? (this.running.get(id)?.link.pid ?? null) : null;
  }

  /** A device connected. Returns a function to pass it messages, and one to call when it leaves. */
  attach(device: HubDevice): { receive(msg: RpcMessage): void; detach(): void } {
    const client: Client = { device, session: null };
    this.clients.set(device.id, client);
    // Warm up the default agent: the device will want it in a moment.
    const def = this.defaultAgent();
    if (def) this.ensure(def.id);
    return {
      receive: (msg) => this.fromDevice(client, msg),
      detach: () => this.detach(client),
    };
  }

  /** Conversations open right now, for `_karm/live` and `session/list`. */
  live(): LiveSessionInfo[] {
    const out: LiveSessionInfo[] = [];
    for (const s of this.sessions.values()) {
      const devices = [...this.clients.values()]
        .filter((c) => c.session === s.id)
        .map((c) => c.device.name)
        // A device that just reconnected can still have its old connection here.
        .filter((name, i, all) => all.indexOf(name) === i);
      const waiting = [...this.permissions.values()].some((p) => p.sessionId === s.id);
      const queued = s.queued
        .map((item) => messageIdOf(item.pending.params))
        .filter((id): id is string => !!id);
      if (devices.length || s.busy || waiting)
        out.push({
          sessionId: s.id,
          agent: s.agent,
          busy: s.busy,
          devices,
          cwd: s.cwd,
          waiting,
          ...(queued.length ? { queued } : {}),
        });
    }
    return out;
  }

  /** Stop every agent (the node is shutting down). */
  stop(): void {
    // Before their agents close, which would look like they failed.
    this.scheduled?.stop();
    this.team?.stop();
    for (const r of this.running.values()) r.link.stop();
  }

  // ── agents ─────────────────────────────────────────────────────────────

  private defaultAgent(): AgentSpec | undefined {
    return this.opts.agents()[0];
  }

  private spec(id: string | undefined): AgentSpec | undefined {
    const all = this.opts.agents();
    return (id && all.find((a) => a.id === id)) || undefined;
  }

  private nextId(prefix: string): string {
    return `${prefix}${++this.seq}`;
  }

  /** Start an agent if it isn't running. Returns null if it can't be started now. */
  private ensure(agentId: string): Running | null {
    const existing = this.running.get(agentId);
    if (existing) return existing;
    const spec = this.spec(agentId);
    if (!spec) return null;
    const rest = this.resting.get(agentId);
    if (rest && rest.until > Date.now()) return null;

    let link: AgentLink;
    try {
      link = spec.start();
    } catch (e) {
      this.opts.log?.(`${spec.name} failed to start: ${(e as Error).message}`);
      return null;
    }
    const id = this.nextId("init");
    let resolveReady!: (m: RpcMessage) => void;
    const ready = new Promise<RpcMessage>((r) => (resolveReady = r));
    const run: Running = { spec, link, ready, startedAt: Date.now() };
    this.running.set(agentId, run);
    this.pending.set(id, {
      agent: agentId,
      client: null,
      clientId: null,
      method: "initialize",
      params: { resolve: resolveReady },
    });
    link.onMessage((msg) => this.fromAgent(agentId, msg));
    link.onExit(() => this.agentGone(agentId, run));
    link.send({ jsonrpc: "2.0", id, method: "initialize", params: INITIALIZE });
    return run;
  }

  private agentGone(agentId: string, run: Running): void {
    if (this.running.get(agentId) !== run) return;
    this.running.delete(agentId);
    const name = run.spec.name;
    this.opts.log?.(`${name} stopped`);

    // Keeps stopping right after it starts? Leave it alone for a while.
    const rest = this.resting.get(agentId) ?? { until: 0, quickExits: 0 };
    rest.quickExits = Date.now() - run.startedAt < QUICK_EXIT_MS ? rest.quickExits + 1 : 0;
    if (rest.quickExits >= 3) rest.until = Date.now() + REST_MS;
    this.resting.set(agentId, rest);

    // Its pending requests fail; its initialize (if pending) resolves with an error.
    for (const [id, p] of this.pending) {
      if (p.agent !== agentId) continue;
      this.pending.delete(id);
      const error = { code: -32000, message: `${name} stopped` };
      if (p.method === "initialize") (p.params.resolve as (m: RpcMessage) => void)({ error });
      else if (p.list) this.listAnswered(p.list, agentId, []);
      else if (p.done) p.done({ error });
      else if (p.client && p.clientId !== null && this.clients.has(p.client.device.id))
        p.client.device.send({ jsonrpc: "2.0", id: p.clientId, error });
    }
    for (const [key, perm] of this.permissions) {
      if (perm.agent !== agentId) continue;
      this.permissions.delete(key);
      perm.own?.(null);
      this.notifications.removePermissions(perm.sessionId);
      this.clearNotification(perm.notificationId);
    }
    // Devices viewing its conversations hear it ended; reopening restarts it.
    for (const [sid, s] of this.sessions) {
      if (s.agent !== agentId) continue;
      clearTimeout(s.idleTimer);
      clearTimeout(s.stopTimer);
      this.sessions.delete(sid);
      if (s.busy) this.turnEnded(sid, { error: { message: `${name} closed` } });
      for (const c of this.clients.values())
        c.device.send({
          jsonrpc: "2.0",
          method: "_karm/session_ended",
          params: { sessionId: sid, agent: agentId, reason: `${name} stopped` },
        });
    }
    this.announce();
  }

  /** The agents here with the models they're known to offer, to choose one for a card. */
  agentChoices(): RunAgent[] {
    return this.opts.agents().map((a, i) => ({
      id: a.id,
      name: a.name,
      default: i === 0,
      models: this.models.of(a.id),
    }));
  }

  private agentsInfo() {
    const all = this.opts.agents();
    return all.map((a, i) => ({
      id: a.id,
      name: a.name,
      default: i === 0,
      running: this.running.has(a.id),
    }));
  }

  // ── device → agent ─────────────────────────────────────────────────────

  private fromDevice(client: Client, msg: RpcMessage): void {
    if (!this.clients.has(client.device.id)) return;
    const isRequest = msg.method !== undefined && msg.id !== undefined && msg.id !== null;
    const isResponse = msg.method === undefined && msg.id !== undefined;

    if (isResponse) return this.permissionAnswered(client, msg);
    if (!isRequest) {
      // Notifications (session/cancel, …) go to the conversation's agent.
      if (!msg.method) return;
      const params = this.withWorkFolder(msg.params);
      if (msg.method === "session/cancel") {
        const sessionId = String(params?.sessionId ?? "");
        const s = sessionId ? this.sessions.get(sessionId) : undefined;
        if (s) this.clearQueued(s);
        this.dropQuestions(sessionId, true);
      }
      const agent = this.agentFor(params);
      if (agent) this.running.get(agent)?.link.send({ ...msg, params });
      return;
    }

    const method = msg.method!;
    if (method === "initialize") return this.initialize(client, msg.id!);
    if (method === "session/list") return this.list(client, msg.id!, msg.params);
    if (method === "_karm/agents")
      return client.device.send({
        jsonrpc: "2.0",
        id: msg.id,
        result: { agents: this.agentChoices() },
      });
    if (method.startsWith("_karm/projects/")) return this.projectRequest(client, msg);
    if (method.startsWith("_karm/board/") || method.startsWith("_karm/docs/"))
      return void (
        this.cards?.request(method, msg.params ?? {}, { peer: peerOf(client) }) ??
        Promise.reject(new Error("Projects aren't available on this computer."))
      ).then(
        (result) => client.device.send({ jsonrpc: "2.0", id: msg.id, result }),
        (e: Error) =>
          client.device.send({
            jsonrpc: "2.0",
            id: msg.id,
            error: { code: -32000, message: e.message },
          }),
      );
    if (method.startsWith("_karm/share/"))
      return void (
        this.team?.request(method, msg.params ?? {}) ??
        Promise.reject(new Error("Projects can't be shared from this computer."))
      ).then(
        (result) => client.device.send({ jsonrpc: "2.0", id: msg.id, result }),
        (e: Error) =>
          client.device.send({
            jsonrpc: "2.0",
            id: msg.id,
            error: { code: -32000, message: e.message },
          }),
      );
    if (method.startsWith("_karm/bot/"))
      return void (
        this.botRequests?.request(method, msg.params ?? {}) ??
        Promise.reject(new Error("There are no bots on this computer."))
      ).then(
        (result) => client.device.send({ jsonrpc: "2.0", id: msg.id, result }),
        (e: Error) =>
          client.device.send({
            jsonrpc: "2.0",
            id: msg.id,
            error: { code: -32000, message: e.message },
          }),
      );
    if (method.startsWith("_karm/scheduled/"))
      return void (
        this.scheduled?.request(method, msg.params ?? {}) ??
        Promise.reject(new Error("The scheduled tasks on this computer can't be read."))
      ).then(
        (tasks) =>
          client.device.send({
            jsonrpc: "2.0",
            id: msg.id,
            // With which runs wait for an answer: a device only here for this hasn't heard.
            result: tasks ? { tasks, live: this.live(), zone: ZONE() } : {},
          }),
        (e: Error) =>
          client.device.send({
            jsonrpc: "2.0",
            id: msg.id,
            error: { code: -32000, message: e.message },
          }),
      );
    if (method.startsWith("_karm/connections/"))
      return void (
        this.opts.connections?.request(method, msg.params ?? {}) ??
        Promise.reject(new Error("The connections on this computer can't be read."))
      ).then(
        (result) => client.device.send({ jsonrpc: "2.0", id: msg.id, result }),
        (e: Error) =>
          client.device.send({
            jsonrpc: "2.0",
            id: msg.id,
            error: { code: -32000, message: e.message },
          }),
      );
    if (method.startsWith("_karm/files/"))
      return void (
        this.opts.files?.request(method, msg.params ?? {}) ??
        Promise.reject(new Error("Files can't be browsed on this computer."))
      ).then(
        (result) => client.device.send({ jsonrpc: "2.0", id: msg.id, result }),
        (e: Error) =>
          client.device.send({
            jsonrpc: "2.0",
            id: msg.id,
            error: { code: -32000, message: e.message },
          }),
      );
    if (method === "_karm/search")
      return void this.search(msg.params?.query).then(
        (result) => client.device.send({ jsonrpc: "2.0", id: msg.id, result }),
        (e: Error) =>
          client.device.send({
            jsonrpc: "2.0",
            id: msg.id,
            error: { code: -32000, message: e.message },
          }),
      );
    if (method === "_karm/notifications/list") {
      const since = typeof msg.params?.since === "number" ? msg.params.since : undefined;
      const notifications = this.notifications
        .list()
        .filter((n) => since === undefined || n.at > since);
      return client.device.send({ jsonrpc: "2.0", id: msg.id, result: { notifications } });
    }
    if (method === "_karm/messages/accepted") {
      const ids = (Array.isArray(msg.params?.ids) ? msg.params.ids : []) as unknown[];
      const known = ids.filter((id) => typeof id === "string" && this.accepted.has(id));
      return client.device.send({ jsonrpc: "2.0", id: msg.id, result: { ids: known } });
    }
    if (method === "_karm/steer") return this.steer(client, msg.id!, msg.params);
    if (method === "_karm/delete_session")
      return void this.deleteSession(client, msg.params).then(
        () => client.device.send({ jsonrpc: "2.0", id: msg.id, result: {} }),
        (e: Error) =>
          client.device.send({
            jsonrpc: "2.0",
            id: msg.id,
            error: { code: -32000, message: e.message },
          }),
      );

    const messageId = method === "session/prompt" ? messageIdOf(msg.params) : undefined;
    if (messageId && this.accepted.has(messageId)) {
      this.sayAccepted(client, messageId);
      // Its turn is running or over; `_karm/live` says which.
      return client.device.send({
        jsonrpc: "2.0",
        id: msg.id,
        result: { stopReason: "end_turn", _meta: { karm: { alreadySent: true } } },
      });
    }

    const params = this.withWorkFolder(msg.params);
    const agentId = this.agentFor(params);
    const run = agentId ? this.ensure(agentId) : null;
    if (!agentId || !run) {
      const name = this.spec(agentId)?.name ?? "That agent";
      client.device.send({
        jsonrpc: "2.0",
        id: msg.id,
        error: {
          code: -32001,
          message: agentId ? `${name} keeps stopping; try again in a few minutes` : "no agent",
        },
      });
      return;
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const forward = (params: any, tools?: ProjectTools) => {
      const id = this.nextId("d");
      this.pending.set(id, { agent: agentId, client, clientId: msg.id!, method, params, tools });
      run.link.send({ jsonrpc: "2.0", id, method, params });
    };
    if (method === "session/prompt" && params?.sessionId) {
      const sessionId = params.sessionId as string;
      const begin = (prompt: unknown[], requestParams: typeof params): boolean => {
        const s = this.session(sessionId, agentId);
        const queued = s.prompts > 0;
        const steer = msg.params?._meta?.karm?.steer === true;
        if (messageId) {
          this.accepted.add(messageId);
          this.sayAccepted(client, messageId);
        }
        this.promptStarted(sessionId, prompt as Array<{ type: string }>, client, messageId);
        if (queued) {
          // An agent runs one prompt at a time; this one goes as soon as it's free.
          const id = this.nextId("d");
          const pending: Pending = {
            agent: agentId,
            client,
            clientId: msg.id!,
            method,
            params: requestParams,
          };
          this.pending.set(id, pending);
          if (steer) {
            s.queued.unshift({ id, pending });
            this.cancelTurn(sessionId, s);
          } else {
            s.queued.push({ id, pending });
            this.announce();
          }
          return true;
        }
        return false;
      };
      const hasFiles = hasPromptAttachments(params.prompt);
      const previous = this.promptQueues.get(sessionId);
      if (!hasFiles && !previous) {
        // Nothing waiting on files: the common path stays synchronous.
        if (begin(params.prompt ?? [], params)) return;
      } else {
        const fail = (e: Error) =>
          client.device.send({
            jsonrpc: "2.0",
            id: msg.id!,
            error: { code: -32000, message: e.message },
          });
        const handle = async () => {
          let prompt = (params.prompt ?? []) as unknown[];
          if (hasPromptAttachments(prompt)) {
            // Attachments belong on the computer the agent runs on; save them in
            // this conversation's folder before it sees the message. Prompts for
            // the same conversation wait here, so a later text can't overtake it.
            const cwd = this.sessions.get(sessionId)?.cwd ?? this.opts.workFolder();
            try {
              prompt = await savePromptAttachments(cwd, prompt, messageId);
            } catch (e) {
              fail(e as Error);
              return;
            }
            if (!this.clients.has(client.device.id)) return;
          }
          if (this.running.get(agentId) !== run) {
            fail(new Error(`${run.spec.name} stopped`));
            return;
          }
          const requestParams = { ...params, prompt };
          if (begin(prompt, requestParams)) return;
          forward(requestParams);
        };
        const work = (previous ?? Promise.resolve()).then(handle, handle).catch(() => {});
        this.promptQueues.set(sessionId, work);
        void work.finally(() => {
          if (this.promptQueues.get(sessionId) === work) this.promptQueues.delete(sessionId);
        });
        return;
      }
    }
    if (method === "session/load" && params?.sessionId) {
      this.view(client, null);
      this.session(params.sessionId, agentId).replayTo = client;
    }
    if (method === "session/new" || method === "session/resume") this.view(client, null);

    // Only opening one hands out tools: for anything else there's no project to
    // look up, and the conversation would lose its board.
    if (method !== "session/new" && method !== "session/load" && method !== "session/resume")
      return forward(params);
    const projectId = this.projectFor(method, params);
    // Every conversation gets the Karm tools (at least notify_user); a project
    // conversation also gets its board.
    const withTools = (init: RpcMessage) => {
      if (this.running.get(agentId) !== run)
        return client.device.send({
          jsonrpc: "2.0",
          id: msg.id,
          error: { code: -32000, message: `${run.spec.name} stopped` },
        });
      const tools = this.projectTools(init, projectId, agentId, params.sessionId);
      forward({ ...params, mcpServers: [...(params.mcpServers ?? []), ...tools.servers] }, tools);
    };
    if (run.init) withTools(run.init);
    else void run.ready.then(withTools);
  }

  // ── projects' boards ───────────────────────────────────────────────────

  /** The project a conversation being started or opened is about. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private projectFor(method: string, params: any): string | undefined {
    if (!this.cards) return undefined;
    if (method === "session/new") {
      const asked = params?._meta?.karm?.project;
      return this.cards.hasProject(asked) ? asked : undefined;
    }
    if (method === "session/load" || method === "session/resume")
      return this.cards.projectOf(String(params?.sessionId ?? ""));
    return undefined;
  }

  /**
   * Everything a conversation gets: the Karm tools, the person's connections,
   * and for a project its board and docs tools. Not the connections if it's
   * started for someone else: those are the person's own accounts.
   */
  private projectTools(
    init: RpcMessage,
    projectId: string | undefined,
    agent: string,
    sessionId?: string,
    forOther = false,
  ): ProjectTools {
    const { servers, token } = this.boardTools(init, projectId, agent, sessionId);
    const pages = projectId ? this.pagesTools(projectId) : undefined;
    if (sessionId) this.notePages(sessionId, !!pages);
    const closed = forOther || (!!sessionId && this.forOthers.has(sessionId));
    const own = closed ? [] : (this.opts.connections?.servers(projectId, sessionId) ?? []);
    return { servers: [...servers, ...(pages ? [pages] : []), ...own], token, pages: !!pages };
  }

  /** The Pages tools, if the project keeps its docs there. Every agent can start one of these. */
  private pagesTools(projectId: string): StdioServer | undefined {
    if (this.opts.projects?.find(projectId).docs !== "pages") return undefined;
    try {
      return this.opts.pages?.();
    } catch (e) {
      // The conversation still works; docs stay in the folder.
      this.opts.log?.(`no Pages tools: ${(e as Error).message}`);
      return undefined;
    }
  }

  private notePages(sessionId: string, has: boolean): void {
    if (has) this.withPages.add(sessionId);
    else this.withPages.delete(sessionId);
  }

  /** The Karm MCP server, for agents that can use one over HTTP. */
  private boardTools(
    init: RpcMessage,
    projectId: string | undefined,
    agent: string,
    sessionId?: string,
  ): { servers: object[]; token?: string } {
    if (!this.opts.mcpUrl || !init.result?.agentCapabilities?.mcpCapabilities?.http)
      return { servers: [] };
    // The same one each time: an agent with the conversation still open keeps using it.
    const token = (sessionId && this.tokens.get(sessionId)) || newToken();
    this.grants.set(token, { projectId, agent });
    if (sessionId) this.tokens.set(sessionId, token);
    return {
      token,
      servers: [
        {
          type: "http",
          name: MCP_NAME,
          url: this.opts.mcpUrl,
          headers: [{ name: "Authorization", value: `Bearer ${token}` }],
        },
      ],
    };
  }

  /** A conversation has started; remember the tools it was given. */
  private belongsTo(projectId: string | undefined, sessionId: string, tools?: ProjectTools): void {
    if (tools?.token) this.tokens.set(sessionId, tools.token);
    this.notePages(sessionId, !!tools?.pages);
    if (!projectId) return;
    try {
      this.cards?.grant(projectId, sessionId);
    } catch (e) {
      this.opts.log?.((e as Error).message);
    }
  }

  private async readyAgent(agentId?: string): Promise<{ id: string; init: RpcMessage }> {
    const spec = agentId ? this.spec(agentId) : this.defaultAgent();
    if (!spec) throw new Error("That agent isn't on this computer.");
    const run = this.ensure(spec.id);
    if (!run) throw new Error(`${spec.name} keeps stopping; try again in a few minutes.`);
    const init = await run.ready;
    if (init.error) throw new Error(init.error.message);
    return { id: spec.id, init };
  }

  /** Start a conversation nobody is viewing yet. */
  private async startFor(
    agentId: string | undefined,
    folder: string | undefined,
    projectId: string | undefined,
    model?: string,
    forOther = false,
  ): Promise<Started & { cwd: string }> {
    const { id, init } = await this.readyAgent(agentId);
    const cwd = folder ?? this.opts.workFolder();
    const tools: ProjectTools = this.projectTools(init, projectId, id, undefined, forOther);
    const answer = await this.ask(id, "session/new", { cwd, mcpServers: tools.servers });
    const sessionId = answer.result?.sessionId as string | undefined;
    if (!sessionId) {
      if (tools.token) this.grants.delete(tools.token);
      throw new Error(answer.error?.message ?? "The agent couldn't start.");
    }
    // Also not when it's opened again later.
    if (forOther) {
      try {
        this.forOthers.add(sessionId);
        // Also for an older Karm, if this computer goes back to one.
        this.opts.connections?.withhold(sessionId);
      } catch (e) {
        if (tools.token) this.grants.delete(tools.token);
        throw e;
      }
    } else this.forOthers.mine(sessionId);
    this.models.note(id, answer.result);
    const setup = (await this.applyDefaults(id, answer.result)) as SessionSetup;
    let working: string | undefined;
    try {
      working = await this.useModel(id, sessionId, setup, model);
    } catch (e) {
      if (tools.token) this.grants.delete(tools.token);
      throw e;
    }
    this.session(sessionId, id).cwd = cwd;
    this.belongsTo(projectId, sessionId, tools);
    return { sessionId, agent: id, model: working, cwd };
  }

  /**
   * Have a conversation use a model, only this once: the agent's default stays.
   * Returns its name. Never goes on with another model than the one asked for.
   */
  private async useModel(
    agentId: string,
    sessionId: string,
    setup: SessionSetup,
    model?: string,
  ): Promise<string | undefined> {
    const choice = modelChoice(setup);
    const wanted = model ?? choice?.current;
    const found = choice?.models.find((m) => m.id === wanted);
    if (!model) return found?.name;
    const name = this.spec(agentId)?.name ?? "The agent";
    if (!choice || !found) throw new Error(`${name} doesn't offer that model now.`);
    if (choice.current === model) return found.name;
    const answer = choice.option
      ? await this.ask(agentId, "session/set_config_option", {
          sessionId,
          configId: choice.option,
          value: model,
        })
      : await this.ask(agentId, "session/set_model", { sessionId, modelId: model });
    if (answer.error)
      throw new Error(`${name} couldn't use ${found.name}: ${answer.error.message}`);
    return found.name;
  }

  /** Stop a conversation's work. An agent that doesn't listen is closed. */
  private stopWork(sessionId: string): void {
    const s = this.sessions.get(sessionId);
    const run = s && this.running.get(s.agent);
    if (!s?.busy || !run) return;
    this.clearQueued(s);
    this.cancelTurn(sessionId, s);
  }

  /** Interrupt the agent's current turn; close it if it doesn't stop. */
  private cancelTurn(sessionId: string, s: Live): void {
    const run = this.running.get(s.agent);
    if (!s.busy || !run) return;
    run.link.send({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId } });
    // It may be waiting for one of these.
    this.dropQuestions(sessionId);
    this.notifications.removePermissions(sessionId);
    this.announce();
    clearTimeout(s.stopTimer);
    s.stopTimer = setTimeout(() => {
      if (this.sessions.get(sessionId) === s && s.busy) run.link.stop();
    }, this.opts.stopMs ?? STOP_MS);
    s.stopTimer.unref?.();
  }

  /** Messages waiting their turn are cancelled along with the work. */
  private clearQueued(s: Live): void {
    if (!s.queued.length) return;
    const dropped = s.queued.splice(0);
    const cancelled: RpcMessage = { result: { stopReason: "cancelled" } };
    for (const item of dropped) {
      this.pending.delete(item.id);
      const { pending } = item;
      if (pending.done) pending.done(cancelled);
      else {
        if (
          pending.client &&
          pending.clientId !== null &&
          this.clients.has(pending.client.device.id)
        )
          pending.client.device.send({ jsonrpc: "2.0", id: pending.clientId, ...cancelled });
        s.prompts = Math.max(0, s.prompts - 1);
        s.busy = s.prompts > 0;
      }
    }
    this.announce();
  }

  /** Send a queued message now: put it first, and interrupt what the agent is doing. */
  private steer(client: Client, clientId: RpcId, params: unknown): void {
    const p = (params ?? {}) as { sessionId?: unknown; messageId?: unknown };
    const sessionId = typeof p.sessionId === "string" ? p.sessionId : "";
    const messageId = typeof p.messageId === "string" ? p.messageId : "";
    const s = sessionId ? this.sessions.get(sessionId) : undefined;
    const at =
      s && messageId ? s.queued.findIndex((q) => messageIdOf(q.pending.params) === messageId) : -1;
    if (!s || at < 0) {
      client.device.send({ jsonrpc: "2.0", id: clientId, result: { steered: false } });
      return;
    }
    if (at > 0) {
      const [item] = s.queued.splice(at, 1);
      s.queued.unshift(item);
    }
    this.cancelTurn(sessionId, s);
    client.device.send({ jsonrpc: "2.0", id: clientId, result: { steered: true } });
  }

  /** Stop asking this conversation's questions, or only the hub's own. */
  private dropQuestions(sessionId: string, onlyOwn = false): void {
    for (const p of [...this.permissions.values()])
      if (p.sessionId === sessionId && (p.own || !onlyOwn)) this.dropQuestion(p);
  }

  private dropQuestion(p: Permission): void {
    if (!this.permissions.delete(p.key)) return;
    if (p.own) p.own(null);
    else
      this.running.get(p.agent)?.link.send({
        jsonrpc: "2.0",
        id: p.agentId,
        result: p.form ? { action: "cancel" } : { outcome: { outcome: "cancelled" } },
      });
    for (const [client, requestId] of p.sentTo) {
      if (p.form)
        client.device.send({
          jsonrpc: "2.0",
          method: "_karm/form_resolved",
          params: {
            sessionId: p.sessionId,
            formId: p.key,
            toolCallId: p.params?.toolCallId,
            result: { action: "cancel" },
            by: "Karm",
          },
        });
      else
        client.device.send({
          jsonrpc: "2.0",
          method: "_karm/permission_resolved",
          params: {
            sessionId: p.sessionId,
            requestId,
            toolCallId: p.params?.toolCall?.toolCallId,
          },
        });
    }
    this.clearNotification(p.notificationId);
    if (p.notificationId) this.notifications.remove(p.notificationId);
    this.announce();
  }

  /** Open a conversation in its agent, unless it is already. */
  private async openFor(sessionId: string, agentId?: string, folder?: string): Promise<void> {
    if (this.sessions.has(sessionId)) return;
    const { id, init } = await this.readyAgent(agentId ?? this.knownOwner.get(sessionId));
    const cwd = folder ?? this.opts.workFolder();
    const projectId = this.cards?.projectOf(sessionId);
    const { servers } = this.projectTools(init, projectId, id, sessionId);
    const answer = await this.ask(id, "session/load", { sessionId, cwd, mcpServers: servers });
    if (answer.error) throw new Error(`Couldn't open its conversation: ${answer.error.message}`);
    this.session(sessionId, id).cwd ??= cwd;
  }

  /** A message of the hub's own, on the person's behalf. */
  private say(sessionId: string, prompt: Said[], from = "the board"): void {
    const agentId = this.sessions.get(sessionId)?.agent;
    if (!agentId) return this.turnEnded(sessionId, { error: { message: "it closed" } });
    const s = this.session(sessionId, agentId);
    const queued = s.prompts > 0;
    this.promptStarted(sessionId, prompt, undefined, undefined, from);
    const answer = new Promise<RpcMessage>((done) => {
      const run = this.running.get(agentId);
      if (!run) return done({ error: { code: -32000, message: "agent stopped" } });
      const id = this.nextId("h");
      const params = { sessionId, prompt };
      const pending: Pending = {
        agent: agentId,
        client: null,
        clientId: null,
        method: "session/prompt",
        params,
        done,
      };
      this.pending.set(id, pending);
      if (queued) s.queued.push({ id, pending });
      else run.link.send({ jsonrpc: "2.0", id, method: "session/prompt", params });
    });
    void answer.then((msg) => {
      this.promptEnded(sessionId, msg);
      if (!this.isViewed(sessionId)) this.maybeIdle(sessionId);
    });
  }

  /** Mark a conversation busy, and show the message on (other) devices viewing it. */
  private promptStarted(
    sessionId: string,
    prompt: Array<{ type: string }>,
    from?: Client,
    messageId?: string,
    /** Who says it, if it isn't a device. */
    source?: string,
  ): void {
    const s = this.sessions.get(sessionId);
    if (!s) return;
    if (!s.prompts) {
      s.answer = "";
      s.notified = false;
    }
    s.prompts++;
    s.busy = true;
    for (const block of prompt)
      this.broadcast(
        sessionId,
        {
          jsonrpc: "2.0",
          method: "session/update",
          params: {
            sessionId,
            update: { sessionUpdate: "user_message_chunk", content: block },
            _meta: { karm: { from: from?.device.name ?? source, messageId } },
          },
        },
        from,
      );
    this.announce();
  }

  private sayAccepted(client: Client, messageId: string): void {
    client.device.send({ jsonrpc: "2.0", method: "_karm/accepted", params: { messageId } });
  }

  private promptEnded(sessionId: string, answer: RpcMessage): void {
    const s = this.sessions.get(sessionId);
    if (!s) return; // its agent stopped; agentGone has dealt with it
    clearTimeout(s.stopTimer);
    s.stopTimer = undefined;
    // A queued message starts now: busy until the last one is done.
    const wasBusy = s.busy;
    s.prompts = Math.max(0, s.prompts - 1);
    s.busy = s.prompts > 0;
    if (!s.busy) {
      this.turnEnded(sessionId, {
        error: answer.error,
        stopReason: answer.result?.stopReason,
        answer: s.answer,
      });
      if (wasBusy) {
        this.announceTurnDone(sessionId, answer);
        this.notifyTurnDone(sessionId, answer);
      }
    } else {
      this.startNextPrompt(s);
    }
    this.announce();
  }

  /** Send a conversation's next queued prompt to its agent. */
  private startNextPrompt(s: Live): void {
    const next = s.queued.shift();
    if (!next) return;
    const run = this.running.get(next.pending.agent);
    if (run) {
      // The next message's answer (and notification) start fresh.
      s.answer = "";
      s.notified = false;
      run.link.send({
        jsonrpc: "2.0",
        id: next.id,
        method: next.pending.method,
        params: next.pending.params,
      });
      return;
    }
    // The agent stopped just now; fail this one like the others.
    this.pending.delete(next.id);
    const error = { code: -32000, message: "agent stopped" };
    const { pending } = next;
    if (pending.done) pending.done({ error });
    else {
      if (pending.client && pending.clientId !== null && this.clients.has(pending.client.device.id))
        pending.client.device.send({ jsonrpc: "2.0", id: pending.clientId, error });
      this.promptEnded(s.id, { error });
    }
  }

  /** Tell the person an agent finished, unless it already notified them itself. */
  private notifyTurnDone(sessionId: string, answer: RpcMessage): void {
    const s = this.sessions.get(sessionId);
    const explicit = s?.notified ?? false;
    if (s) s.notified = false;
    const stopReason = answer.result?.stopReason as string | undefined;
    if (!answer.error && stopReason === "cancelled") return;
    const agentId = s?.agent ?? this.knownOwner.get(sessionId);
    const name = this.spec(agentId)?.name.replace(/ \([^)]*\)$/, "") ?? "Your agent";
    const error = answer.error?.message as string | undefined;
    const said = preview(s?.answer ?? "");
    if (error) {
      this.notify({
        title: `${name} stopped`,
        body: preview(error),
        kind: "turn_done",
        sessionId,
        ...(agentId ? { agent: agentId } : {}),
      });
      return;
    }
    if (stopReason && stopReason !== "end_turn") {
      // An early stop is still a failure for the person waiting; an earlier
      // notify_user doesn't cover it.
      this.notify({
        title: `${name} stopped early`,
        body: said || "Open the conversation to see how far it got.",
        kind: "turn_done",
        sessionId,
        ...(agentId ? { agent: agentId } : {}),
      });
      return;
    }
    if (explicit) return;
    this.notify({
      title: `${name} finished`,
      body: said || "Open the conversation to see what it said.",
      kind: "turn_done",
      sessionId,
      ...(agentId ? { agent: agentId } : {}),
    });
  }

  private turnEnded(sessionId: string, end: TurnEnd): void {
    this.cards?.turnEnded(sessionId, end);
    this.scheduled?.turnEnded(sessionId, end);
  }

  /** Tell every device what changed about the scheduled tasks. */
  private announceScheduled(params: TaskNews): void {
    for (const c of this.clients.values())
      c.device.send({ jsonrpc: "2.0", method: "_karm/scheduled", params });
  }

  /** Take down a system notification on devices, e.g. after its approval was answered. */
  private clearNotification(notificationId?: string): void {
    if (!notificationId) return;
    for (const c of this.clients.values())
      c.device.send({
        jsonrpc: "2.0",
        method: "_karm/notification_cleared",
        params: { notificationId },
      });
  }

  /** Tell every device a turn finished, so background tabs can show ready. */
  private announceTurnDone(sessionId: string, answer: RpcMessage): void {
    const error = answer.error ? { code: answer.error.code, message: answer.error.message } : null;
    const params = {
      sessionId,
      stopReason: answer.result?.stopReason ?? null,
      error,
    };
    for (const c of this.clients.values())
      c.device.send({ jsonrpc: "2.0", method: "_karm/turn_done", params });
  }

  /** Tell every device a board changed; those showing it fetch it again. */
  private announceBoard(projectId: string): void {
    this.noteWaiting(projectId);
    const cards = this.cards?.counts(projectId);
    for (const c of this.clients.values())
      c.device.send({ jsonrpc: "2.0", method: "_karm/board", params: { projectId, cards } });
  }

  /** Changes on an organization's project that nobody allowed or refused for a while: say so once. */
  private noteWaiting(projectId: string): void {
    const project = this.opts.projects?.list().find((p) => p.id === projectId);
    const waits = () => !!this.team?.status(projectId)?.waiting;
    const before = this.waitingFor.get(projectId);
    if (!project || !this.asksApp(projectId) || !waits()) {
      clearTimeout(before?.timer);
      this.clearNotification(before?.notificationId);
      this.waitingFor.delete(projectId);
      return;
    }
    if (before) return;
    const entry: { timer: NodeJS.Timeout; notificationId?: string } = {
      timer: setTimeout(() => {
        if (this.waitingFor.get(projectId) !== entry || !waits()) return;
        entry.notificationId = this.notify({
          title: "An agent's changes wait for your OK",
          body: `Open Karm to allow or deny them. Project: ${project.name}`,
          kind: "organization",
        }).id;
      }, this.opts.waitingMs ?? WAITING_MS),
    };
    entry.timer.unref?.();
    this.waitingFor.set(projectId, entry);
  }

  private projectList(): unknown[] {
    return (this.opts.projects?.list() ?? []).map((p) =>
      this.shown(this.cards ? this.cards.withCounts(p) : p),
    );
  }

  /** A project as devices see it: how sharing is going, not the board's key. */
  private shown(project: Project): unknown {
    const { shared, ...rest } = project;
    return shared ? { ...rest, shared: this.team?.status(project.id) } : rest;
  }

  /**
   * Delete a conversation for good: with the agent's own session/delete when
   * it has one, else (Claude Code) by removing its transcript. Not while it's
   * working; anyone viewing it is told it ended.
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private async deleteSession(client: Client | null, params: any): Promise<void> {
    const sessionId = String(params?.sessionId ?? "");
    if (!sessionId) throw new Error("which conversation?");
    const agentId =
      this.sessions.get(sessionId)?.agent ??
      this.knownOwner.get(sessionId) ??
      (params?._meta?.karm?.agent as string | undefined) ??
      this.defaultAgent()?.id;
    if (!agentId) throw new Error("no agent");
    const live = this.sessions.get(sessionId);
    if (live?.busy) throw new Error("It's working right now. Stop it first.");

    // Tell every other device, then close it in the agent. Even a device
    // looking at another tab may have this conversation open in its tab strip.
    for (const c of this.clients.values()) {
      if (c.session === sessionId) c.session = null;
      if (c !== client)
        c.device.send({
          jsonrpc: "2.0",
          method: "_karm/session_ended",
          params: { sessionId, agent: agentId, reason: "This conversation was deleted" },
        });
    }
    for (const [key, perm] of this.permissions) {
      if (perm.sessionId !== sessionId) continue;
      this.permissions.delete(key);
      perm.own?.(null);
      this.clearNotification(perm.notificationId);
    }
    this.notifications.removePermissions(sessionId);
    this.drive?.forget(sessionId);
    const run = this.ensure(agentId);
    const init = run ? await run.ready : null;
    const caps = init?.result?.agentCapabilities?.sessionCapabilities ?? {};
    if (live && run && caps.close) await this.ask(agentId, "session/close", { sessionId });
    if (live) {
      clearTimeout(live.idleTimer);
      clearTimeout(live.stopTimer);
      this.sessions.delete(sessionId);
    }

    if (caps.delete) {
      const answer = await this.ask(agentId, "session/delete", { sessionId });
      if (answer.error) throw new Error(answer.error.message);
    } else if (!(await this.opts.deleteTranscript?.(agentId, sessionId))) {
      throw new Error(`${this.spec(agentId)?.name ?? "This agent"} can't delete conversations`);
    }
    this.forget(sessionId);
  }

  /** A conversation nobody asked for any more, e.g. its agent took too long to start. */
  private async discard(sessionId: string): Promise<void> {
    try {
      await this.deleteSession(null, { sessionId });
    } catch {
      // Its agent keeps no trace of a conversation that said nothing, or can't delete.
      this.forget(sessionId);
    }
  }

  private forget(sessionId: string): void {
    this.knownOwner.delete(sessionId);
    const token = this.tokens.get(sessionId);
    if (token) this.grants.delete(token);
    this.tokens.delete(sessionId);
    this.withPages.delete(sessionId);
    this.cards?.forgetConversation(sessionId);
    this.scheduled?.forgetConversation(sessionId);
    if (this.opts.projects?.forgetConversation(sessionId)) this.announceProjects();
    this.announce();
  }

  /** Cards and messages with these words in them. */
  private async search(query: unknown) {
    const words = wordsOf(query);
    const { projects, boards, messages } = this.opts;
    const claude = this.opts.agents().find((a) => a.id.startsWith("claude-code"))?.id;
    return {
      cards: projects && boards ? searchCards(projects.list(), boards, words) : [],
      messages: ((claude && (await messages?.search(words))) || []).map((hit) => ({
        ...hit,
        agent: this.knownOwner.get(hit.sessionId) ?? claude,
      })),
    };
  }

  /** Projects: read, or change and tell every device. */
  private projectRequest(client: Client, msg: RpcMessage): void {
    const store = this.opts.projects;
    const params = msg.params ?? {};
    const reply = (answer: Partial<RpcMessage>) =>
      client.device.send({ jsonrpc: "2.0", id: msg.id, ...answer });
    try {
      if (!store) throw new Error("Projects aren't available on this computer.");
      switch (msg.method) {
        case "_karm/projects/list":
          return reply({ result: { projects: this.projectList() } });
        case "_karm/projects/access":
          return reply({ result: this.access.settings() });
        case "_karm/projects/change_access":
          reply({ result: this.access.change(params) });
          break;
        case "_karm/projects/accounts":
          return reply({ result: { accounts: store.accounts() } });
        case "_karm/projects/folders":
          return reply({
            result: listFolders(params.path, { cwd: this.opts.workFolder() }),
          });
        case "_karm/projects/linked": {
          const coordinate = String(params.coordinate ?? "");
          const project = store.list().find((p) => p.shared?.coordinate === coordinate);
          return reply({ result: project ? { project: this.shown(project) } : {} });
        }
        case "_karm/projects/context":
          return reply({ result: store.readContext(params.id) });
        case "_karm/projects/save_context":
          return reply({ result: store.writeContext(params.id, params.text, params.version) });
        case "_karm/projects/save":
          reply({ result: { project: this.shown(store.save(params.project ?? {})) } });
          break;
        case "_karm/projects/link_shared": {
          const linked = store.linkShared(params.project ?? {}, {
            coordinate: String(params.coordinate ?? ""),
            key: String(params.key ?? ""),
            ...(params.org ? { org: String(params.org) } : {}),
          });
          reply({
            result: { project: this.shown(linked.project), created: linked.created },
          });
          break;
        }
        case "_karm/projects/delete":
          store.remove(params.id);
          this.team?.forget(String(params.id));
          this.cards?.removeProject(params.id);
          this.access.forget(String(params.id));
          reply({ result: {} });
          break;
        case "_karm/projects/keep":
          reply({ result: { project: this.shown(store.keep(params.id, params.conversation)) } });
          break;
        case "_karm/projects/unkeep":
          reply({ result: { project: this.shown(store.unkeep(params.id, params.sessionId)) } });
          break;
        default:
          return reply({ error: { code: -32601, message: "Method not found" } });
      }
      this.announceProjects();
    } catch (e) {
      reply({ error: { code: -32000, message: (e as Error).message } });
    }
  }

  private announceProjects(): void {
    const projects = this.projectList();
    for (const c of this.clients.values())
      c.device.send({ jsonrpc: "2.0", method: "_karm/projects", params: { projects } });
  }

  /** Which agent a request is for: the conversation's, the one asked for, or the default. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private agentFor(params: any): string | undefined {
    const sid = params?.sessionId as string | undefined;
    const known = sid ? this.sessions.get(sid)?.agent : undefined;
    if (known) return known;
    const asked = params?._meta?.karm?.agent as string | undefined;
    if (asked && this.spec(asked)) return asked;
    return this.defaultAgent()?.id;
  }

  /** Answer with the default agent's capabilities, plus the agents on offer. */
  private initialize(client: Client, clientId: RpcId): void {
    const def = this.defaultAgent();
    const run = def ? this.ensure(def.id) : null;
    const reply = (init: RpcMessage | null) => {
      if (!this.clients.has(client.device.id)) return;
      const result = init?.result ?? { protocolVersion: 1, agentCapabilities: {} };
      client.device.send({
        jsonrpc: "2.0",
        id: clientId,
        result: {
          ...result,
          agentCapabilities: {
            ...result.agentCapabilities,
            // The hub lists and reopens across agents.
            loadSession: true,
            sessionCapabilities: { ...result.agentCapabilities?.sessionCapabilities, list: {} },
          },
          _meta: { ...result._meta, karm: { agents: this.agentsInfo(), messageIds: true } },
        },
      });
    };
    if (!run) return reply(null);
    void run.ready.then((init) => reply(init.error ? null : init));
  }

  /** Ask every agent for its conversations and merge the answers. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private list(client: Client, clientId: RpcId, params: any): void {
    const agents = this.opts.agents();
    const job: ListJob = {
      client,
      clientId,
      waitingFor: new Set(),
      sessions: [],
      timer: setTimeout(() => this.finishList(job), this.opts.listTimeoutMs ?? 8000),
      done: false,
    };
    for (const a of agents) {
      const run = this.ensure(a.id);
      if (!run) continue;
      job.waitingFor.add(a.id);
      void run.ready.then((init) => {
        const caps = init.result?.agentCapabilities;
        if (init.error || !caps?.sessionCapabilities?.list || this.running.get(a.id) !== run)
          return this.listAnswered(job, a.id, []);
        const id = this.nextId("l");
        this.pending.set(id, {
          agent: a.id,
          client,
          clientId: null,
          method: "session/list",
          params,
          list: job,
        });
        run.link.send({ jsonrpc: "2.0", id, method: "session/list", params: params ?? {} });
      });
    }
    if (job.waitingFor.size === 0) this.finishList(job);
  }

  private listAnswered(job: ListJob, agentId: string, sessions: Array<Record<string, unknown>>) {
    if (job.done || !job.waitingFor.delete(agentId)) return;
    for (const s of sessions) job.sessions.push({ ...s, _agent: agentId });
    if (job.waitingFor.size === 0) this.finishList(job);
  }

  private finishList(job: ListJob): void {
    clearTimeout(job.timer);
    if (job.done) return;
    job.done = true;
    if (!this.clients.has(job.client.device.id)) return;
    const live = new Map(this.live().map((l) => [l.sessionId, l]));
    const sessions = job.sessions.map(({ _agent, ...s }) => {
      const sid = String(s.sessionId);
      // Remember whose it is, so opening it goes to the right agent.
      const known = this.sessions.get(sid);
      if (!known) this.knownOwner.set(sid, String(_agent));
      return {
        ...s,
        _meta: { ...(s._meta as object), karm: { agent: _agent, ...live.get(sid) } },
      };
    });
    job.client.device.send({ jsonrpc: "2.0", id: job.clientId, result: { sessions } });
  }

  /** Conversations seen in a list but not open: which agent they belong to. */
  private readonly knownOwner = new Map<string, string>();

  /** A device answered a permission question. The first answer counts. */
  private permissionAnswered(client: Client, msg: RpcMessage): void {
    const asked = this.asked.get(String(msg.id));
    if (asked) {
      if (asked.client === client) asked.done(msg);
      return;
    }
    for (const p of this.permissions.values()) {
      if (p.sentTo.get(client) !== msg.id) continue;
      // A device that has moved to another conversation (or Start fresh)
      // doesn't get to cancel this one's question for everyone else.
      if (client.session !== p.sessionId) return;
      // An older app doesn't know elicitation/create and answers with an error.
      // That device just can't show the form; keep waiting for the others.
      if (p.form && msg.error) {
        p.sentTo.delete(client);
        return;
      }
      this.permissions.delete(p.key);
      this.clearNotification(p.notificationId);
      if (p.notificationId) this.notifications.remove(p.notificationId);
      if (![...this.permissions.values()].some((x) => x.sessionId === p.sessionId))
        this.notifications.removePermissions(p.sessionId);
      const formAnswer = p.form ? formResult(msg.result, msg.error) : null;
      if (p.own) p.own({ option: msg.result?.outcome?.optionId ?? null, peer: peerOf(client) });
      else if (p.form)
        this.running.get(p.agent)?.link.send({
          jsonrpc: "2.0",
          id: p.agentId,
          result: formAnswer,
        });
      else
        this.running
          .get(p.agent)
          ?.link.send({ jsonrpc: "2.0", id: p.agentId, result: msg.result, error: msg.error });
      const optionId = msg.result?.outcome?.optionId ?? null;
      for (const [other, otherId] of p.sentTo) {
        if (other === client || !this.clients.has(other.device.id)) continue;
        if (p.form) {
          other.device.send({
            jsonrpc: "2.0",
            method: "_karm/form_resolved",
            params: {
              sessionId: p.sessionId,
              formId: p.key,
              toolCallId: p.params?.toolCallId,
              result: formAnswer,
              by: client.device.name,
            },
          });
          continue;
        }
        other.device.send({
          jsonrpc: "2.0",
          method: "_karm/permission_resolved",
          params: {
            sessionId: p.sessionId,
            requestId: otherId,
            toolCallId: p.params?.toolCall?.toolCallId,
            optionId,
            by: client.device.name,
          },
        });
      }
      this.announce();
      return;
    }
  }

  // ── agent → devices ────────────────────────────────────────────────────

  private fromAgent(agentId: string, msg: RpcMessage): void {
    const isResponse = msg.method === undefined && msg.id !== undefined && msg.id !== null;
    if (isResponse) return this.agentResponded(agentId, msg);

    if (msg.method && msg.id !== undefined && msg.id !== null) {
      if (msg.method === "session/request_permission") return this.askPermission(agentId, msg);
      if (msg.method === "elicitation/create") return this.askForm(agentId, msg);
      // We don't offer files or terminals to agents; they use their own tools.
      this.running.get(agentId)?.link.send({
        jsonrpc: "2.0",
        id: msg.id,
        error: { code: -32601, message: `${msg.method} is not supported by Karm` },
      });
      return;
    }

    if (msg.method === "session/update") {
      const sid = msg.params?.sessionId as string | undefined;
      if (!sid) return;
      const s = this.sessions.get(sid);
      if (s?.replayTo) {
        if (this.clients.has(s.replayTo.device.id)) s.replayTo.device.send(msg);
        return;
      }
      if (s) noteAnswer(s, msg.params.update);
      this.broadcast(sid, msg);
    }
  }

  private agentResponded(agentId: string, msg: RpcMessage): void {
    const id = String(msg.id);
    const p = this.pending.get(id);
    if (!p || p.agent !== agentId) return;
    this.pending.delete(id);

    if (p.method === "initialize") {
      const run = this.running.get(agentId);
      if (run) run.init = msg;
      (p.params.resolve as (m: RpcMessage) => void)(msg);
      return;
    }
    if (p.list) {
      this.listAnswered(p.list, agentId, msg.error ? [] : (msg.result?.sessions ?? []));
      return;
    }
    if (p.done) {
      p.done(msg);
      return;
    }
    // A new conversation gets the agent's defaults (your last-picked model…)
    // before the device sees it.
    if (p.method === "session/new" && !msg.error && msg.result?.sessionId) {
      this.models.note(agentId, msg.result);
      void this.applyDefaults(agentId, msg.result).then((result) =>
        this.finishResponse(agentId, p, { ...msg, result }),
      );
      return;
    }
    this.finishResponse(agentId, p, msg);
  }

  /**
   * Set an agent's remembered choices on a new conversation. Modes are left
   * alone: "do anything without asking" must never carry over by accident.
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private async applyDefaults(agentId: string, result: any): Promise<any> {
    const wanted = this.opts.defaults?.(agentId) ?? {};
    let options = result.configOptions as
      | Array<{
          id: string;
          category?: string;
          currentValue: string;
          options?: Array<{ value: string; options?: Array<{ value: string }> }>;
        }>
      | undefined;
    if (!options?.length) return result;
    for (const [configId, value] of Object.entries(wanted)) {
      const opt = options?.find((o) => o.id === configId);
      if (!opt || opt.category === "mode" || configId === "mode" || opt.currentValue === value)
        continue;
      const values = (opt.options ?? []).flatMap((o) => o.options ?? [o]).map((o) => o.value);
      if (!values.includes(value)) continue; // no longer offered
      const answer = await this.ask(agentId, "session/set_config_option", {
        sessionId: result.sessionId,
        configId,
        value,
      });
      if (answer.error) {
        this.opts.log?.(`couldn't set ${configId}=${value}: ${answer.error.message}`);
        continue;
      }
      options = answer.result?.configOptions ?? options;
    }
    return { ...result, configOptions: options };
  }

  /** Send the agent a request of the hub's own and wait for the answer. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private ask(agentId: string, method: string, params: any): Promise<RpcMessage> {
    const run = this.running.get(agentId);
    if (!run) return Promise.resolve({ error: { code: -32000, message: "agent stopped" } });
    return new Promise((done) => {
      const id = this.nextId("h");
      this.pending.set(id, { agent: agentId, client: null, clientId: null, method, params, done });
      run.link.send({ jsonrpc: "2.0", id, method, params });
    });
  }

  private finishResponse(agentId: string, p: Pending, msg: RpcMessage): void {
    const ok = !msg.error;
    switch (p.method) {
      case "session/new":
        if (ok && p.client && msg.result?.sessionId) {
          this.session(msg.result.sessionId, agentId).cwd = p.params?.cwd;
          this.view(p.client, msg.result.sessionId);
        }
        if (ok && msg.result?.sessionId) {
          const projectId = this.projectFor("session/new", p.params);
          this.forOthers.mine(msg.result.sessionId);
          this.belongsTo(projectId, msg.result.sessionId, p.tools);
        }
        break;
      case "session/load":
      case "session/resume": {
        const s = this.sessions.get(p.params.sessionId);
        if (s && s.replayTo === p.client) s.replayTo = null;
        if (ok && p.client) {
          this.session(p.params.sessionId, agentId).cwd ??= p.params?.cwd;
          this.view(p.client, p.params.sessionId);
          // Questions waiting for an answer are shown to whoever opens it.
          for (const perm of this.permissions.values())
            if (perm.sessionId === p.params.sessionId) this.showPermission(perm, p.client);
        } else if (!ok && s && !this.isViewed(s.id) && !s.busy) {
          this.sessions.delete(s.id);
        }
        break;
      }
      case "session/prompt":
        break; // answered below, after the device hears back
      case "session/set_config_option":
        if (ok && p.params?.configId !== "mode" && typeof p.params?.value === "string")
          this.opts.remember?.(agentId, p.params.configId, p.params.value);
        // Tell the other devices viewing it (the agent only tells whoever asked).
        if (ok && msg.result?.configOptions)
          this.broadcast(
            p.params.sessionId,
            {
              jsonrpc: "2.0",
              method: "session/update",
              params: {
                sessionId: p.params.sessionId,
                update: {
                  sessionUpdate: "config_option_update",
                  configOptions: msg.result.configOptions,
                },
              },
            },
            p.client ?? undefined,
          );
        break;
      case "session/close":
        this.sessions.delete(p.params?.sessionId);
        break;
    }

    if (p.client && p.clientId !== null && this.clients.has(p.client.device.id))
      p.client.device.send({ ...msg, id: p.clientId });
    if (p.method === "session/prompt") this.promptEnded(p.params?.sessionId, msg);
  }

  private askPermission(agentId: string, msg: RpcMessage): void {
    const sessionId = String(msg.params?.sessionId ?? "");
    // The tools we gave it ourselves don't need a question each time: the board,
    // and publishing and reading pages. Nor does what a scheduled task may do.
    const call = msg.params?.toolCall;
    if (
      (this.tokens.has(sessionId) && isKarmTool(call)) ||
      (this.withPages.has(sessionId) && isAllowedPagesTool(call)) ||
      this.taskMay(sessionId, call)
    ) {
      const allow = (msg.params.options as Array<{ kind: string; optionId: string }>)?.find(
        (o) => o.kind === "allow_once",
      );
      if (allow) {
        this.running.get(agentId)?.link.send({
          jsonrpc: "2.0",
          id: msg.id,
          result: { outcome: { outcome: "selected", optionId: allow.optionId } },
        });
        return;
      }
    }
    const perm: Permission = {
      key: this.nextId("perm"),
      agent: agentId,
      sessionId,
      agentId: msg.id!,
      params: msg.params,
      sentTo: new Map(),
    };
    const what = typeof call?.title === "string" ? call.title.trim() : "";
    this.show(perm, what ? `Wants to run: ${what}` : "Open Karm to answer its question.");
  }

  /** An ACP `elicitation/create` form, e.g. opencode's question tool with choices. */
  private askForm(agentId: string, msg: RpcMessage): void {
    const params = msg.params ?? {};
    const sessionId = String(params.sessionId ?? "");
    const decline = () =>
      this.running.get(agentId)?.link.send({
        jsonrpc: "2.0",
        id: msg.id,
        result: { action: "decline" },
      });
    if (!sessionId || (params.mode && params.mode !== "form")) return decline();
    const perm: Permission = {
      key: this.nextId("form"),
      agent: agentId,
      sessionId,
      agentId: msg.id!,
      params,
      form: true,
      sentTo: new Map(),
    };
    this.show(perm, formSummary(params));
  }

  /** Put a question to the person: on the devices viewing its conversation, and as a notification. */
  private show(perm: Permission, body: string): void {
    const { sessionId, agent } = perm;
    const form = !!perm.form;
    this.permissions.set(perm.key, perm);
    for (const c of this.clients.values())
      if (c.session === sessionId) this.showPermission(perm, c);
    perm.notificationId = this.notify({
      title: form
        ? `${this.shortName(agent)} has a question`
        : `${this.shortName(agent)} needs your approval`,
      body,
      kind: form ? "question" : "permission",
      sessionId,
      agent,
    }).id;
    this.cards?.waiting(sessionId);
    this.announce();
  }

  private shortName(agentId: string): string {
    return this.spec(agentId)?.name.replace(/ \([^)]*\)$/, "") ?? "Your agent";
  }

  // ── the person's Drive ─────────────────────────────────────────────────

  /** A question of Karm's own about what an agent wants. Never answered for the person. */
  private askOwn(
    sessionId: string,
    q: Question,
    /** What the answers are called, when it isn't about the person's Drive. */
    names?: { once: string; always: string },
  ): { answer: Promise<Answer | null>; drop(): void } {
    const agent = this.sessions.get(sessionId)?.agent;
    if (!agent) throw new Error("This conversation isn't open in Karm.");
    const key = this.nextId("perm");
    const title = `${this.shortName(agent)} wants to ${q.wants}`;
    let own!: (answer: Answer | null) => void;
    const answer = new Promise<Answer | null>((done) => (own = done));
    const perm: Permission = {
      key,
      agent,
      sessionId,
      agentId: key,
      params: {
        sessionId,
        toolCall: {
          toolCallId: `karm-${key}`,
          title,
          kind: "other",
          rawInput: { path: q.detail },
        },
        options: [
          { optionId: "once", name: names?.once ?? "Allow once", kind: "allow_once" },
          ...(q.always
            ? [
                {
                  optionId: "always",
                  name: names?.always ?? "Always in this conversation",
                  kind: "allow_always",
                },
              ]
            : []),
          { optionId: "no", name: "Deny", kind: "reject_once" },
        ],
        // Tells the app that a yes also lets this conversation use its login for Drive.
        // `named`: the app shows what the answers are called, as they mean something else here.
        _meta: { karm: names ? { named: true } : { drive: true } },
      },
      sentTo: new Map(),
      own,
    };
    this.show(perm, `Wants to ${q.wants}`);
    return { answer, drop: () => this.dropQuestion(perm) };
  }

  /** The login of the Karm app on the device that said yes. */
  private loginOf(sessionId: string, peer: string): DriveLogin {
    const ask = async (what: string, params: object, ms: number) => {
      const client = [...this.clients.values()].reverse().find((c) => peerOf(c) === peer);
      if (!client) throw new NotAllowedHere("The device that allowed this isn't connected now.");
      const answer = await this.askDevice(
        client,
        `_karm/drive/${what}`,
        { sessionId, ...params },
        ms,
      );
      if (!answer.error) return answer.result;
      const { code, message } = answer.error;
      if (code === -32601)
        throw new Error(
          "Karm on the device that allowed this is too old. Update it and try again.",
        );
      const text = message.replace(/^(Error: )+/, "");
      throw /not allowed here/i.test(text) ? new NotAllowedHere(text) : new Error(text);
    };
    return {
      account: async () => String((await ask("account", {}, SIGN_IN_MS)).pubkey),
      openKey: async (event) => String((await ask("key", { event }, SIGN_MS)).key),
      authorize: async (verb, hash) => (await ask("authorize", { verb, hash }, SIGN_MS)).event,
    };
  }

  /** Have one of the person's apps bring an organization's project up to date. */
  private async askApp(projectId: string, enough: () => boolean): Promise<void> {
    const clients = [...this.clients.values()].reverse();
    let why = "Open Karm, signed in to your account: it's what reaches the organization.";
    let reached = false;
    for (const client of clients) {
      const { error } = await this.askDevice(client, "_karm/org/sync", { projectId }, SYNC_MS);
      if (!error && enough()) return;
      if (!error) reached = true;
      else if (error.code !== -32601) why = error.message.replace(/^(Error: )+/, "");
    }
    if (!reached) throw new Error(why);
  }

  /** Ask one device something and wait for its answer. */
  private askDevice(
    client: Client,
    method: string,
    params: object,
    ms: number,
  ): Promise<RpcMessage> {
    return new Promise((resolve) => {
      const id = this.nextId("k");
      const done = (msg: RpcMessage) => {
        clearTimeout(timer);
        this.asked.delete(id);
        resolve(msg);
      };
      const timer = setTimeout(
        () => done({ error: { code: -32000, message: "The Karm app didn't answer in time." } }),
        ms,
      );
      timer.unref?.();
      this.asked.set(id, { client, done });
      client.device.send({ jsonrpc: "2.0", id, method, params });
    });
  }

  private taskMay(sessionId: string, call: Parameters<typeof allowedUnasked>[2]): boolean {
    const may = this.scheduled?.mayIn(sessionId);
    const folder = this.sessions.get(sessionId)?.cwd;
    return !!may && !!folder && allowedUnasked(may, folder, call);
  }

  private showPermission(perm: Permission, client: Client): void {
    if (perm.sentTo.has(client)) return;
    const id = this.nextId("p");
    perm.sentTo.set(client, id);
    const params = perm.form
      ? {
          ...perm.params,
          _meta: {
            ...(perm.params?._meta ?? {}),
            karm: { ...(perm.params?._meta?.karm ?? {}), formId: perm.key },
          },
        }
      : perm.params;
    client.device.send({
      jsonrpc: "2.0",
      id,
      method: perm.form ? "elicitation/create" : "session/request_permission",
      params,
    });
  }

  // ── bookkeeping ────────────────────────────────────────────────────────

  private session(id: string, agent: string): Live {
    let s = this.sessions.get(id);
    if (!s) {
      s = { id, agent, busy: false, prompts: 0, queued: [], answer: "", replayTo: null };
      this.sessions.set(id, s);
    }
    clearTimeout(s.idleTimer);
    return s;
  }

  private isViewed(sessionId: string): boolean {
    return [...this.clients.values()].some((c) => c.session === sessionId);
  }

  /** Point a device at a conversation (or none), and tidy up the one it left. */
  private view(client: Client, sessionId: string | null): void {
    const left = client.session;
    client.session = sessionId;
    if (left && left !== sessionId) {
      // A question it was shown is sent again when it opens that conversation
      // again, since the app starts with an empty conversation view.
      for (const perm of this.permissions.values())
        if (perm.sessionId === left) perm.sentTo.delete(client);
      this.maybeIdle(left);
    }
    this.announce();
  }

  private detach(client: Client): void {
    if (!this.clients.delete(client.device.id)) return;
    for (const p of this.pending.values()) if (p.client === client) p.client = null;
    for (const perm of this.permissions.values()) perm.sentTo.delete(client);
    for (const a of [...this.asked.values()])
      if (a.client === client)
        a.done({ error: { code: -32000, message: "The device that allowed this disconnected." } });
    for (const s of this.sessions.values()) if (s.replayTo === client) s.replayTo = null;
    if (client.session) this.maybeIdle(client.session);
    this.announce();
  }

  /**
   * Close a conversation in its agent once nobody has looked at it for a
   * while and it isn't doing anything: each open one can cost a process on
   * this computer. It can always be opened again from the list.
   */
  private maybeIdle(sessionId: string): void {
    const s = this.sessions.get(sessionId);
    if (!s) return;
    clearTimeout(s.idleTimer);
    s.idleTimer = setTimeout(
      () => {
        const waiting = [...this.permissions.values()].some((p) => p.sessionId === sessionId);
        const run = this.running.get(s.agent);
        if (this.isViewed(sessionId) || s.busy || waiting || !run) return;
        const id = this.nextId("close");
        this.pending.set(id, {
          agent: s.agent,
          client: null,
          clientId: null,
          method: "session/close",
          params: { sessionId },
        });
        run.link.send({ jsonrpc: "2.0", id, method: "session/close", params: { sessionId } });
      },
      this.opts.idleCloseMs ?? 15 * 60_000,
    );
    s.idleTimer.unref?.();
  }

  private broadcast(sessionId: string, msg: RpcMessage, except?: Client): void {
    for (const c of this.clients.values())
      if (c.session === sessionId && c !== except) c.device.send(msg);
  }

  /** Tell every device which conversations are open, busy or waiting. */
  private announce(): void {
    const msg: RpcMessage = {
      jsonrpc: "2.0",
      method: "_karm/live",
      params: { sessions: this.live() },
    };
    for (const c of this.clients.values()) c.device.send(msg);
  }

  /** "." (or no folder) means the work folder set on the computer right now. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private withWorkFolder(params: any): any {
    if (!params || typeof params !== "object") return params;
    let out = params;
    if (params.cwd === "." || (params.cwd === undefined && "mcpServers" in params))
      out = { ...params, cwd: this.opts.workFolder() };
    // A conversation picked from the list: route it to the agent it came from.
    const sid = out.sessionId as string | undefined;
    if (sid && !this.sessions.has(sid) && !out._meta?.karm?.agent && this.knownOwner.has(sid))
      out = { ...out, _meta: { ...out._meta, karm: { agent: this.knownOwner.get(sid) } } };
    return out;
  }
}

const callKey = (token: string, id: unknown) => `${token} ${JSON.stringify(id)}`;

/** A device's reply to an `elicitation/create` request, in the shape ACP expects. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function formResult(result: any, error: unknown): Record<string, unknown> {
  if (error) return { action: "cancel" };
  if (!result || typeof result !== "object") return { action: "cancel" };
  if (result.action === "accept")
    return {
      action: "accept",
      content: result.content && typeof result.content === "object" ? result.content : {},
    };
  if (result.action === "decline") return { action: "decline" };
  return { action: "cancel" };
}

/** A short line for a form question's notification, from its first field. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function formSummary(params: any): string {
  const props = params?.requestedSchema?.properties;
  if (props && typeof props === "object") {
    const keys = Object.keys(props).filter(
      (key) => !(key.endsWith("_custom") && Object.hasOwn(props, key.slice(0, -"_custom".length))),
    );
    for (const key of keys) {
      const field = props[key];
      if (!field || typeof field !== "object") continue;
      const text =
        typeof field.description === "string" && field.description.trim()
          ? field.description.trim()
          : typeof field.title === "string" && field.title.trim()
            ? field.title.trim()
            : "";
      if (!text) continue;
      return keys.length > 1 ? `${text} (+${keys.length - 1} more)` : text;
    }
  }
  if (typeof params?.message === "string" && params.message.trim()) return params.message.trim();
  return "Open Karm to answer its question.";
}

const peerOf = (c: Client): string => c.device.peer ?? c.device.id;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function messageIdOf(params: any): string | undefined {
  const id = params?._meta?.karm?.messageId as unknown;
  return typeof id === "string" && id && id.length <= 64 ? id : undefined;
}

/** The start of an answer, on one line, for a notification. */
function preview(text: string): string {
  // In conversation mode the agent sums up its answer to be read aloud: that's the best line.
  const spoken = /<spoken>([\s\S]*?)(<\/spoken>|$)/.exec(text)?.[1].trim();
  const oneLine = (spoken || text)
    .replace(/<\/?spoken>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return oneLine.length > 240 ? `${oneLine.slice(0, 239)}…` : oneLine;
}

/** Keep what the agent said last (see Live.answer). */
function noteAnswer(
  s: Live,
  update: { sessionUpdate?: string; content?: { type?: string; text?: string } } | undefined,
): void {
  if (update?.sessionUpdate === "tool_call") s.answer = "";
  else if (update?.sessionUpdate === "agent_message_chunk" && update.content?.type === "text")
    s.answer += update.content.text ?? "";
}
