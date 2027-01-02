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

/** One choice an agent offers in a form question. */
export interface FormOption {
  value: string;
  label: string;
  description?: string;
}

/** One question in an ACP `elicitation/create` form. */
export interface FormField {
  key: string;
  title?: string;
  description?: string;
  kind: "choice" | "text" | "number" | "boolean";
  /** Choice fields only: pick more than one. */
  multiple?: boolean;
  /** Number fields only: the schema only allows whole numbers. */
  integer?: boolean;
  options?: FormOption[];
  /** Choice fields only: an optional typed answer beside the options (opencode's "Other"). */
  allowOther?: boolean;
  /** The schema key the typed answer goes in, e.g. `q0_custom`. */
  otherKey?: string;
  required?: boolean;
}

export interface FormRequest {
  /** Stable id for this question, from the Karm home node (or tool call). */
  id: string;
  sessionId?: string;
  toolCallId?: string;
  message: string;
  fields: FormField[];
}

/** Values keyed by form field key (e.g. `q0`, `q0_custom`). */
export type FormAnswer = Record<string, string | string[] | boolean | number>;

export interface FormResolvedInfo {
  formId?: string;
  toolCallId?: string;
  result?: unknown;
  by: string;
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
  /** Karm's own question, whose answers have names of their own. */
  named?: boolean;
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
  /** Messages waiting for the current turn: their `_meta.karm.messageId`s. */
  queued?: string[];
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

/** A file or image sent with a message (or replayed later). */
export interface ChatAttachment {
  id: string;
  name: string;
  mime: string;
  size: number;
  kind: "image" | "file";
  /** Base64, without a `data:` prefix. Absent when only the computer's copy is named. */
  data?: string;
  /** Where the computer saved it, as a file:// URL. */
  uri?: string;
}

/** Attachment content as it arrives from the agent / another device. */
export type IncomingAttachment = Omit<ChatAttachment, "id">;

export interface AcpEvents {
  onMessageChunk?(text: string): void;
  /** Your own message: replayed when a conversation opens, or typed on another device. */
  onUserChunk?(text: string, fromDevice?: string, messageId?: string): void;
  /** An image or file sent with one of your messages. */
  onUserAttachment?(attachment: IncomingAttachment, fromDevice?: string, messageId?: string): void;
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
  /** Everything that was asked of the computer's bots and waits for an answer. */
  onBotAsks?(asks: unknown[]): void;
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
  /** Resolve with the form's answers, or null to dismiss it. */
  onFormRequest?(req: FormRequest): Promise<FormAnswer | null>;
  /** Another device answered a form question first. */
  onFormResolved?(info: FormResolvedInfo): void;
  onUsage?(usage: ContextUsage): void;
  /** The computer needs this device's login for Drive (`_karm/drive/<what>`). */
  onDrive?(what: string, params: RpcParams): Promise<Record<string, unknown>>;
  /** The computer needs an organization's project brought up to date (`_karm/org/sync`). */
  onOrgSync?(projectId: string): Promise<void>;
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

const mimeIsImage = (mime: string) => /^image\//i.test(mime);

/** An ACP user content block that is an attachment rather than text. */
function attachmentOf(content: unknown): IncomingAttachment | null {
  if (!content || typeof content !== "object") return null;
  const block = content as Record<string, unknown>;
  if (block.type === "image") {
    const data = typeof block.data === "string" ? block.data : undefined;
    return {
      name: "Image",
      mime: typeof block.mimeType === "string" && block.mimeType ? block.mimeType : "image/png",
      size: data ? Math.floor((data.length * 3) / 4) : 0,
      kind: "image",
      ...(data ? { data } : {}),
      ...(typeof block.uri === "string" && block.uri ? { uri: block.uri } : {}),
    };
  }
  if (block.type === "resource_link") {
    const mime =
      typeof block.mimeType === "string" && block.mimeType
        ? block.mimeType
        : "application/octet-stream";
    const uri = typeof block.uri === "string" ? block.uri : undefined;
    const rawName = typeof block.name === "string" && block.name ? block.name : (uri ?? "File");
    const name = rawName.split(/[\\/]/).pop() || rawName;
    return {
      name,
      mime,
      size: typeof block.size === "number" && Number.isFinite(block.size) ? block.size : 0,
      kind: mimeIsImage(mime) ? "image" : "file",
      ...(uri ? { uri } : {}),
    };
  }
  if (block.type === "resource" && block.resource && typeof block.resource === "object") {
    const resource = block.resource as Record<string, unknown>;
    const uri = typeof resource.uri === "string" ? resource.uri : undefined;
    const mime =
      typeof resource.mimeType === "string" && resource.mimeType
        ? resource.mimeType
        : "application/octet-stream";
    const rawName =
      typeof resource.name === "string" && resource.name
        ? resource.name
        : uri?.split(/[\\/]/).pop() || "File";
    const data = typeof resource.blob === "string" ? resource.blob : undefined;
    return {
      name: rawName,
      mime,
      size: data ? Math.floor((data.length * 3) / 4) : 0,
      kind: mimeIsImage(mime) ? "image" : "file",
      ...(data ? { data } : {}),
      ...(uri ? { uri } : {}),
    };
  }
  return null;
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

function schemaOptions(schema: Record<string, unknown>): FormOption[] {
  const list =
    (Array.isArray(schema.oneOf) && schema.oneOf) ||
    (Array.isArray(schema.anyOf) && schema.anyOf) ||
    (Array.isArray(schema.enum) && schema.enum) ||
    null;
  if (!list) return [];
  return list.flatMap((entry) => {
    if (entry && typeof entry === "object") {
      const o = entry as Record<string, unknown>;
      const value = o.const ?? o.value ?? o.enum ?? o.title;
      if (value === undefined || value === null) return [];
      const label =
        typeof o.title === "string" && o.title
          ? o.title
          : typeof o.label === "string" && o.label
            ? o.label
            : String(value);
      return [
        {
          value: String(value),
          label,
          ...(typeof o.description === "string" && o.description
            ? { description: o.description }
            : {}),
        },
      ];
    }
    if (entry === undefined || entry === null) return [];
    return [{ value: String(entry), label: String(entry) }];
  });
}

/** Turn an ACP `elicitation/create` form schema into fields the UI can show. */
export function formRequestOf(params: RpcParams, fallbackId = "form"): FormRequest {
  const rawSchema = params.requestedSchema;
  const schema =
    rawSchema && typeof rawSchema === "object" ? (rawSchema as Record<string, unknown>) : {};
  const rawProps = schema.properties;
  const props =
    rawProps && typeof rawProps === "object" ? (rawProps as Record<string, unknown>) : {};
  const required = new Set(
    Array.isArray(schema.required)
      ? schema.required.filter((k): k is string => typeof k === "string")
      : [],
  );
  const keys = Object.keys(props);
  const baseKeys = new Set(keys);
  // opencode adds `<key>_custom` beside a choice field for "Type your own answer".
  const customFor = new Map<string, string>();
  for (const key of keys) {
    if (!key.endsWith("_custom")) continue;
    const base = key.slice(0, -"_custom".length);
    if (baseKeys.has(base)) customFor.set(base, key);
  }
  const fields: FormField[] = [];
  for (const key of keys) {
    if (key.endsWith("_custom") && baseKeys.has(key.slice(0, -"_custom".length))) continue;
    const raw = props[key];
    const prop = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
    const type = typeof prop.type === "string" ? prop.type : "";
    const items =
      prop.items && typeof prop.items === "object" ? (prop.items as Record<string, unknown>) : null;
    const isArray = type === "array";
    const options = schemaOptions(prop).concat(items ? schemaOptions(items) : []);
    const title = typeof prop.title === "string" && prop.title ? prop.title : undefined;
    const description =
      typeof prop.description === "string" && prop.description ? prop.description : undefined;
    const otherKey = customFor.get(key);
    const kind: FormField["kind"] =
      options.length > 0
        ? "choice"
        : type === "boolean"
          ? "boolean"
          : type === "number" || type === "integer"
            ? "number"
            : "text";
    fields.push({
      key,
      ...(title ? { title } : {}),
      ...(description ? { description } : {}),
      kind,
      ...(kind === "choice" ? { multiple: isArray, options } : {}),
      ...(kind === "number" && type === "integer" ? { integer: true } : {}),
      ...(otherKey ? { allowOther: true, otherKey } : {}),
      ...(required.has(key) ? { required: true } : {}),
    });
  }
  const meta = params._meta as { karm?: { formId?: unknown } } | undefined;
  const formId =
    typeof meta?.karm?.formId === "string" && meta.karm.formId
      ? meta.karm.formId
      : typeof params.toolCallId === "string" && params.toolCallId
        ? params.toolCallId
        : fallbackId;
  return {
    id: formId,
    ...(typeof params.sessionId === "string" ? { sessionId: params.sessionId } : {}),
    ...(typeof params.toolCallId === "string" ? { toolCallId: params.toolCallId } : {}),
    message:
      typeof params.message === "string" && params.message.trim()
        ? params.message
        : "The agent has a question",
    fields,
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
  private forms = 0;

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
        "_karm/bot/asks": (params) =>
          this.events.onBotAsks?.((params.asks as unknown[] | undefined) ?? []),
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
        "_karm/form_resolved": (params) => {
          if (params.sessionId !== this.sessionId) return;
          this.events.onFormResolved?.({
            formId: typeof params.formId === "string" ? params.formId : undefined,
            toolCallId: typeof params.toolCallId === "string" ? params.toolCallId : undefined,
            result: params.result,
            by: String(params.by ?? "another device"),
          });
        },
      },
      requests: {
        "session/request_permission": (params) => this.onRequestPermission(params),
        "elicitation/create": (params) => this.onRequestForm(params),
        ...(events.onOrgSync && {
          "_karm/org/sync": async (params: RpcParams) => {
            await events.onOrgSync!(String(params.projectId));
            return {};
          },
        }),
        ...(events.onDrive &&
          Object.fromEntries(
            ["account", "key", "authorize"].map((what) => [
              `_karm/drive/${what}`,
              (params: RpcParams) => events.onDrive!(what, params),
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
      // Form elicitation lets opencode show its question tool's choices.
      clientCapabilities: { elicitation: { form: {} } },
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
   * Images go inline for the model and files travel as embedded resources;
   * the home node saves the files and turns them into links on the computer.
   */
  async prompt(
    text: string,
    extra?: string,
    messageId?: string,
    opts?: { steer?: boolean },
    attachments?: ChatAttachment[],
  ): Promise<StopReason> {
    if (!this.sessionId) throw new Error("call connect() first");
    const meta = {
      ...(messageId ? { messageId } : {}),
      ...(opts?.steer ? { steer: true } : {}),
    };
    const prompt: Array<Record<string, unknown>> = [];
    if (text) prompt.push({ type: "text", text });
    for (const attachment of attachments ?? []) {
      if (!attachment.data) continue;
      const mime = attachment.mime || "application/octet-stream";
      if (attachment.kind === "image")
        prompt.push({ type: "image", data: attachment.data, mimeType: mime });
      prompt.push({
        type: "resource",
        resource: {
          uri: `file:///${encodeURIComponent(attachment.name)}`,
          name: attachment.name,
          mimeType: mime,
          blob: attachment.data,
        },
      });
    }
    if (extra) prompt.push({ type: "text", text: extra });
    const res = await this.peer.request<{ stopReason: StopReason }>("session/prompt", {
      sessionId: this.sessionId,
      prompt,
      ...(Object.keys(meta).length ? { _meta: { karm: meta } } : {}),
    });
    return res.stopReason;
  }

  /** Interrupt the current turn and send a queued message next. */
  async steer(messageId: string): Promise<boolean> {
    if (!this.sessionId) return false;
    const res = await this.peer.request<{ steered?: boolean }>("_karm/steer", {
      sessionId: this.sessionId,
      messageId,
    });
    return !!res?.steered;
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
        const attachment = attachmentOf(update.content);
        if (attachment)
          this.events.onUserAttachment?.(attachment, meta?.karm?.from, meta?.karm?.messageId);
        else
          this.events.onUserChunk?.(
            textOf(update.content),
            meta?.karm?.from,
            meta?.karm?.messageId,
          );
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

  private async onRequestForm(params: RpcParams): Promise<unknown> {
    if (params.mode === "url") return { action: "cancel" };
    const req = formRequestOf(params, `form-${++this.forms}`);
    if (!this.events.onFormRequest) return { action: "cancel" };
    try {
      const answer = await this.events.onFormRequest(req);
      if (answer === null) return { action: "cancel" };
      return { action: "accept", content: answer };
    } catch {
      return { action: "cancel" };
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
          sessionId: params.sessionId as string | undefined,
          drive: (params._meta as { karm?: { drive?: boolean } } | undefined)?.karm?.drive === true,
          named: (params._meta as { karm?: { named?: boolean } } | undefined)?.karm?.named === true,
        })
      : (options.find((o) => o.kind === "allow_once")?.optionId ?? null);

    return chosen
      ? { outcome: { outcome: "selected", optionId: chosen } }
      : { outcome: { outcome: "cancelled" } };
  }
}
