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

export interface AcpEvents {
  onMessageChunk?(text: string): void;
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
      },
      requests: {
        "session/request_permission": (params) => this.onRequestPermission(params),
      },
    });
  }

  /** initialize → session/new. Returns the new session id. */
  async connect(cwd = "."): Promise<string> {
    await this.peer.request("initialize", {
      protocolVersion: ACP_PROTOCOL_VERSION,
      // No fs/terminal: the agent must use its own local tools (home node fs).
      clientCapabilities: {},
      clientInfo: { name: "karm", version: "0.1.0" },
    });
    return this.newSession(cwd);
  }

  /**
   * Start a fresh session on the same connection: empty context, same agent.
   * Used for "Start fresh" when a conversation's context fills up.
   */
  async newSession(cwd = "."): Promise<string> {
    const res = await this.peer.request<{ sessionId: string }>("session/new", {
      cwd,
      mcpServers: [],
    });
    this.sessionId = res.sessionId;
    return res.sessionId;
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
    switch (update.sessionUpdate) {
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
