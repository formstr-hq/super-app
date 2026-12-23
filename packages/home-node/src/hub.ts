/**
 * One agent, shared by all your devices.
 *
 * Before, every connection started its own agent, so the phone and the
 * computer could never see the same conversation. The hub keeps one ACP agent
 * running and lets any number of devices talk to it:
 *
 * - Each device views one conversation (ACP session) at a time. Everything the
 *   agent says in it goes to every device viewing it, so you can start on the
 *   computer and carry on from the phone, live.
 * - A message typed on one device is shown on the others (ACP agents don't
 *   echo prompts back, so the hub does).
 * - A permission question goes to every device viewing that conversation; the
 *   first answer counts and the others are told it's settled. If nobody is
 *   looking, it waits and is shown to whoever opens the conversation next.
 * - `session/list` answers say which conversations are open and on which
 *   devices; `_karm/live` notifications keep every device up to date.
 * - "." as a working folder means the work folder set on the computer now.
 *
 * Request ids are rewritten on the way through, because several devices
 * share one id space on the agent's side. The agent never knows there's more
 * than one device.
 */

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

/** The agent process, as the hub sees it: JSON-RPC messages in and out. */
export interface AgentLink {
  send(msg: RpcMessage): void;
  onMessage(handler: (msg: RpcMessage) => void): void;
  /** Called once when the agent exits. */
  onExit(handler: () => void): void;
  stop(): void;
  pid: number | null;
}

/** A device connected to the hub. */
export interface HubDevice {
  /** Stable id for this connection. */
  id: string;
  /** Friendly name, e.g. "Pixel 9" or "This computer". */
  name: string;
  send(msg: RpcMessage): void;
  /** Close this device's connection (when the agent goes away). */
  close(): void;
}

export interface LiveSessionInfo {
  sessionId: string;
  busy: boolean;
  devices: string[];
  cwd?: string;
  /** Waiting for someone to answer a permission question. */
  waiting: boolean;
}

interface Client {
  device: HubDevice;
  session: string | null;
}

interface Pending {
  client: Client | null;
  clientId: RpcId | null;
  method: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  params: any;
}

interface Permission {
  key: string;
  sessionId: string;
  agentId: RpcId;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  params: any;
  /** Hub-side request id used with each device it was shown to. */
  sentTo: Map<Client, string>;
}

interface Live {
  id: string;
  busy: boolean;
  cwd?: string;
  /** While a device is loading this conversation, its replay goes only to it. */
  replayTo: Client | null;
  idleTimer?: ReturnType<typeof setTimeout>;
}

export interface HubOptions {
  /** Start the agent. Called when the first device connects (and after a crash). */
  startAgent(): AgentLink;
  /** The work folder "." stands for, right now. */
  workFolder(): string;
  /** Close conversations nobody has looked at for this long. Default 15 min. */
  idleCloseMs?: number;
  log?: (line: string) => void;
}

const INITIALIZE = {
  protocolVersion: 1,
  // No fs/terminal: the agent uses its own tools on this computer.
  clientCapabilities: {},
  clientInfo: { name: "karm-home-node", version: "0.1.0" },
};

export class AgentHub {
  private agent: AgentLink | null = null;
  /** The agent's answer to `initialize`, shared with every device. */
  private ready: Promise<RpcMessage> | null = null;
  private readonly clients = new Map<string, Client>();
  private readonly pending = new Map<string, Pending>();
  private readonly sessions = new Map<string, Live>();
  private readonly permissions = new Map<string, Permission>();
  private seq = 0;

  constructor(private readonly opts: HubOptions) {}

  get agentPid(): number | null {
    return this.agent?.pid ?? null;
  }

  /** A device connected. Returns a function to pass it messages, and one to call when it leaves. */
  attach(device: HubDevice): { receive(msg: RpcMessage): void; detach(): void } {
    const client: Client = { device, session: null };
    this.clients.set(device.id, client);
    this.ensureAgent();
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
        .map((c) => c.device.name);
      const waiting = [...this.permissions.values()].some((p) => p.sessionId === s.id);
      if (devices.length || s.busy || waiting)
        out.push({ sessionId: s.id, busy: s.busy, devices, cwd: s.cwd, waiting });
    }
    return out;
  }

  /** Stop the agent (the node is shutting down). */
  stop(): void {
    this.agent?.stop();
  }

  // ── agent lifecycle ────────────────────────────────────────────────────

  private nextId(prefix: string): string {
    return `${prefix}${++this.seq}`;
  }

  private ensureAgent(): void {
    if (this.agent) return;
    const agent = this.opts.startAgent();
    this.agent = agent;
    agent.onMessage((msg) => this.fromAgent(msg));
    agent.onExit(() => this.agentGone(agent));
    const id = this.nextId("init");
    this.ready = new Promise((resolve) => {
      this.pending.set(id, {
        client: null,
        clientId: null,
        method: "initialize",
        params: { resolve },
      });
    });
    agent.send({ jsonrpc: "2.0", id, method: "initialize", params: INITIALIZE });
  }

  private agentGone(agent: AgentLink): void {
    if (this.agent !== agent) return;
    this.opts.log?.("agent exited; devices will reconnect");
    this.agent = null;
    this.ready = null;
    this.pending.clear();
    this.permissions.clear();
    for (const s of this.sessions.values()) clearTimeout(s.idleTimer);
    this.sessions.clear();
    // Devices reconnect by themselves and reopen their conversation.
    for (const c of [...this.clients.values()]) c.device.close();
    this.clients.clear();
  }

  // ── device → agent ─────────────────────────────────────────────────────

  private fromDevice(client: Client, msg: RpcMessage): void {
    if (!this.clients.has(client.device.id)) return;
    const isRequest = msg.method !== undefined && msg.id !== undefined && msg.id !== null;
    const isResponse = msg.method === undefined && msg.id !== undefined;

    if (isResponse) return this.permissionAnswered(client, msg);
    if (!isRequest) {
      // Notifications (session/cancel, …) pass straight through.
      if (msg.method) this.toAgent({ ...msg, params: this.withWorkFolder(msg.params) });
      return;
    }

    const method = msg.method!;
    if (method === "initialize") {
      void this.ready?.then((init) =>
        client.device.send({
          jsonrpc: "2.0",
          id: msg.id,
          ...(init.error ? { error: init.error } : { result: init.result }),
        }),
      );
      return;
    }

    const params = this.withWorkFolder(msg.params);
    if (method === "session/prompt" && params?.sessionId) {
      const s = this.session(params.sessionId);
      s.busy = true;
      // Show the message on the other devices viewing this conversation.
      for (const block of (params.prompt as Array<{ type: string; text?: string }>) ?? [])
        this.broadcast(
          params.sessionId,
          {
            jsonrpc: "2.0",
            method: "session/update",
            params: {
              sessionId: params.sessionId,
              update: { sessionUpdate: "user_message_chunk", content: block },
              _meta: { karm: { from: client.device.name } },
            },
          },
          client,
        );
      this.announce();
    }
    if (method === "session/load" && params?.sessionId) {
      this.view(client, null);
      this.session(params.sessionId).replayTo = client;
    }
    if (method === "session/new" || method === "session/resume") this.view(client, null);

    const id = this.nextId("d");
    this.pending.set(id, { client, clientId: msg.id!, method, params });
    this.toAgent({ jsonrpc: "2.0", id, method, params });
  }

  /** A device answered a permission question. The first answer counts. */
  private permissionAnswered(client: Client, msg: RpcMessage): void {
    for (const p of this.permissions.values()) {
      if (p.sentTo.get(client) !== msg.id) continue;
      // A device that has moved to another conversation (or Start fresh)
      // doesn't get to cancel this one's question for everyone else.
      if (client.session !== p.sessionId) return;
      this.permissions.delete(p.key);
      this.toAgent({ jsonrpc: "2.0", id: p.agentId, result: msg.result, error: msg.error });
      const optionId = msg.result?.outcome?.optionId ?? null;
      for (const [other, otherId] of p.sentTo) {
        if (other === client || !this.clients.has(other.device.id)) continue;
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

  private fromAgent(msg: RpcMessage): void {
    const isResponse = msg.method === undefined && msg.id !== undefined && msg.id !== null;
    if (isResponse) return this.agentResponded(msg);

    if (msg.method && msg.id !== undefined && msg.id !== null) {
      if (msg.method === "session/request_permission") return this.askPermission(msg);
      // We don't offer files or terminals to the agent; it uses its own tools.
      this.toAgent({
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
      this.broadcast(sid, msg);
    }
  }

  private agentResponded(msg: RpcMessage): void {
    const id = String(msg.id);
    const p = this.pending.get(id);
    if (!p) return;
    this.pending.delete(id);

    if (p.method === "initialize") {
      (p.params.resolve as (m: RpcMessage) => void)(msg);
      return;
    }

    const ok = !msg.error;
    switch (p.method) {
      case "session/new":
        if (ok && p.client && msg.result?.sessionId) {
          this.session(msg.result.sessionId).cwd = p.params?.cwd;
          this.view(p.client, msg.result.sessionId);
        }
        break;
      case "session/load":
      case "session/resume": {
        const s = this.sessions.get(p.params.sessionId);
        if (s && s.replayTo === p.client) s.replayTo = null;
        if (ok && p.client) {
          this.session(p.params.sessionId).cwd ??= p.params?.cwd;
          this.view(p.client, p.params.sessionId);
          // Questions waiting for an answer are shown to whoever opens it.
          for (const perm of this.permissions.values())
            if (perm.sessionId === p.params.sessionId) this.showPermission(perm, p.client);
        }
        break;
      }
      case "session/prompt": {
        const s = this.sessions.get(p.params?.sessionId);
        if (s) s.busy = false;
        this.announce();
        break;
      }
      case "session/set_config_option":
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
      case "session/list":
        if (ok && Array.isArray(msg.result?.sessions)) {
          const live = new Map(this.live().map((l) => [l.sessionId, l]));
          for (const s of msg.result.sessions as Array<Record<string, unknown>>) {
            const l = live.get(String(s.sessionId));
            if (l) s._meta = { ...(s._meta as object), karm: l };
          }
        }
        break;
      case "session/close":
        this.sessions.delete(p.params?.sessionId);
        break;
    }

    if (p.client && p.clientId !== null && this.clients.has(p.client.device.id))
      p.client.device.send({ ...msg, id: p.clientId });
  }

  private askPermission(msg: RpcMessage): void {
    const sessionId = String(msg.params?.sessionId ?? "");
    const perm: Permission = {
      key: this.nextId("perm"),
      sessionId,
      agentId: msg.id!,
      params: msg.params,
      sentTo: new Map(),
    };
    this.permissions.set(perm.key, perm);
    for (const c of this.clients.values())
      if (c.session === sessionId) this.showPermission(perm, c);
    this.announce();
  }

  private showPermission(perm: Permission, client: Client): void {
    if (perm.sentTo.has(client)) return;
    const id = this.nextId("p");
    perm.sentTo.set(client, id);
    client.device.send({
      jsonrpc: "2.0",
      id,
      method: "session/request_permission",
      params: perm.params,
    });
  }

  // ── bookkeeping ────────────────────────────────────────────────────────

  private toAgent(msg: RpcMessage): void {
    this.ensureAgent();
    this.agent!.send(msg);
  }

  private session(id: string): Live {
    let s = this.sessions.get(id);
    if (!s) {
      s = { id, busy: false, replayTo: null };
      this.sessions.set(id, s);
    }
    clearTimeout(s.idleTimer);
    return s;
  }

  /** Point a device at a conversation (or none), and tidy up the one it left. */
  private view(client: Client, sessionId: string | null): void {
    const left = client.session;
    client.session = sessionId;
    if (left && left !== sessionId) this.maybeIdle(left);
    this.announce();
  }

  private detach(client: Client): void {
    if (!this.clients.delete(client.device.id)) return;
    for (const p of this.pending.values()) if (p.client === client) p.client = null;
    for (const perm of this.permissions.values()) perm.sentTo.delete(client);
    for (const s of this.sessions.values()) if (s.replayTo === client) s.replayTo = null;
    if (client.session) this.maybeIdle(client.session);
    this.announce();
  }

  /**
   * Close a conversation in the agent once nobody has looked at it for a while
   * and it isn't doing anything: each open one costs a process on this
   * computer. It can always be opened again from the list.
   */
  private maybeIdle(sessionId: string): void {
    const s = this.sessions.get(sessionId);
    if (!s) return;
    clearTimeout(s.idleTimer);
    s.idleTimer = setTimeout(
      () => {
        const viewed = [...this.clients.values()].some((c) => c.session === sessionId);
        const waiting = [...this.permissions.values()].some((p) => p.sessionId === sessionId);
        if (viewed || s.busy || waiting || !this.agent) return;
        const id = this.nextId("close");
        this.pending.set(id, {
          client: null,
          clientId: null,
          method: "session/close",
          params: { sessionId },
        });
        this.agent.send({ jsonrpc: "2.0", id, method: "session/close", params: { sessionId } });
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
    if (params.cwd === "." || (params.cwd === undefined && "mcpServers" in params))
      return { ...params, cwd: this.opts.workFolder() };
    return params;
  }
}
