import { JsonRpcPeer, type RpcParams } from "./jsonrpc";

/** The ACP protocol version this client speaks. */
export const ACP_PROTOCOL_VERSION = 1;

export type StopReason = "end_turn" | "max_tokens" | "max_turn_requests" | "refusal" | "cancelled";

export interface ToolCallInfo {
  toolCallId: string;
  title?: string;
  kind?: string;
  status?: "pending" | "in_progress" | "completed" | "failed";
  /** The tool's raw input, e.g. `{ command: "pnpm test" }` for a shell command. */
  rawInput?: Record<string, unknown>;
}

export interface PermissionOption {
  optionId: string;
  name: string;
  kind: "allow_once" | "allow_always" | "reject_once" | "reject_always";
}

export interface PermissionRequest {
  toolCallId?: string;
  /** What the agent wants to do, e.g. "Run `pnpm test`". */
  title?: string;
  kind?: string;
  rawInput?: Record<string, unknown>;
  options: PermissionOption[];
  sessionId?: string;
  /** Karm's own question about Formstr Drive: a yes uses this device's login. */
  drive?: boolean;
  /** Karm's own question about a Formstr app: a yes lets this one call use it. */
  app?: { tool: string; arguments: Record<string, unknown> };
}

/** How full the agent's context is, from ACP `usage_update`. */
export interface ContextUsage {
  /** Tokens in use. */
  used: number;
  /** The model's context window. */
  size: number;
  costUsd?: number;
}

/** A choice the agent offers for a conversation, e.g. its model or mode. */
export interface ConfigOption {
  id: string;
  name: string;
  description?: string;
  category?: string;
  type: "select" | string;
  currentValue: string;
  options: Array<{ value: string; name: string; description?: string }>;
}

/** A conversation as the agent lists it, plus who has it open (from the home node). */
export interface SessionSummary {
  sessionId: string;
  cwd: string;
  title?: string;
  updatedAt?: string;
  /** Which agent it belongs to (from the Karm home node). */
  agent?: string;
  live?: LiveSession;
}

/** An agent the home node offers (Claude Code, Codex, opencode, …). */
export interface AgentInfo {
  id: string;
  name: string;
  default: boolean;
}

/** A conversation open right now on the home node. */
export interface LiveSession {
  sessionId: string;
  agent?: string;
  busy: boolean;
  /** Names of the devices viewing it. */
  devices: string[];
  cwd?: string;
  /** A permission question is waiting for an answer. */
  waiting: boolean;
}

/** What session/new and session/load answer with (any of these, by agent age). */
interface SessionSetup {
  configOptions?: ConfigOption[];
  models?: {
    currentModelId: string;
    availableModels: Array<{ modelId: string; name: string; description?: string | null }>;
  };
  modes?: {
    currentModeId: string;
    availableModes: Array<{ id: string; name: string; description?: string | null }>;
  };
}

export interface OpenedSession {
  sessionId: string;
  configOptions: ConfigOption[];
}

/** A turn finished on the home node (also for a conversation in a background tab). */
export interface TurnDoneInfo {
  sessionId: string;
  stopReason?: StopReason | string | null;
  error?: { code?: number; message?: string } | null;
}

/** A slash command the agent offers, e.g. /review. */
export interface AgentCommand {
  name: string;
  description?: string;
  hint?: string;
}

/** A notification the home node sent for the person, on every connected device. */
export interface KarmNotification {
  id: string;
  title: string;
  body?: string;
  /** Milliseconds since the epoch, the computer's clock. */
  at: number;
  /** "agent", "turn_done", "permission", "scheduled", … */
  kind?: string;
  sessionId?: string;
  projectId?: string;
  cardId?: string;
  agent?: string;
}

export interface AcpEvents {
  onMessageChunk?(text: string): void;
  /** Your own message: replayed when a conversation opens, or typed on another device. */
  onUserChunk?(text: string, fromDevice?: string, messageId?: string): void;
  /** The computer has this message (see `prompt`). */
  onAccepted?(messageId: string): void;
  /** The agent's choices changed (model, mode, …). */
  onConfigOptions?(options: ConfigOption[]): void;
  onModeChange?(modeId: string): void;
  onCommands?(commands: AgentCommand[]): void;
  /** Which conversations are open where (sent by the Karm home node). */
  onLive?(sessions: LiveSession[]): void;
  /** A turn finished, including in a conversation this device is not viewing. */
  onTurnDone?(info: TurnDoneInfo): void;
  /** The person was notified (explicitly by an agent, or when one needs them). */
  onNotification?(notification: KarmNotification): void;
  /** A system notification is no longer relevant (e.g. an approval was answered). */
  onNotificationCleared?(notificationId: string): void;
  /** A conversation's agent stopped, or the conversation was deleted. */
  onSessionEnded?(sessionId: string, reason: string): void;
  /** The projects on the home node changed. */
  onProjects?(projects: unknown[]): void;
  /** A scheduled task on the home node, or a run of one, changed. */
  onScheduled?(news: Record<string, unknown>): void;
  /** A project's board changed; `cards` counts them by column. */
  onBoard?(projectId: string, cards: Record<string, number> | undefined): void;
  /** Another device answered a permission question first. */
  onPermissionResolved?(info: { toolCallId?: string; optionId: string | null; by: string }): void;
  onThoughtChunk?(text: string): void;
  onToolCall?(tc: ToolCallInfo): void;
  onToolCallUpdate?(tc: ToolCallInfo & { content?: unknown }): void;
  onPlan?(entries: Array<{ content: string; priority?: string; status?: string }>): void;
  /** Resolve with the chosen optionId, or null to cancel. */
  onPermissionRequest?(req: PermissionRequest): Promise<string | null>;
  onUsage?(usage: ContextUsage): void;
  /** The computer needs this device's login for Drive (`_karm/drive/<what>`). */
  onDrive?(what: string, params: RpcParams): Promise<Record<string, unknown>>;
  /** …or for another Formstr app (`_karm/apps/<what>`). */
  onApps?(what: string, params: RpcParams): Promise<Record<string, unknown>>;
}

interface Duplexish {
  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<Uint8Array>;
  close?(): Promise<void>;
}

function textOf(content: unknown): string {
  if (content && typeof content === "object" && "text" in content) {
    return String((content as { text: unknown }).text ?? "");
  }
  return "";
}

function notificationOf(params: RpcParams): KarmNotification | null {
  if (typeof params.id !== "string" || typeof params.title !== "string") return null;
  const text = (key: string) =>
    typeof params[key] === "string" ? (params[key] as string) : undefined;
  return {
    id: params.id,
    title: params.title,
    at: typeof params.at === "number" ? params.at : Date.now(),
    ...(text("body") !== undefined ? { body: text("body")! } : {}),
    ...(text("kind") !== undefined ? { kind: text("kind")! } : {}),
    ...(text("sessionId") !== undefined ? { sessionId: text("sessionId")! } : {}),
    ...(text("projectId") !== undefined ? { projectId: text("projectId")! } : {}),
    ...(text("cardId") !== undefined ? { cardId: text("cardId")! } : {}),
    ...(text("agent") !== undefined ? { agent: text("agent")! } : {}),
  };
}

/**
 * Drives an ACP agent (opencode) over the transport duplex. We declare NO
 * fs/terminal client capabilities, so the agent uses its own local tools on the
 * home node — exactly our topology. All the agent's progress arrives as
 * session/update notifications, surfaced here as typed callbacks for the UI.
 */
export class AcpClient {
  private readonly peer: JsonRpcPeer;
  private sessionId: string | null = null;

  constructor(
    private readonly duplex: Duplexish,
    private readonly events: AcpEvents = {},
  ) {
    this.peer = new JsonRpcPeer(duplex, {
      notifications: {
        "session/update": (params) => this.onSessionUpdate(params),
        "_karm/accepted": (params) => this.events.onAccepted?.(String(params.messageId)),
        "_karm/live": (params) =>
          this.events.onLive?.((params.sessions as LiveSession[] | undefined) ?? []),
        "_karm/projects": (params) =>
          this.events.onProjects?.((params.projects as unknown[] | undefined) ?? []),
        "_karm/scheduled": (params) => this.events.onScheduled?.(params),
        "_karm/notification": (params) => {
          const notification = notificationOf(params);
          if (notification) this.events.onNotification?.(notification);
        },
        "_karm/notification_cleared": (params) => {
          if (typeof params.notificationId === "string" && params.notificationId)
            this.events.onNotificationCleared?.(params.notificationId);
        },
        "_karm/board": (params) =>
          this.events.onBoard?.(
            String(params.projectId),
            params.cards as Record<string, number> | undefined,
          ),
        "_karm/turn_done": (params) => {
          const sessionId = typeof params.sessionId === "string" ? params.sessionId : "";
          if (!sessionId) return;
          this.events.onTurnDone?.({
            sessionId,
            stopReason: params.stopReason as TurnDoneInfo["stopReason"],
            error: (params.error as TurnDoneInfo["error"]) ?? null,
          });
        },
        "_karm/session_ended": (params) => {
          const sessionId = typeof params.sessionId === "string" ? params.sessionId : "";
          if (sessionId)
            this.events.onSessionEnded?.(sessionId, String(params.reason ?? "The agent stopped"));
        },
        "_karm/permission_resolved": (params) => {
          if (params.sessionId !== this.sessionId) return;
          this.events.onPermissionResolved?.({
            toolCallId: params.toolCallId as string | undefined,
            optionId: (params.optionId as string | null) ?? null,
            by: String(params.by ?? "another device"),
          });
        },
      },
      requests: {
        "session/request_permission": (params) => this.onRequestPermission(params),
        ...(events.onDrive &&
          Object.fromEntries(
            ["account", "key", "authorize"].map((what) => [
              `_karm/drive/${what}`,
              (params: RpcParams) => events.onDrive!(what, params),
            ]),
          )),
        ...(events.onApps &&
          Object.fromEntries(
            ["tools", "describe", "run"].map((what) => [
              `_karm/apps/${what}`,
              (params: RpcParams) => events.onApps!(what, params),
            ]),
          )),
      },
    });
  }

  /** What the agent can do, from `initialize`. */
  capabilities: { loadSession: boolean; list: boolean } = { loadSession: false, list: false };
  /** The home node recognises a message sent twice by its id (older ones don't). */
  messageIds = false;
  /** The agents on offer (a Karm home node says; a plain agent is just itself). */
  agents: AgentInfo[] = [];
  /**
   * Choices that came as older ACP `models`/`modes` rather than config
   * options: changing them uses session/set_model or session/set_mode.
   */
  private legacy = new Set<string>();
  /** Counts session/new and session/load calls, so a slow one can't take over. */
  private opens = 0;

  /** initialize → session/new. Returns the new session id. */
  async connect(cwd = "."): Promise<string> {
    await this.initialize();
    return (await this.newSession(cwd)).sessionId;
  }

  async initialize(): Promise<void> {
    const res = await this.peer.request<{
      agentCapabilities?: { loadSession?: boolean; sessionCapabilities?: { list?: unknown } };
      _meta?: { karm?: { agents?: AgentInfo[]; messageIds?: boolean } };
    }>("initialize", {
      protocolVersion: ACP_PROTOCOL_VERSION,
      // No fs/terminal: the agent must use its own local tools (home node fs).
      clientCapabilities: {},
      clientInfo: { name: "karm", version: "0.1.0" },
    });
    this.capabilities = {
      loadSession: !!res?.agentCapabilities?.loadSession,
      list: !!res?.agentCapabilities?.sessionCapabilities?.list,
    };
    this.agents = res?._meta?.karm?.agents ?? [];
    this.messageIds = !!res?._meta?.karm?.messageIds;
  }

  /**
   * The agent's choices for a conversation. Newer agents send config options;
   * older ones send `models` and `modes`, turned into the same shape here.
   */
  private optionsFrom(res: SessionSetup | null | undefined, apply = true): ConfigOption[] {
    const legacy = new Set<string>();
    if (apply) this.legacy = legacy;
    if (res?.configOptions?.length) return res.configOptions;
    const out: ConfigOption[] = [];
    if (res?.models?.availableModels?.length) {
      legacy.add("model");
      out.push({
        id: "model",
        name: "Model",
        category: "model",
        type: "select",
        currentValue: res.models.currentModelId,
        options: res.models.availableModels.map((m) => ({
          value: m.modelId,
          name: m.name,
          description: m.description ?? undefined,
        })),
      });
    }
    if (res?.modes?.availableModes?.length) {
      legacy.add("mode");
      out.push({
        id: "mode",
        name: "Mode",
        category: "mode",
        type: "select",
        currentValue: res.modes.currentModeId,
        options: res.modes.availableModes.map((m) => ({
          value: m.id,
          name: m.name,
          description: m.description ?? undefined,
        })),
      });
    }
    return out;
  }

  get currentSession(): string | null {
    return this.sessionId;
  }

  /**
   * Start a new conversation on the same connection: empty context, same agent.
   * Also "Start fresh" when a conversation's context fills up.
   */
  async newSession(cwd = ".", agent?: string, project?: string): Promise<OpenedSession> {
    this.sessionId = null;
    const seq = ++this.opens;
    const res = await this.peer.request<SessionSetup & { sessionId: string }>("session/new", {
      cwd,
      mcpServers: [],
      ...(agent || project ? { _meta: { karm: { agent, project } } } : {}),
    });
    // Only if nothing else was opened while this one was slow to start.
    const current = seq === this.opens;
    if (current) this.sessionId = res.sessionId;
    return { sessionId: res.sessionId, configOptions: this.optionsFrom(res, current) };
  }

  /**
   * Open an earlier conversation. The agent replays it first (as message
   * events), then it carries on with its full context.
   */
  async loadSession(sessionId: string, cwd = ".", agent?: string): Promise<OpenedSession> {
    this.sessionId = sessionId; // replayed messages arrive before the answer
    this.opens++;
    const res = await this.peer.request<SessionSetup | null>("session/load", {
      sessionId,
      cwd,
      mcpServers: [],
      ...(agent ? { _meta: { karm: { agent } } } : {}),
    });
    return { sessionId, configOptions: this.optionsFrom(res) };
  }

  /** Conversations the agent knows about, newest first. All folders unless `cwd` is given. */
  async listSessions(cwd?: string): Promise<SessionSummary[]> {
    const res = await this.peer.request<{
      sessions?: Array<
        SessionSummary & { _meta?: { karm?: Partial<LiveSession> & { agent?: string } } }
      >;
    }>("session/list", cwd ? { cwd } : {});
    return (res?.sessions ?? [])
      .map(({ _meta, ...s }) => ({
        ...s,
        agent: _meta?.karm?.agent,
        // Live details only when it's open somewhere.
        live: _meta?.karm?.sessionId ? (_meta.karm as LiveSession) : undefined,
      }))
      .sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
  }

  /** Delete a conversation for good (through the Karm home node). */
  async deleteSession(sessionId: string, agent?: string): Promise<void> {
    await this.peer.request("_karm/delete_session", {
      sessionId,
      ...(agent ? { _meta: { karm: { agent } } } : {}),
    });
    if (this.sessionId === sessionId) this.sessionId = null;
  }

  /** Change one of the agent's choices (model, mode, …) for this conversation. */
  async setConfigOption(configId: string, value: string): Promise<ConfigOption[]> {
    if (!this.sessionId) throw new Error("no conversation open");
    if (this.legacy.has(configId)) {
      // Older agents: set_model / set_mode, which answer without the options.
      await this.peer.request(configId === "model" ? "session/set_model" : "session/set_mode", {
        sessionId: this.sessionId,
        ...(configId === "model" ? { modelId: value } : { modeId: value }),
      });
      return [];
    }
    const res = await this.peer.request<{ configOptions?: ConfigOption[] }>(
      "session/set_config_option",
      { sessionId: this.sessionId, configId, value },
    );
    return res?.configOptions ?? [];
  }

  /** Ask the Karm home node itself (`_karm/…`), not the agent. */
  karm<T>(method: string, params: RpcParams = {}): Promise<T> {
    return this.peer.request<T>(`_karm/${method}`, params);
  }

  /** Notifications on the computer, oldest first (for ones missed while away). */
  async listNotifications(since?: number): Promise<KarmNotification[]> {
    const res = await this.peer.request<{ notifications?: unknown }>(
      "_karm/notifications/list",
      since === undefined ? {} : { since },
    );
    if (!Array.isArray(res?.notifications)) return [];
    return res.notifications
      .map((raw) => notificationOf((raw ?? {}) as RpcParams))
      .filter((n): n is KarmNotification => !!n);
  }

  /**
   * Send a user turn; resolves with the stop reason when the turn ends.
   * `extra` goes to the agent as a second block (e.g. what the project is).
   * With an id, sending the same message again is safe (if `messageIds`).
   */
  async prompt(text: string, extra?: string, messageId?: string): Promise<StopReason> {
    if (!this.sessionId) throw new Error("call connect() first");
    const res = await this.peer.request<{ stopReason: StopReason }>("session/prompt", {
      sessionId: this.sessionId,
      prompt: [{ type: "text", text }, ...(extra ? [{ type: "text", text: extra }] : [])],
      ...(messageId ? { _meta: { karm: { messageId } } } : {}),
    });
    return res.stopReason;
  }

  /** Interrupt the current turn (notification, no response). */
  cancel(): void {
    if (this.sessionId) this.peer.notify("session/cancel", { sessionId: this.sessionId });
  }

  async close(): Promise<void> {
    await this.peer.close();
    await this.duplex.close?.();
  }

  private onSessionUpdate(params: RpcParams): void {
    const update = params.update as Record<string, unknown> | undefined;
    if (!update) return;
    // Only the conversation on screen (a stale one may still be finishing).
    if (params.sessionId && this.sessionId && params.sessionId !== this.sessionId) return;
    switch (update.sessionUpdate) {
      case "user_message_chunk": {
        const meta = params._meta as { karm?: { from?: string; messageId?: string } } | undefined;
        this.events.onUserChunk?.(textOf(update.content), meta?.karm?.from, meta?.karm?.messageId);
        break;
      }
      case "config_option_update":
        this.events.onConfigOptions?.((update.configOptions as ConfigOption[]) ?? []);
        break;
      case "current_mode_update":
        this.events.onModeChange?.(String(update.currentModeId ?? ""));
        break;
      case "available_commands_update":
        this.events.onCommands?.(
          ((update.availableCommands as Array<Record<string, unknown>>) ?? []).map((c) => ({
            name: String(c.name),
            description: c.description as string | undefined,
            hint: (c.input as { hint?: string } | undefined)?.hint,
          })),
        );
        break;
      case "agent_message_chunk":
        this.events.onMessageChunk?.(textOf(update.content));
        break;
      case "agent_thought_chunk":
        this.events.onThoughtChunk?.(textOf(update.content));
        break;
      case "tool_call":
        this.events.onToolCall?.({
          toolCallId: String(update.toolCallId),
          title: update.title as string | undefined,
          kind: update.kind as string | undefined,
          status: update.status as ToolCallInfo["status"],
          rawInput: update.rawInput as Record<string, unknown> | undefined,
        });
        break;
      case "tool_call_update":
        this.events.onToolCallUpdate?.({
          toolCallId: String(update.toolCallId),
          status: update.status as ToolCallInfo["status"],
          title: update.title as string | undefined,
          content: update.content,
        });
        break;
      case "plan":
        this.events.onPlan?.(
          (update.entries as Array<{ content: string; priority?: string; status?: string }>) ?? [],
        );
        break;
      case "usage_update": {
        const cost = update.cost as { amount?: number } | undefined;
        if (typeof update.used === "number" && typeof update.size === "number")
          this.events.onUsage?.({ used: update.used, size: update.size, costUsd: cost?.amount });
        break;
      }
      default:
        break; // mode changes, available commands, etc.
    }
  }

  private async onRequestPermission(params: RpcParams): Promise<unknown> {
    const options = (params.options as PermissionOption[]) ?? [];
    const toolCall = params.toolCall as
      | { toolCallId?: string; title?: string; kind?: string; rawInput?: Record<string, unknown> }
      | undefined;
    const karm = (
      params._meta as { karm?: { drive?: boolean; app?: PermissionRequest["app"] } } | undefined
    )?.karm;
    const chosen = this.events.onPermissionRequest
      ? await this.events.onPermissionRequest({
          toolCallId: toolCall?.toolCallId,
          title: toolCall?.title,
          kind: toolCall?.kind,
          rawInput: toolCall?.rawInput,
          options,
          sessionId: params.sessionId as string | undefined,
          drive: karm?.drive === true,
          app: karm?.app,
        })
      : (options.find((o) => o.kind === "allow_once")?.optionId ?? null);

    return chosen
      ? { outcome: { outcome: "selected", optionId: chosen } }
      : { outcome: { outcome: "cancelled" } };
  }
}
