/**
 * Your conversations with the agent on your home node (Claude Code, opencode,
 * …) over ACP. The agent works on the computer with its own tools; this store
 * shows what it says and does, and asks you when it needs permission.
 *
 * The home node shares one agent between your devices, so a conversation
 * started on the computer can be opened on the phone (and both see it live).
 * The conversation on screen is remembered per device, and reopened after a
 * dropped connection; the agent keeps working on the computer meanwhile.
 */
import { create } from "zustand";

import {
  AcpClient,
  type AgentCommand,
  type AgentInfo,
  type ConfigOption,
  type ContextUsage,
  type LiveSession,
  type PermissionOption,
  type SessionSummary,
} from "../ai/acp/acpClient";
import { connectHomeNode } from "../ai/acp/homeNode";
import { uuid } from "../lib/uuid";

import { savedHomeNode } from "./homeNodeLink";
import type { Project } from "./projects";

export type AgentStatus = "unpaired" | "idle" | "connecting" | "ready" | "working" | "offline";

export type AgentItem =
  | { kind: "user"; id: string; text: string; from?: string }
  | { kind: "agent"; id: string; text: string }
  | { kind: "thought"; id: string; text: string }
  | { kind: "tool"; id: string; title: string; status: string; detail?: string }
  | {
      kind: "permission";
      id: string;
      toolCallId?: string;
      title: string;
      detail?: string;
      options: PermissionOption[];
      /** The option chosen, once answered. */
      answer?: string;
      /** Answered on another device. */
      by?: string;
    }
  | {
      kind: "note";
      id: string;
      text: string;
      /** A message to offer sending again. */ retry?: string;
    };

/** Starting work from a project: its name, and what the agent is told with your first message. */
export interface AboutProject {
  id: string;
  name: string;
  intro: string;
}

interface AgentState {
  status: AgentStatus;
  /** Why we're offline, in plain words. */
  problem: string | null;
  items: AgentItem[];
  usage: ContextUsage | null;
  /** The conversation on screen. */
  sessionId: string | null;
  /** Its folder on the computer, when known. */
  cwd: string | null;
  /** Opening a conversation: its history is being replayed. */
  loading: boolean;
  /** The agent's choices for this conversation (model, mode, …). */
  options: ConfigOption[];
  /** Slash commands the agent offers. */
  commands: AgentCommand[];
  /** Conversations open on any device right now. */
  live: LiveSession[];
  /** All conversations, when listed. */
  sessions: SessionSummary[] | null;
  /** Agents on the computer (Claude Code, Codex, opencode, …), the default first. */
  agents: AgentInfo[];
  /** The agent of the conversation on screen. */
  agent: string | null;
  /** A new conversation being started: with which agent, since when. */
  starting: { name: string; since: number } | null;
  /** Projects on the computer; null until known, or if its Karm is too old for them. */
  projects: Project[] | null;
  /** Goes up when a project's board changes, so whoever shows it fetches it again. */
  boardChanges: Record<string, number>;
  /** The project this new conversation is about, until your first message tells the agent. */
  about: AboutProject | null;
  connect(): Promise<void>;
  send(text: string): Promise<void>;
  answer(id: string, optionId: string | null): void;
  stop(): void;
  /** A new conversation, in the computer's work folder or `cwd`, with an agent (else the default). */
  newConversation(cwd?: string, agent?: string, about?: AboutProject): Promise<void>;
  /** Kept for "Start fresh" (same as a new conversation). */
  startFresh(): Promise<void>;
  openConversation(sessionId: string, cwd?: string, agent?: string): Promise<void>;
  refreshSessions(): Promise<void>;
  /** Delete a conversation for good. Rejects with the reason if it can't. */
  deleteConversation(sessionId: string, agent?: string): Promise<void>;
  setOption(configId: string, value: string): Promise<void>;
  disconnect(): void;
}

let client: AcpClient | null = null;
let connecting: Promise<void> | null = null;
/** Resolvers for permission requests waiting on the person. */
const waiting = new Map<string, (optionId: string | null) => void>();
/** The bubble being streamed (agent text, thinking, or a replayed user message). */
let streaming: { kind: "agent" | "thought" | "user"; id: string } | null = null;
/** The message the agent is working on, until it answers. */
let inFlight: string | null = null;
let inFlightAbout: AboutProject | null = null;
/** Automatic reconnection after a dropped connection. */
let retryTimer: ReturnType<typeof setTimeout> | undefined;
let retries = 0;
/** Each open/new bumps this; a slow answer to an older one is ignored. */
let openSeq = 0;
/** Reopened once already after its agent stopped (don't loop on a crashing agent). */
let reopened = false;

/** Ask the home node something about Karm itself, e.g. "projects/save". */
export function karmRequest<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
  if (!client) return Promise.reject(new Error("Not connected to your computer right now."));
  return client.karm<T>(method, params);
}

const SESSION_KEY = "karm:session";
function savedSession(): { id: string; cwd?: string; agent?: string } | null {
  try {
    return JSON.parse(localStorage.getItem(SESSION_KEY) ?? "null");
  } catch {
    return null;
  }
}
function saveSession(id: string | null, cwd?: string | null, agent?: string | null): void {
  if (id)
    localStorage.setItem(
      SESSION_KEY,
      JSON.stringify({ id, cwd: cwd ?? undefined, agent: agent ?? undefined }),
    );
  else localStorage.removeItem(SESSION_KEY);
}

/** Karm's own board tools in plain words; other tools keep their title. */
export function toolTitle(title: string | undefined): string | undefined {
  const board = /^mcp__karm__(\w+)$/.exec(title ?? "");
  return board ? `Board: ${board[1].replace(/_/g, " ")}` : title;
}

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

/**
 * Claude Code's transcripts include its own bookkeeping as "user" messages
 * (command echoes, reminders). Those aren't things you said.
 */
export function isBookkeeping(text: string): boolean {
  return (
    /^\s*<(karm-project>|command-|local-command|system-reminder|bash-|user-prompt-submit|task-notification)/.test(
      text,
    ) || /^Caveat: The messages below were generated by the user/.test(text)
  );
}

export const useAgentStore = create<AgentState>((set, get) => {
  const push = (item: AgentItem) => set((s) => ({ items: [...s.items, item] }));
  const patch = (id: string, change: Partial<AgentItem>) =>
    set((s) => ({
      items: s.items.map((it) => (it.id === id ? ({ ...it, ...change } as AgentItem) : it)),
    }));

  /** Add streamed text to the current bubble of this kind, or start one. */
  const stream = (kind: "agent" | "thought" | "user", text: string, from?: string) => {
    if (!text) return;
    if (streaming?.kind === kind) {
      const id = streaming.id;
      set((s) => ({
        items: s.items.map((it) =>
          it.id === id && "text" in it ? ({ ...it, text: it.text + text } as AgentItem) : it,
        ),
      }));
      return;
    }
    const id = uuid();
    streaming = { kind, id };
    push(kind === "user" ? { kind, id, text, from } : { kind, id, text });
  };

  /** Forget unanswered questions without answering them (other devices still can). */
  const dropWaiting = () => waiting.clear();

  const lost = (why: string) => {
    client = null;
    streaming = null;
    dropWaiting();
    set({ status: "offline", problem: why, loading: false });
    // Keep trying in the background: the computer may be restarting Karm, or
    // the network coming back. 2s, 5s, 10s, then every 30s.
    clearTimeout(retryTimer);
    const delay = [2000, 5000, 10000][retries] ?? 30000;
    retries++;
    retryTimer = setTimeout(() => {
      if (!client && get().status === "offline") void get().connect();
    }, delay);
  };

  /** Show a conversation: clear the screen, then the agent replays it. */
  const open = async (
    c: AcpClient,
    sessionId: string | null,
    cwd?: string,
    agent?: string,
    project?: string,
  ) => {
    dropWaiting();
    streaming = null;
    const seq = ++openSeq;
    set({ items: [], usage: null, loading: !!sessionId, commands: [], options: [], about: null });
    if (sessionId) set({ starting: null });
    const opened = sessionId
      ? await c.loadSession(sessionId, cwd ?? ".", agent)
      : await c.newSession(cwd ?? ".", agent, project);
    // You moved on (opened something else) while this was slow: leave it.
    if (seq !== openSeq) return;
    streaming = null;
    const agentId = agent ?? c.agents.find((a) => a.default)?.id ?? null;
    saveSession(opened.sessionId, cwd, agentId);
    reopened = false;
    set({
      sessionId: opened.sessionId,
      cwd: cwd ?? null,
      agent: agentId,
      options: opened.configOptions,
      loading: false,
    });
  };

  return {
    status: savedHomeNode() ? "idle" : "unpaired",
    problem: null,
    items: [],
    usage: null,
    sessionId: null,
    cwd: null,
    loading: false,
    options: [],
    commands: [],
    live: [],
    sessions: null,
    agents: [],
    agent: null,
    starting: null,
    projects: null,
    boardChanges: {},
    about: null,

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
          // A change on another device can land together with our first list,
          // which is then already out of date.
          let projectsTold = false;
          const c = new AcpClient(duplex, {
            onMessageChunk: (text) => stream("agent", text),
            onThoughtChunk: (text) => stream("thought", text),
            onUserChunk(text, from) {
              if (isBookkeeping(text)) return;
              stream("user", text, from);
            },
            onToolCall(tc) {
              streaming = null; // text after a tool step starts a new bubble
              const item: AgentItem = {
                kind: "tool",
                id: tc.toolCallId,
                title: toolTitle(tc.title) ?? tc.kind ?? "Working",
                status: tc.status ?? "pending",
                detail: describe(tc.title, tc.rawInput),
              };
              if (get().items.some((it) => it.id === tc.toolCallId)) patch(tc.toolCallId, item);
              else push(item);
            },
            onToolCallUpdate(tc) {
              const change: Partial<AgentItem> = {};
              if (tc.status) (change as { status: string }).status = tc.status;
              if (tc.title) (change as { title?: string }).title = toolTitle(tc.title);
              patch(tc.toolCallId, change);
            },
            onUsage(usage) {
              set({ usage });
            },
            onConfigOptions(options) {
              set({ options });
            },
            onModeChange(modeId) {
              set((s) => ({
                options: s.options.map((o) =>
                  o.id === "mode" || o.category === "mode" ? { ...o, currentValue: modeId } : o,
                ),
              }));
            },
            onCommands(commands) {
              set({ commands });
            },
            onLive(live) {
              set({ live });
            },
            onProjects(projects) {
              projectsTold = true;
              set({ projects: projects as Project[] });
            },
            onBoard(projectId, cards) {
              set((s) => ({
                boardChanges: {
                  ...s.boardChanges,
                  [projectId]: (s.boardChanges[projectId] ?? 0) + 1,
                },
                projects:
                  s.projects?.map((p) =>
                    p.id === projectId && cards ? { ...p, cards: cards as Project["cards"] } : p,
                  ) ?? null,
              }));
            },
            onSessionEnded(reason) {
              streaming = null;
              set({ status: "ready" });
              const { sessionId, cwd, agent } = get();
              if (!sessionId) return;
              // Deleted on another device: nothing to reopen.
              if (/deleted/i.test(reason)) {
                void get().newConversation(cwd ?? undefined, agent ?? undefined);
                return;
              }
              // Its agent stopped (crashed, or was updated). Reopen once, which
              // restarts it; if that fails too, say so.
              if (!reopened) {
                reopened = true;
                push({ kind: "note", id: uuid(), text: `${reason}. Restarting it…` });
                void open(c, sessionId, cwd ?? undefined, agent ?? undefined).then(
                  () => push({ kind: "note", id: uuid(), text: "Back. Carry on." }),
                  () =>
                    push({ kind: "note", id: uuid(), text: `${reason}, and didn't come back.` }),
                );
              } else push({ kind: "note", id: uuid(), text: `${reason} again.` });
            },
            onPermissionResolved({ toolCallId, optionId, by }) {
              const item = get().items.find(
                (it) => it.kind === "permission" && !it.answer && it.toolCallId === toolCallId,
              );
              if (!item) return;
              waiting.delete(item.id);
              patch(item.id, { answer: optionId ?? "reject", by } as Partial<AgentItem>);
            },
            onPermissionRequest(req) {
              streaming = null;
              const id = uuid();
              push({
                kind: "permission",
                id,
                toolCallId: req.toolCallId,
                title: req.title ?? "Use a tool",
                detail: describe(req.title, req.rawInput),
                options: req.options,
              });
              return new Promise((resolve) => waiting.set(id, resolve));
            },
          });
          await c.initialize();
          set({ agents: c.agents });
          // An older Karm on the computer has no projects; everything else works.
          void c.karm<{ projects?: Project[] }>("projects/list").then(
            (res) => {
              if (!projectsTold) set({ projects: res?.projects ?? null });
            },
            () => set({ projects: null }),
          );
          // Reopen the conversation this device was on; else start a new one.
          // "." = the work folder the computer is set to (it decides, not the phone).
          const saved = c.capabilities.loadSession ? savedSession() : null;
          try {
            await open(c, saved?.id ?? null, saved?.cwd, saved?.agent);
          } catch (e) {
            if (!saved) throw e;
            await open(c, null); // it was deleted, or the agent changed
          }
          client = c;
          retries = 0;
          set({ status: "ready", problem: null });
          // A message lost in a drop: if it isn't in the conversation now, offer it again.
          if (inFlight !== null) {
            const sent = inFlight;
            const about = inFlightAbout;
            inFlight = null;
            inFlightAbout = null;
            const arrived = get().items.some((it) => it.kind === "user" && it.text === sent);
            if (!arrived) {
              set({ about });
              push({
                kind: "note",
                id: uuid(),
                text: "Your last message didn't reach the computer.",
                retry: sent,
              });
            }
          }
          void get().refreshSessions();
          // When the tunnel drops, say so instead of hanging.
          duplex.closed?.then(
            () =>
              client === c &&
              lost(
                `Lost the connection to ${node.name}. Your agent keeps working there; reconnecting…`,
              ),
          );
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
      streaming = null;
      push({ kind: "user", id: uuid(), text: t });
      if (!client) await get().connect();
      if (!client) return;
      streaming = null;
      const about = get().about;
      set({ status: "working", about: null });
      inFlight = t;
      inFlightAbout = about;
      const c = client;
      try {
        const stop = await c.prompt(t, about?.intro);
        inFlight = null;
        inFlightAbout = null;
        if (stop === "max_tokens" || stop === "max_turn_requests")
          push({
            kind: "note",
            id: uuid(),
            text: "The agent stopped early: it ran out of room. Try a new conversation.",
          });
        if (client === c) set({ status: "ready" });
      } catch {
        if (client === c) {
          inFlight = null;
          inFlightAbout = null;
          set({ about });
          push({ kind: "note", id: uuid(), text: "That didn't go through. Try again.", retry: t });
          set({ status: "ready" });
        }
      } finally {
        streaming = null;
        void get().refreshSessions();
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

    async newConversation(cwd, agent, about) {
      if (!client) return;
      const info = get().agents;
      const name =
        info.find((a) => a.id === agent)?.name ?? info.find((a) => a.default)?.name ?? "your agent";
      set({ starting: { name, since: Date.now() } });
      try {
        const seq = openSeq + 1;
        await open(client, null, cwd, agent, about?.id);
        if (about && seq === openSeq) set({ about });
      } catch (e) {
        set({ loading: false });
        push({
          kind: "note",
          id: uuid(),
          text: `${name} couldn't start a conversation: ${(e as Error)?.message ?? "unknown error"}`,
        });
        return;
      } finally {
        if (get().starting?.name === name) set({ starting: null });
      }
      set({ status: "ready" });
      void get().refreshSessions();
    },

    startFresh() {
      return get().newConversation(get().cwd ?? undefined, get().agent ?? undefined);
    },

    async openConversation(sessionId, cwd, agent) {
      if (!client || sessionId === get().sessionId) return;
      try {
        await open(client, sessionId, cwd, agent);
        set({ status: "ready" });
      } catch {
        set({ loading: false });
        push({ kind: "note", id: uuid(), text: "Couldn't open that conversation." });
      }
    },

    async deleteConversation(sessionId, agent) {
      if (!client) throw new Error("Not connected");
      await client.deleteSession(sessionId, agent);
      set((s) => ({ sessions: s.sessions?.filter((x) => x.sessionId !== sessionId) ?? null }));
      if (get().sessionId === sessionId)
        await get().newConversation(get().cwd ?? undefined, get().agent ?? undefined);
    },

    async refreshSessions() {
      if (!client?.capabilities.list) return;
      try {
        set({ sessions: await client.listSessions() });
      } catch {
        /* the list is a nicety; keep the old one */
      }
    },

    async setOption(configId, value) {
      if (!client) return;
      const before = get().options;
      // Show the choice at once; the agent confirms (or we put it back).
      set({
        options: before.map((o) => (o.id === configId ? { ...o, currentValue: value } : o)),
      });
      try {
        const options = await client.setConfigOption(configId, value);
        if (options.length) set({ options });
      } catch {
        set({ options: before });
      }
    },

    disconnect() {
      const c = client;
      client = null;
      void c?.close();
      saveSession(null);
      set({
        status: savedHomeNode() ? "idle" : "unpaired",
        items: [],
        usage: null,
        sessionId: null,
        sessions: null,
        projects: null,
        about: null,
        live: [],
      });
    },
  };
});
