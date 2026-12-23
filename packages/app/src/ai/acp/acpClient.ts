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
  live?: LiveSession;
}

/** A conversation open right now on the home node. */
export interface LiveSession {
  sessionId: string;
  busy: boolean;
  /** Names of the devices viewing it. */
  devices: string[];
  cwd?: string;
  /** A permission question is waiting for an answer. */
  waiting: boolean;
}

export interface OpenedSession {
  sessionId: string;
  configOptions: ConfigOption[];
}

/** A slash command the agent offers, e.g. /review. */
export interface AgentCommand {
  name: string;
  description?: string;
  hint?: string;
}

export interface AcpEvents {
  onMessageChunk?(text: string): void;
  /** Your own message: replayed when a conversation opens, or typed on another device. */
  onUserChunk?(text: string, fromDevice?: string): void;
  /** The agent's choices changed (model, mode, …). */
  onConfigOptions?(options: ConfigOption[]): void;
  onModeChange?(modeId: string): void;
  onCommands?(commands: AgentCommand[]): void;
  /** Which conversations are open where (sent by the Karm home node). */
  onLive?(sessions: LiveSession[]): void;
  /** Another device answered a permission question first. */
  onPermissionResolved?(info: { toolCallId?: string; optionId: string | null; by: string }): void;
  onThoughtChunk?(text: string): void;
  onToolCall?(tc: ToolCallInfo): void;
  onToolCallUpdate?(tc: ToolCallInfo & { content?: unknown }): void;
  onPlan?(entries: Array<{ content: string; priority?: string; status?: string }>): void;
  /** Resolve with the chosen optionId, or null to cancel. */
  onPermissionRequest?(req: PermissionRequest): Promise<string | null>;
  onUsage?(usage: ContextUsage): void;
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
        "_karm/live": (params) =>
          this.events.onLive?.((params.sessions as LiveSession[] | undefined) ?? []),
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
      },
    });
  }

  /** What the agent can do, from `initialize`. */
  capabilities: { loadSession: boolean; list: boolean } = { loadSession: false, list: false };

  /** initialize → session/new. Returns the new session id. */
  async connect(cwd = "."): Promise<string> {
    await this.initialize();
    return (await this.newSession(cwd)).sessionId;
  }

  async initialize(): Promise<void> {
    const res = await this.peer.request<{
      agentCapabilities?: { loadSession?: boolean; sessionCapabilities?: { list?: unknown } };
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
  }

  get currentSession(): string | null {
    return this.sessionId;
  }

  /**
   * Start a new conversation on the same connection: empty context, same agent.
   * Also "Start fresh" when a conversation's context fills up.
   */
  async newSession(cwd = "."): Promise<OpenedSession> {
    this.sessionId = null;
    const res = await this.peer.request<{ sessionId: string; configOptions?: ConfigOption[] }>(
      "session/new",
      { cwd, mcpServers: [] },
    );
    this.sessionId = res.sessionId;
    return { sessionId: res.sessionId, configOptions: res.configOptions ?? [] };
  }

  /**
   * Open an earlier conversation. The agent replays it first (as message
   * events), then it carries on with its full context.
   */
  async loadSession(sessionId: string, cwd = "."): Promise<OpenedSession> {
    this.sessionId = sessionId; // replayed messages arrive before the answer
    const res = await this.peer.request<{ configOptions?: ConfigOption[] } | null>("session/load", {
      sessionId,
      cwd,
      mcpServers: [],
    });
    return { sessionId, configOptions: res?.configOptions ?? [] };
  }

  /** Conversations the agent knows about, newest first. All folders unless `cwd` is given. */
  async listSessions(cwd?: string): Promise<SessionSummary[]> {
    const res = await this.peer.request<{
      sessions?: Array<SessionSummary & { _meta?: { karm?: LiveSession } }>;
    }>("session/list", cwd ? { cwd } : {});
    return (res?.sessions ?? [])
      .map(({ _meta, ...s }) => ({ ...s, live: _meta?.karm }))
      .sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
  }

  /** Change one of the agent's choices (model, mode, …) for this conversation. */
  async setConfigOption(configId: string, value: string): Promise<ConfigOption[]> {
    if (!this.sessionId) throw new Error("no conversation open");
    const res = await this.peer.request<{ configOptions?: ConfigOption[] }>(
      "session/set_config_option",
      { sessionId: this.sessionId, configId, value },
    );
    return res?.configOptions ?? [];
  }

  /** Send a user turn; resolves with the stop reason when the turn ends. */
  async prompt(text: string): Promise<StopReason> {
    if (!this.sessionId) throw new Error("call connect() first");
    const res = await this.peer.request<{ stopReason: StopReason }>("session/prompt", {
      sessionId: this.sessionId,
      prompt: [{ type: "text", text }],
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
        const meta = params._meta as { karm?: { from?: string } } | undefined;
        this.events.onUserChunk?.(textOf(update.content), meta?.karm?.from);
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
    const chosen = this.events.onPermissionRequest
      ? await this.events.onPermissionRequest({
          toolCallId: toolCall?.toolCallId,
          title: toolCall?.title,
          kind: toolCall?.kind,
          rawInput: toolCall?.rawInput,
          options,
        })
      : (options.find((o) => o.kind === "allow_once")?.optionId ?? null);

    return chosen
      ? { outcome: { outcome: "selected", optionId: chosen } }
      : { outcome: { outcome: "cancelled" } };
  }
}
