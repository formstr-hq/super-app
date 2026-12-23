/**
 * A conversation with the agent on your home node (Claude Code, opencode, …)
 * over ACP. The agent works on the computer with its own tools; this store
 * shows what it says and does, and asks you when it needs permission.
 *
 * One store = one agent session. "Start fresh" opens a new session (empty
 * context) on the same connection.
 */
import { create } from "zustand";

import { AcpClient, type ContextUsage, type PermissionOption } from "../ai/acp/acpClient";
import { connectHomeNode } from "../ai/acp/homeNode";
import { uuid } from "../lib/uuid";

import { savedHomeNode } from "./homeNodeLink";

export type AgentStatus = "unpaired" | "idle" | "connecting" | "ready" | "working" | "offline";

export type AgentItem =
  | { kind: "user"; id: string; text: string }
  | { kind: "agent"; id: string; text: string }
  | { kind: "thought"; id: string; text: string }
  | { kind: "tool"; id: string; title: string; status: string; detail?: string }
  | {
      kind: "permission";
      id: string;
      title: string;
      detail?: string;
      options: PermissionOption[];
      /** The option chosen, once answered. */
      answer?: string;
    }
  | {
      kind: "note";
      id: string;
      text: string;
      /** A message to offer sending again. */ retry?: string;
    };

interface AgentState {
  status: AgentStatus;
  /** Why we're offline, in plain words. */
  problem: string | null;
  items: AgentItem[];
  usage: ContextUsage | null;
  connect(): Promise<void>;
  send(text: string): Promise<void>;
  answer(id: string, optionId: string | null): void;
  stop(): void;
  startFresh(): Promise<void>;
  disconnect(): void;
}

let client: AcpClient | null = null;
let connecting: Promise<void> | null = null;
/** Resolvers for permission requests waiting on the person. */
const waiting = new Map<string, (optionId: string | null) => void>();
/** The agent message being streamed in this turn, if any. */
let streamingId: string | null = null;
/** The message the agent is working on, until it answers. */
let inFlight: string | null = null;
/** Automatic reconnection after a dropped connection. */
let retryTimer: ReturnType<typeof setTimeout> | undefined;
let retries = 0;

/** A one-line description of what a tool wants to do. */
function describe(
  title: string | undefined,
  raw: Record<string, unknown> | undefined,
): string | undefined {
  if (raw && typeof raw.command === "string") return raw.command;
  if (raw && typeof raw.file_path === "string") return raw.file_path;
  if (raw && typeof raw.path === "string") return raw.path;
  return title && title.length > 60 ? title : undefined;
}

export const useAgentStore = create<AgentState>((set, get) => {
  const push = (item: AgentItem) => set((s) => ({ items: [...s.items, item] }));
  const patch = (id: string, change: Partial<AgentItem>) =>
    set((s) => ({
      items: s.items.map((it) => (it.id === id ? ({ ...it, ...change } as AgentItem) : it)),
    }));

  const lost = (why: string) => {
    client = null;
    streamingId = null;
    for (const resolve of waiting.values()) resolve(null);
    waiting.clear();
    if (inFlight !== null) {
      push({
        kind: "note",
        id: uuid(),
        text: "The connection dropped before the agent answered.",
        retry: inFlight,
      });
      inFlight = null;
    }
    set({ status: "offline", problem: why });
    // Keep trying in the background: the computer may be restarting Karm, or
    // the network coming back. 2s, 5s, 10s, then every 30s.
    clearTimeout(retryTimer);
    const delay = [2000, 5000, 10000][retries] ?? 30000;
    retries++;
    retryTimer = setTimeout(() => {
      if (!client && get().status === "offline") void get().connect();
    }, delay);
  };

  return {
    status: savedHomeNode() ? "idle" : "unpaired",
    problem: null,
    items: [],
    usage: null,

    connect() {
      if (client) return Promise.resolve();
      if (connecting) return connecting;
      const node = savedHomeNode();
      if (!node) {
        set({ status: "unpaired" });
        return Promise.resolve();
      }
      set({ status: "connecting", problem: null });
      connecting = (async () => {
        try {
          const duplex = await connectHomeNode({ npub: node.npub, relays: node.relays });
          const c = new AcpClient(duplex, {
            onMessageChunk(text) {
              if (!text) return;
              if (!streamingId) {
                streamingId = uuid();
                push({ kind: "agent", id: streamingId, text });
              } else {
                const id = streamingId;
                set((s) => ({
                  items: s.items.map((it) =>
                    it.id === id && it.kind === "agent" ? { ...it, text: it.text + text } : it,
                  ),
                }));
              }
            },
            onToolCall(tc) {
              streamingId = null; // text after a tool step starts a new bubble
              push({
                kind: "tool",
                id: tc.toolCallId,
                title: tc.title ?? tc.kind ?? "Working",
                status: tc.status ?? "pending",
                detail: describe(tc.title, tc.rawInput),
              });
            },
            onToolCallUpdate(tc) {
              const change: Partial<AgentItem> = {};
              if (tc.status) (change as { status: string }).status = tc.status;
              if (tc.title) (change as { title: string }).title = tc.title;
              patch(tc.toolCallId, change);
            },
            onUsage(usage) {
              set({ usage });
            },
            onPermissionRequest(req) {
              streamingId = null;
              const id = uuid();
              push({
                kind: "permission",
                id,
                title: req.title ?? "Use a tool",
                detail: describe(req.title, req.rawInput),
                options: req.options,
              });
              return new Promise((resolve) => waiting.set(id, resolve));
            },
          });
          // "." = the work folder the computer is set to (it decides, not the phone).
          await c.connect(".");
          client = c;
          retries = 0;
          set({ status: "ready", problem: null });
          // When the tunnel drops, say so instead of hanging.
          duplex.closed?.then(() => client === c && lost(`Lost the connection to ${node.name}.`));
        } catch (e) {
          const msg = (e as Error)?.message ?? "";
          lost(
            /auth|log ?in|sign ?in|credential|api key/i.test(msg)
              ? `Claude isn't signed in on ${node.name}. On that computer, open a terminal, run \`claude\`, and sign in. Then try again.`
              : `Can't reach ${node.name}. Is it on, with Karm running?`,
          );
        } finally {
          connecting = null;
        }
      })();
      return connecting;
    },

    async send(text) {
      const t = text.trim();
      if (!t) return;
      push({ kind: "user", id: uuid(), text: t });
      if (!client) await get().connect();
      if (!client) return;
      streamingId = null;
      set({ status: "working" });
      inFlight = t;
      try {
        const stop = await client.prompt(t);
        inFlight = null;
        if (stop === "max_tokens" || stop === "max_turn_requests")
          push({
            kind: "note",
            id: uuid(),
            text: "Claude stopped early: it ran out of room. Try Start fresh.",
          });
        set({ status: "ready" });
      } catch {
        if (client) {
          push({ kind: "note", id: uuid(), text: "That didn't go through. Try again." });
          set({ status: "ready" });
        }
      } finally {
        streamingId = null;
        if (client) inFlight = null;
      }
    },

    answer(id, optionId) {
      const resolve = waiting.get(id);
      if (!resolve) return;
      waiting.delete(id);
      patch(id, { answer: optionId ?? "reject" } as Partial<AgentItem>);
      resolve(optionId);
    },

    stop() {
      client?.cancel();
    },

    async startFresh() {
      const node = savedHomeNode();
      if (!client || !node) return;
      for (const resolve of waiting.values()) resolve(null);
      waiting.clear();
      await client.newSession(".");
      streamingId = null;
      set({
        items: [
          {
            kind: "note",
            id: uuid(),
            text: "Started fresh. The agent doesn't remember the earlier conversation.",
          },
        ],
        usage: null,
        status: "ready",
      });
    },

    disconnect() {
      const c = client;
      client = null;
      void c?.close();
      set({ status: savedHomeNode() ? "idle" : "unpaired", items: [], usage: null });
    },
  };
});
