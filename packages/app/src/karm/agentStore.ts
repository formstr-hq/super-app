/**
 * Your conversations with the agent on your home node (Claude Code, opencode,
 * …) over ACP. The agent works on the computer with its own tools; this store
 * shows what it says and does, and asks you when it needs permission.
 *
 * The home node shares one agent between your devices, so a conversation
 * started on the computer can be opened on the phone (and both see it live).
 * The conversation on screen is remembered per device, and reopened after a
 * dropped connection; the agent keeps working on the computer meanwhile.
 *
 * What you send is kept in the outbox until the computer has it. Reconnecting
 * is quick while Karm is on screen, and immediate when it comes back on screen
 * or the network changes (comeback.ts); in the background it doesn't try.
 */
import type { NostrDuplex } from "@formstr/nostr-transport";
import { create } from "zustand";

import {
  AcpClient,
  type AgentCommand,
  type AgentInfo,
  type ChatAttachment,
  type ConfigOption,
  type ContextUsage,
  type FormAnswer,
  type FormField,
  type IncomingAttachment,
  type KarmNotification,
  type LiveSession,
  type PermissionOption,
  type SessionSummary,
} from "../ai/acp/acpClient";
import { connectHomeNode, getTransportRuntime, homeNodeRelays } from "../ai/acp/homeNode";
import { ConnectionLost, JsonRpcError } from "../ai/acp/jsonrpc";
import { uuid } from "../lib/uuid";
import { useSettingsStore } from "../stores/settingsStore";

import { useOrgAsks, type BotAsk } from "./askStore";
import { getAttachmentData, removeAttachmentData } from "./attachmentStore";
import { splitFileLinks } from "./chatAttachments";
import { hasNetwork, onScreen, watchComebacks } from "./comeback";
import {
  activeConversationTab,
  clearConversationTabs,
  loadConversationTabs,
  newConversationTab,
  openSessionTabState,
  removeTabState,
  saveConversationTabs,
  selectTabState,
  syncTabsWithSessions,
  tabForSession,
  updateTabState,
  type ConversationTab,
  type ConversationTabsState,
} from "./conversationTabState";
import { allowDrive, driveLogin } from "./driveLogin";
import { savedHomeNode, setActiveHomeNode } from "./homeNodeLink";
import { ensureNodeAccess, rememberNodeAccess } from "./nodeAccess";
import {
  askForNotificationsOnGesture,
  backgroundWatchingActive,
  deliverNotification,
  dismissNotification,
  hasSeenNotification,
  initializeNotificationSeen,
  notificationsReady,
  rememberNotification,
  seenNotificationIds,
  syncBackgroundWatching,
} from "./notifications";
import { addUnsent, changeUnsent, removeUnsent, unsentFor, type Unsent } from "./outbox";
import type { Project } from "./projects";
import { loadReplied, saveReplied, withReply, type Replied } from "./replied";
import { playReplyPop } from "./replySound";
import { applyNews, type ScheduledTask } from "./taskNews";
import { diagnose, troubleText, type Trouble } from "./trouble";
import { VOICE_INTRO, withoutIntro } from "./voice/spokenReply";

export type AgentStatus = "unpaired" | "idle" | "connecting" | "ready" | "working" | "offline";

export type AgentItem =
  | {
      kind: "user";
      id: string;
      text: string;
      from?: string;
      /** Images and files sent with this message. */
      attachments?: ChatAttachment[];
      /** Sent from this device (so its own echo is dropped). */
      mine?: true;
      /**
       * Not on the computer yet: on its way, waiting for a connection, or not
       * sent before you say so (it's old, or its conversation is gone).
       */
      unsent?: "sending" | "waiting" | "ask";
    }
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
      kind: "question";
      id: string;
      toolCallId?: string;
      message: string;
      fields: FormField[];
      /** The answers sent; undefined while waiting, null if dismissed or cancelled. */
      answer?: FormAnswer | null;
      /** Answered on another device. */
      by?: string;
    }
  | {
      kind: "note";
      id: string;
      text: string;
      /** A message to offer sending again. */ retry?: string;
      retryAttachments?: ChatAttachment[];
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
  /** What's wrong with the connection. Can be set for a moment while it's still "ready". */
  trouble: Trouble | null;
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
  /** Scheduled tasks on the computer; null until known, `false` if it can't do them. */
  scheduled: ScheduledTask[] | null | false;
  /** The computer's time zone, which their times are in. */
  scheduledZone?: string;
  /** Goes up when a project's board changes, so whoever shows it fetches it again. */
  boardChanges: Record<string, number>;
  /** The project this new conversation is about, until your first message tells the agent. */
  about: AboutProject | null;
  /** Conversations open as tabs in the Conversations screen. */
  tabs: ConversationTab[];
  /** The tab on screen. */
  activeTabKey: string | null;
  /** Conversations not open as tabs that have a reply you haven't seen, the latest first. */
  replied: Replied[];
  /** You've seen the replies in these conversations; without any, in all of them. */
  markRead(sessionIds?: string[]): void;
  connect(): Promise<void>;
  /** Check the connection, or try again, right now. */
  retryNow(): void;
  /** `voice`: you said it, and will hear the reply (conversation mode). `steer`: send it now. */
  send(
    text: string,
    opts?: { voice?: boolean; steer?: boolean; attachments?: ChatAttachment[] },
  ): void;
  /** Send a queued message now, interrupting what the agent is doing. */
  sendNow(id: string): Promise<void>;
  /** Your answer about a message that waits for one (`unsent: "ask"`). */
  sendWaiting(id: string, yes: boolean): void;
  answer(id: string, optionId: string | null): void;
  /** Answer a form question (opencode's question tool), or dismiss it with null. */
  answerQuestion(id: string, answer: FormAnswer | null): void;
  stop(): void;
  /** A new conversation, in the computer's work folder or `cwd`, with an agent (else the default). */
  newConversation(cwd?: string, agent?: string, about?: AboutProject): Promise<void>;
  /** Use another computer: disconnect from the current one, then connect to this one. */
  switchNode(npub: string): Promise<void>;
  /** A new conversation on a particular computer, switching to it if needed. */
  newConversationOn(
    nodeNpub: string,
    cwd?: string,
    agent?: string,
    about?: AboutProject,
  ): Promise<void>;
  /** Kept for "Start fresh" (same as a new conversation). */
  startFresh(): Promise<void>;
  openConversation(sessionId: string, cwd?: string, agent?: string): Promise<void>;
  /** Switch to an open tab; clears its ready dot and loads its conversation. */
  selectTab(key: string): Promise<void>;
  /** Close a tab view; the conversation stays in the list and keeps running. */
  closeTab(key: string): Promise<void>;
  /** Remember unsent text in the active tab. */
  setDraft(text: string): void;
  refreshSessions(): Promise<void>;
  /** Delete a conversation for good. Rejects with the reason if it can't. */
  deleteConversation(sessionId: string, agent?: string): Promise<void>;
  setOption(configId: string, value: string): Promise<void>;
  /** Stop and forget the connection. `keepSession` leaves the computer's saved conversation as it was. */
  disconnect(opts?: { keepSession?: boolean }): void;
}

let client: AcpClient | null = null;
/** The connection itself; there before `client`, which has a conversation open. */
let tunnel: NostrDuplex | null = null;
let connecting: Promise<void> | null = null;
/** Goes up when this device is pointed at another computer: older attempts are dropped. */
let generation = 0;
/** Resolvers for permission requests waiting on the person. */
const waiting = new Map<string, (optionId: string | null) => void>();
/** Resolvers for form questions (e.g. opencode's question tool) waiting on the person. */
const formWaiting = new Map<string, (answer: FormAnswer | null) => void>();
/** The bubble being streamed (agent text, thinking, or a replayed user message). */
let streaming: {
  kind: "agent" | "thought" | "user";
  id: string;
  messageId?: string;
} | null = null;
/** Messages already sent over the current connection. */
let onTheWay = new Set<string>();
/** Restores and sends queued messages one at a time, in their order. */
let deliveryChain: Promise<void> = Promise.resolve();
/** Automatic reconnection after a dropped connection. */
let retryTimer: ReturnType<typeof setTimeout> | undefined;
let retries = 0;
let readyAt = 0;
/** Stops watching whether the computer's relays can be reached. */
let stopWatchingRelays: (() => void) | undefined;
let troubleTimer: ReturnType<typeof setTimeout> | undefined;

/** Waits before each attempt; the last one repeats. */
const RETRY_MS = [1_000, 2_000, 4_000, 8_000, 15_000];
/** A connection that lasted this long wasn't part of the trouble: reconnect at once. */
const STEADY_MS = 30_000;
/** Relays gone for this long are worth mentioning. */
const NOTICE_MS = 3_000;
/** Not confirmed after this long: say the message is waiting. */
const SLOW_MS = 3_000;
/** After a network change the computer may need a moment too (the same router). */
const CHECK_NETWORK_MS = 15_000;
/** An unsent message older than this may not be what you want any more. */
const ASK_AFTER_MS = 10 * 60_000;
/** Each open/new bumps this; a slow answer to an older one is ignored. */
let openSeq = 0;
/** Reopened once already after its agent stopped (don't loop on a crashing agent). */
let reopened = false;

/** Ask the home node something about Karm itself, e.g. "projects/save". */
export function karmRequest<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
  if (!client || useAgentStore.getState().trouble) return Promise.reject(new ConnectionLost());
  return client.karm<T>(method, params);
}

/** Karm's own tools in plain words; other tools keep their title. */
export function toolTitle(title: string | undefined): string | undefined {
  const drive = /^mcp__karm__(list|download|upload)_drive_files?$/.exec(title ?? "");
  if (drive) return `Drive: ${drive[1] === "list" ? "list files" : `${drive[1]} file`}`;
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
    /^\s*<(karm-project>|karm-voice>|command-|local-command|system-reminder|bash-|user-prompt-submit|task-notification)/.test(
      text,
    ) || /^Caveat: The messages below were generated by the user/.test(text)
  );
}

export const useAgentStore = create<AgentState>((set, get) => {
  const initialNode = savedHomeNode()?.npub ?? null;
  const initialTabs = loadConversationTabs(initialNode);
  let tabsNode: string | null = initialNode;
  /**
   * Messages the computer has, whose turn isn't over. The agent may not have
   * written them down yet (they can be waiting for its current turn), so
   * reopening their conversation wouldn't show them. `done`: the turn ended
   * while the conversation was loading, perhaps too late for that replay.
   */
  const confirmed = new Map<string, Unsent & { done?: boolean }>();
  /** The conversation being loaded right now. */
  let loadingSession: string | null = null;

  /**
   * The same message, as far as a replay can tell. Not by file name: a second
   * "image.png" is saved, and replayed, as "image (2).png".
   */
  const sameShown = (
    a: { text: string; attachments?: ChatAttachment[] },
    b: { text: string; attachments?: ChatAttachment[] },
  ) => a.text.trim() === b.text.trim() && !a.attachments?.length === !b.attachments?.length;

  const tabsNow = (state?: Pick<AgentState, "tabs" | "activeTabKey">): ConversationTabsState => {
    const s = state ?? get();
    return { tabs: s.tabs, activeKey: s.activeTabKey };
  };
  const applyTabs = (next: ConversationTabsState, nodeNpub?: string | null) => {
    saveConversationTabs(nodeNpub ?? savedHomeNode()?.npub ?? null, next);
    set({ tabs: next.tabs, activeTabKey: next.activeKey });
    // From here on its tab knows.
    setReplied(get().replied.filter((r) => !tabForSession(next, r.sessionId)));
  };
  const setReplied = (replied: Replied[]) => {
    if (replied.length === get().replied.length && !replied.some((r, i) => r !== get().replied[i]))
      return;
    saveReplied(savedHomeNode()?.npub, replied);
    set({ replied });
  };
  const updateTab = (key: string, patch: Partial<Omit<ConversationTab, "key">>) => {
    const current = tabsNow();
    const next = updateTabState(current, key, patch);
    if (next !== current) applyTabs(next);
    return next;
  };
  const activeTabNow = () => activeConversationTab(tabsNow());

  const push = (item: AgentItem) => set((s) => ({ items: [...s.items, item] }));
  const patch = (id: string, change: Partial<AgentItem>) =>
    set((s) => ({
      items: s.items.map((it) => (it.id === id ? ({ ...it, ...change } as AgentItem) : it)),
    }));

  /** Add streamed text to the current bubble of this kind, or start one. */
  const stream = (
    kind: "agent" | "thought" | "user",
    text: string,
    from?: string,
    messageId?: string,
  ) => {
    if (!text) return;
    const same =
      streaming?.kind === kind &&
      (kind !== "user" || !messageId || !streaming.messageId || streaming.messageId === messageId);
    if (same) {
      const id = streaming!.id;
      set((s) => ({
        items: s.items.map((it) =>
          it.id === id && "text" in it ? ({ ...it, text: it.text + text } as AgentItem) : it,
        ),
      }));
      return;
    }
    const id = kind === "user" && messageId ? messageId : uuid();
    streaming = { kind, id, ...(messageId ? { messageId } : {}) };
    push(kind === "user" ? { kind, id, text, from } : { kind, id, text });
  };

  /** Add an incoming image/file to the user bubble it came with, or start one. */
  const addUserAttachment = (attachment: IncomingAttachment, from?: string, messageId?: string) => {
    const full: ChatAttachment = { ...attachment, id: uuid() };
    const sameStream =
      streaming?.kind === "user" &&
      (!messageId || !streaming.messageId || streaming.messageId === messageId);
    const id = messageId ?? (sameStream ? streaming!.id : undefined) ?? uuid();
    streaming = { kind: "user", id, ...(messageId ? { messageId } : {}) };
    const existing = get().items.find((it) => it.id === id && it.kind === "user");
    if (existing?.kind === "user") {
      const list = existing.attachments ?? [];
      // One image travels as an inline block and a file link; show it once.
      const isFileLink = attachment.kind === "image" && !attachment.data;
      const placeholder = isFileLink
        ? list.findIndex((a) => a.kind === "image" && a.data && a.name === "Image" && !a.uri)
        : attachment.kind === "image" && attachment.data
          ? list.findIndex((a) => a.kind === "image" && !a.data)
          : -1;
      if (placeholder >= 0) {
        patch(id, {
          attachments: list.map((a, i) =>
            i !== placeholder
              ? a
              : isFileLink
                ? {
                    ...a,
                    name: attachment.name,
                    uri: attachment.uri,
                    ...(attachment.size ? { size: attachment.size } : {}),
                  }
                : {
                    ...a,
                    data: attachment.data,
                    mime: attachment.mime || a.mime,
                    ...(attachment.size ? { size: attachment.size } : {}),
                  },
          ),
        } as Partial<AgentItem>);
        return;
      }
      const duplicate = list.some(
        (a) =>
          (!!a.uri && a.uri === attachment.uri) ||
          (!!a.data &&
            !!attachment.data &&
            a.data === attachment.data &&
            a.name === attachment.name),
      );
      if (duplicate) return;
      patch(id, {
        attachments: [...list, full],
      } as Partial<AgentItem>);
      return;
    }
    push({ kind: "user", id, text: "", from, attachments: [full] });
  };

  const isOwnMessage = (messageId: string | undefined) =>
    !!messageId && get().items.some((it) => it.kind === "user" && it.id === messageId && it.mine);

  /** Fill in attachment bytes kept in IndexedDB after a reload, keeping what's still there. */
  const hydrateAttachments = async (
    attachments: ChatAttachment[] | undefined,
  ): Promise<{ attachments: ChatAttachment[]; missing: ChatAttachment[] }> => {
    if (!attachments?.length) return { attachments: attachments ?? [], missing: [] };
    const checked = await Promise.all(
      attachments.map(async (a) => {
        if (a.data) return { ok: a as ChatAttachment };
        const data = await getAttachmentData(a.id);
        return data ? { ok: { ...a, data } as ChatAttachment } : { missing: a };
      }),
    );
    return {
      attachments: checked.flatMap((x) => (x.ok ? [x.ok] : [])),
      missing: checked.flatMap((x) => (x.missing ? [x.missing] : [])),
    };
  };

  const sameMessage = (
    a: { text: string; attachments?: ChatAttachment[] },
    b: { text: string; attachments?: ChatAttachment[] },
  ) => {
    if (a.text !== b.text) return false;
    const key = (list?: ChatAttachment[]) =>
      JSON.stringify((list ?? []).map((x) => [x.name, x.size, x.mime]));
    return key(a.attachments) === key(b.attachments);
  };

  /** Forget unanswered questions without answering them (other devices still can). */
  const dropWaiting = () => {
    waiting.clear();
    formWaiting.clear();
  };

  const relays = () => homeNodeRelays(savedHomeNode()?.relays);
  const reachable = () => getTransportRuntime().reachable(relays());
  const connectionWanted = () => onScreen() || backgroundWatchingActive();

  /** Retry transport failures automatically. A rejected startup needs user action. */
  const lost = (why?: string) => {
    client = null;
    tunnel = null;
    streaming = null;
    dropWaiting();
    clearTimeout(troubleTimer);
    const trouble = why ? null : diagnose(relays(), getTransportRuntime().status(), hasNetwork());
    set((s) => ({
      status: "offline",
      trouble,
      problem: why ?? troubleText(trouble!, savedHomeNode()?.name ?? "your computer"),
      loading: false,
      items: s.items.map((it) =>
        it.kind === "user" && it.unsent === "sending" ? { ...it, unsent: "waiting" as const } : it,
      ),
    }));
    clearTimeout(retryTimer);
    if (why) {
      stopWatchingRelays?.();
      readyAt = retries = 0;
      return;
    }
    let delay = RETRY_MS[Math.min(retries, RETRY_MS.length - 1)];
    if (readyAt && Date.now() - readyAt >= STEADY_MS) delay = retries = 0;
    else retries++;
    readyAt = 0;
    // Out of sight: coming back retries at once (retryNow), unless the phone's
    // background service is keeping the connection open on purpose.
    if (!connectionWanted()) return;
    retryTimer = setTimeout(() => {
      if (!client && get().status === "offline" && connectionWanted()) void get().connect();
    }, delay);
  };

  /**
   * Follow whether the computer's relays can be reached. A short gap doesn't
   * end the connection, but it's said; when a relay is back, don't wait.
   */
  const watchRelays = () => {
    stopWatchingRelays?.();
    const notice = () => {
      clearTimeout(troubleTimer);
      troubleTimer = setTimeout(() => {
        if (reachable() || (!tunnel && !connecting)) return;
        const trouble = diagnose(relays(), getTransportRuntime().status(), hasNetwork());
        set((s) => ({
          trouble,
          items: s.items.map((it) =>
            it.kind === "user" && it.unsent === "sending"
              ? { ...it, unsent: "waiting" as const }
              : it,
          ),
        }));
      }, NOTICE_MS);
    };
    stopWatchingRelays = getTransportRuntime().onReachable(relays(), (up) => {
      if (!up) return notice();
      clearTimeout(troubleTimer);
      if (tunnel || connecting) set({ trouble: null });
      else if (get().status === "offline" && connectionWanted()) void get().connect();
    });
    if (!reachable()) notice();
  };

  // ── messages the computer doesn't have yet ─────────────────────────────

  const unsentHere = () => unsentFor(savedHomeNode()?.npub ?? "");

  /** The computer has it. */
  const arrived = (id: string) => {
    removeUnsent(id);
    patch(id, { unsent: undefined } as Partial<AgentItem>);
  };

  /** The computer says it has it: remember it until its turn is over. */
  const accepted = (id: string) => {
    const m = unsentHere().find((x) => x.id === id);
    if (m) confirmed.set(id, m);
    arrived(id);
  };

  /** Its turn is over, so the agent's own history is right about it from now on. */
  const turnOver = (id: string) => {
    const m = confirmed.get(id);
    if (m && m.sessionId === loadingSession) confirmed.set(id, { ...m, done: true });
    else confirmed.delete(id);
  };

  /** Show a conversation's unsent messages after everything else. */
  const showUnsent = (sessionId: string | null) => {
    for (const m of unsentHere())
      if (m.sessionId === sessionId && !get().items.some((it) => it.id === m.id)) {
        push({
          kind: "user",
          id: m.id,
          text: m.text,
          ...(m.attachments?.length ? { attachments: m.attachments } : {}),
          mine: true,
          unsent: m.ask ? "ask" : "waiting",
        });
        if (m.attachments?.some((a) => !a.data))
          void hydrateAttachments(m.attachments).then(({ attachments }) =>
            patch(m.id, { attachments } as Partial<AgentItem>),
          );
      }
  };

  /** Show messages the computer has that this conversation's replay left out. */
  const showConfirmed = (messages: Unsent[], sessionId: string | null) => {
    const shown = get().items;
    const replayed = shown.filter((it) => it.kind === "user" && !it.mine);
    for (const m of messages) {
      if (m.sessionId !== sessionId || shown.some((it) => it.id === m.id)) continue;
      // You may have said the same thing before: those come first in the replay.
      const same = replayed.filter((it) => it.kind === "user" && sameShown(it, m)).length;
      if (same > (m.earlier ?? 0)) continue;
      push({
        kind: "user",
        id: m.id,
        text: m.text,
        ...(m.attachments?.length ? { attachments: m.attachments } : {}),
        mine: true,
      });
    }
  };

  const deliver = async (
    c: AcpClient,
    m: Unsent,
    attachments: ChatAttachment[] | undefined = m.attachments,
  ) => {
    const tabKey = get().activeTabKey;
    const promptSession = c.currentSession;
    if (client !== c || !promptSession) {
      onTheWay.delete(m.id);
      return;
    }
    const stillActive = () =>
      client === c && get().activeTabKey === tabKey && c.currentSession === promptSession;
    onTheWay.add(m.id);
    const shown = get().items;
    const before = shown.slice(
      0,
      Math.max(
        0,
        shown.findIndex((it) => it.id === m.id),
      ),
    );
    changeUnsent(m.id, {
      tried: true,
      earlier: before.filter((it) => it.kind === "user" && sameShown(it, m)).length,
    });
    streaming = null;
    set({ status: "working" });
    // An older computer doesn't confirm: all we can do is assume.
    patch(m.id, { unsent: c.messageIds ? "sending" : undefined } as Partial<AgentItem>);
    const slow = setTimeout(() => {
      if (!stillActive()) return;
      const it = get().items.find((x) => x.id === m.id);
      if (it?.kind === "user" && it.unsent === "sending")
        patch(m.id, { unsent: "waiting" } as Partial<AgentItem>);
    }, SLOW_MS);
    try {
      const extra = [m.about?.intro, m.voice && VOICE_INTRO].filter(Boolean).join("\n\n");
      const stop = await c.prompt(
        m.text,
        extra || undefined,
        c.messageIds ? m.id : undefined,
        m.steer ? { steer: true } : undefined,
        attachments,
      );
      arrived(m.id);
      turnOver(m.id);
      if (!stillActive()) return;
      if (stop === "max_tokens" || stop === "max_turn_requests")
        push({
          kind: "note",
          id: uuid(),
          text: "The agent stopped early: it ran out of room. Try a new conversation.",
        });
      set({ status: "ready" });
    } catch (e) {
      // Still in the outbox: it goes out again once we're connected.
      if (e instanceof ConnectionLost) return;
      arrived(m.id);
      confirmed.delete(m.id);
      if (!stillActive()) return;
      set({ about: m.about ?? null, status: "ready" });
      push({
        kind: "note",
        id: uuid(),
        text: "That didn't go through. Try again.",
        retry: m.text,
        ...(attachments?.length ? { retryAttachments: attachments } : {}),
      });
    } finally {
      clearTimeout(slow);
      if (client === c) {
        if (stillActive()) streaming = null;
        void get().refreshSessions();
      }
    }
  };

  /** Send what's waiting for the conversation on screen, in order. */
  const flush = () => {
    const c = client;
    if (!c?.currentSession || get().loading || get().starting) return;
    const sessionId = c.currentSession;
    for (const m of unsentHere()) {
      if (m.sessionId !== sessionId || m.ask || onTheWay.has(m.id)) continue;
      if (m.tried && !c.messageIds) {
        // This computer can't recognise a repeat: look, and ask if it isn't there.
        const there = get().items.some(
          (it) => it.kind === "user" && it.id !== m.id && sameMessage(it, m),
        );
        removeUnsent(m.id);
        set((s) => ({ items: s.items.filter((it) => it.id !== m.id) }));
        if (there) continue;
        set({ about: m.about ?? null });
        push({
          kind: "note",
          id: uuid(),
          text: "Your last message didn't reach the computer.",
          retry: m.text,
          ...(m.attachments?.length ? { retryAttachments: m.attachments } : {}),
        });
      } else if (Date.now() - m.at > ASK_AFTER_MS) {
        changeUnsent(m.id, { ask: true });
        patch(m.id, { unsent: "ask" } as Partial<AgentItem>);
      } else {
        // Reserve the place before restoring bytes, so another flush can't send it twice.
        onTheWay.add(m.id);
        deliveryChain = deliveryChain
          .then(async () => {
            if (client !== c || c.currentSession !== sessionId) {
              onTheWay.delete(m.id);
              return;
            }
            if (!unsentHere().some((x) => x.id === m.id)) {
              onTheWay.delete(m.id);
              return;
            }
            let attachments = m.attachments;
            if (attachments?.some((a) => !a.data)) {
              const hydrated = await hydrateAttachments(attachments);
              const ready = hydrated.attachments;
              const missing = hydrated.missing;
              if (missing.length) {
                const names = missing.map((a) => `"${a.name}"`).join(", ");
                void removeAttachmentData(missing.map((a) => a.id));
                changeUnsent(m.id, { attachments: ready.length ? ready : undefined });
                patch(m.id, {
                  attachments: ready.length ? ready : undefined,
                } as Partial<AgentItem>);
                if (client !== c || c.currentSession !== sessionId) {
                  onTheWay.delete(m.id);
                  return;
                }
                if (ready.length) {
                  push({
                    kind: "note",
                    id: uuid(),
                    text: `Couldn't restore ${names}. The other attachments were kept.`,
                  });
                } else if (m.text.trim()) {
                  // Bytes never reached the device: keep and send what you wrote.
                  if (client === c) {
                    push({
                      kind: "note",
                      id: uuid(),
                      text: `Couldn't restore ${names}, so the text was sent without it.`,
                    });
                  }
                  void deliver(c, { ...m, attachments: undefined }, undefined);
                  return;
                } else {
                  removeUnsent(m.id);
                  set((s) => ({ items: s.items.filter((it) => it.id !== m.id) }));
                  onTheWay.delete(m.id);
                  if (client === c) {
                    set({ status: "ready" });
                    push({
                      kind: "note",
                      id: uuid(),
                      text: `Couldn't restore ${names}. Attach it again.`,
                    });
                  }
                  return;
                }
              }
              attachments = ready;
              if (!attachments.length) {
                removeUnsent(m.id);
                set((s) => ({ items: s.items.filter((it) => it.id !== m.id) }));
                onTheWay.delete(m.id);
                return;
              }
            }
            if (client !== c || c.currentSession !== sessionId) {
              onTheWay.delete(m.id);
              return;
            }
            if (!unsentHere().some((x) => x.id === m.id)) {
              onTheWay.delete(m.id);
              return;
            }
            // Synchronously writes the prompt before returning; next item waits its turn.
            void deliver(c, m, attachments);
          })
          .catch(() => {
            onTheWay.delete(m.id);
          });
      }
    }
  };

  /** Drop what the computer already has from the outbox. Returns those messages. */
  const findArrived = async (c: AcpClient): Promise<Unsent[]> => {
    const mine = unsentHere();
    if (!mine.length || !c.messageIds) return [];
    const { ids } = await c.karm<{ ids: string[] }>("messages/accepted", {
      ids: mine.map((m) => m.id),
    });
    const there = mine.filter((m) => ids.includes(m.id));
    for (const m of there) {
      confirmed.set(m.id, m);
      removeUnsent(m.id);
    }
    return there;
  };

  /** Show a conversation: clear the screen, then the agent replays it. */
  const open = async (
    c: AcpClient,
    sessionId: string | null,
    cwd?: string,
    agent?: string,
    project?: string,
  ): Promise<string | null> => {
    dropWaiting();
    streaming = null;
    const seq = ++openSeq;
    loadingSession = sessionId;
    // Over before this load began, so it will be in the replay.
    for (const m of confirmed.values()) if (m.done) confirmed.delete(m.id);
    const tab = activeTabNow();
    const openCwd = cwd ?? tab?.cwd;
    set({ items: [], usage: null, loading: !!sessionId, commands: [], options: [], about: null });
    if (sessionId) set({ starting: null });
    const opened = sessionId
      ? await c.loadSession(sessionId, openCwd ?? ".", agent)
      : await c.newSession(openCwd ?? ".", agent, project);
    // You moved on (opened something else) while this was slow: leave it.
    if (seq !== openSeq) return null;
    streaming = null;
    const agentId = agent ?? c.agents.find((a) => a.default)?.id ?? null;
    const activeKey = get().activeTabKey;
    if (activeKey) {
      const current = tabsNow();
      const next = updateTabState(current, activeKey, {
        sessionId: opened.sessionId,
        cwd: openCwd,
        agent: agentId ?? undefined,
      });
      if (next !== current) applyTabs(next);
    }
    reopened = false;
    // Written while no conversation was open: they start this one if it's new.
    for (const m of unsentHere())
      if (m.sessionId === null)
        changeUnsent(m.id, { sessionId: opened.sessionId, ask: m.ask || !!sessionId });
    set({
      sessionId: opened.sessionId,
      cwd: openCwd ?? null,
      agent: agentId,
      options: opened.configOptions,
      loading: false,
    });
    showConfirmed([...confirmed.values()], opened.sessionId);
    loadingSession = null;
    for (const m of confirmed.values()) if (m.done) confirmed.delete(m.id);
    showUnsent(opened.sessionId);
    return opened.sessionId;
  };

  const onConversationPage = () =>
    typeof window !== "undefined" && /^\/agent(?:\/|$)/.test(window.location.pathname);

  const viewingNotification = (n: KarmNotification) =>
    onConversationPage() &&
    !!n.sessionId &&
    get().sessionId === n.sessionId &&
    document.visibilityState !== "hidden";

  /** There's a reply in this conversation; remember it unless you're looking at it. */
  const gotReply = (sessionId: string, agent?: string) => {
    const tab = tabForSession(tabsNow(), sessionId);
    if (!tab) {
      const from = agent ?? get().live.find((l) => l.sessionId === sessionId)?.agent;
      setReplied(withReply(get().replied, { sessionId, ...(from ? { agent: from } : {}) }));
    } else if (tab.key !== get().activeTabKey || !onConversationPage())
      updateTab(tab.key, { unread: true });
  };

  /** A notification arrived live; every visible tab shows its toast, one shows the system one. */
  const receiveNotification = (n: KarmNotification) => {
    const node = savedHomeNode();
    if (!node) return;
    const unseen = !hasSeenNotification(node.npub, n.id);
    if (unseen) rememberNotification(node.npub, n.id);
    void deliverNotification(n, {
      viewing: viewingNotification(n),
      allowSystem: unseen,
    });
  };

  /** Collect notifications that arrived while this device was away. */
  const fetchMissedNotifications = async (c: AcpClient, nodeNpub: string) => {
    try {
      const notifications = await c.listNotifications();
      if (client !== c) return;
      if (!notificationsReady(nodeNpub)) {
        initializeNotificationSeen(
          nodeNpub,
          notifications.map((n) => n.id),
        );
        return;
      }
      const seen = seenNotificationIds(nodeNpub);
      const missed = notifications.filter((n) => !seen.has(n.id)).sort((a, b) => a.at - b.at);
      if (!missed.length || client !== c) return;
      for (const n of missed) {
        rememberNotification(nodeNpub, n.id);
        // An agent that told you something itself doesn't also say it finished.
        if (n.sessionId && (n.kind === "turn_done" || n.kind === "agent"))
          gotReply(n.sessionId, n.agent);
      }
      if (missed.length === 1) {
        void deliverNotification(missed[0], { viewing: false, hideSystemWhenVisible: true });
        return;
      }
      const approvals = missed.filter((n) => n.kind === "permission" || n.kind === "question");
      if (approvals.length) {
        // Each approval keeps its own id, so answering it elsewhere takes it down.
        const others = missed.length - approvals.length;
        const more = others
          ? `${others} more update${others === 1 ? "" : "s"} while you were away`
          : "";
        approvals.forEach((n, i) => {
          const last = i === approvals.length - 1;
          const body = [n.body, last ? more : ""].filter(Boolean).join(" · ");
          void deliverNotification(
            { ...n, ...(body ? { body } : {}) },
            { viewing: false, hideSystemWhenVisible: true },
          );
        });
        return;
      }
      const latest = missed[missed.length - 1];
      const summary: KarmNotification = {
        id: `catch-up:${latest.id}:${missed.length}`,
        title: `${missed.length} updates while you were away`,
        body:
          missed.length <= 3 ? missed.map((n) => n.title).join(" · ") : `Latest: ${latest.title}`,
        at: Date.now(),
        kind: "catch_up",
      };
      void deliverNotification(summary, { viewing: false, hideSystemWhenVisible: true });
    } catch {
      /* an older computer doesn't know notifications */
    }
  };

  /** Load a tab into the one viewed conversation on this device. */
  const openTab = async (c: AcpClient, tab: ConversationTab | null): Promise<boolean> => {
    try {
      const opened = await open(c, tab?.sessionId ?? null, tab?.cwd, tab?.agent);
      if (!opened) return false;
      set({ status: "ready" });
      flush();
      return true;
    } catch (e) {
      if (e instanceof ConnectionLost) throw e;
      set({ loading: false });
      push({ kind: "note", id: uuid(), text: "Couldn't open that conversation." });
      return false;
    }
  };

  return {
    status: savedHomeNode() ? "idle" : "unpaired",
    problem: null,
    trouble: null,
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
    scheduled: null,
    boardChanges: {},
    about: null,
    tabs: initialTabs?.tabs ?? [],
    activeTabKey: initialTabs?.activeKey ?? null,
    replied: loadReplied(initialNode),

    connect() {
      if (client) return Promise.resolve();
      if (connecting) return connecting;
      const node = savedHomeNode();
      if (!node) {
        set({ status: "unpaired" });
        return Promise.resolve();
      }
      syncBackgroundWatching();
      if (tabsNode !== node.npub) {
        const loaded = loadConversationTabs(node.npub);
        tabsNode = node.npub;
        set({
          tabs: loaded?.tabs ?? [],
          activeTabKey: loaded?.activeKey ?? null,
          replied: loadReplied(node.npub),
          items: [],
          usage: null,
          sessionId: null,
          cwd: null,
          agent: null,
          loading: false,
          options: [],
          commands: [],
          about: null,
        });
      }
      if (!get().tabs.length) {
        const tab = newConversationTab();
        applyTabs({ tabs: [tab], activeKey: tab.key }, node.npub);
      }
      // The last problem stays until this works, rather than blinking.
      set({ status: "connecting" });
      clearTimeout(retryTimer);
      if (!get().items.length) showUnsent(activeTabNow()?.sessionId ?? null);
      const mine = generation;
      const attempt = (async () => {
        let duplex: NostrDuplex | undefined;
        try {
          // A signed-in device asks a computer that trusts its account to let
          // it in, so connecting on another computer needs no QR code.
          await ensureNodeAccess(node);
          if (mine !== generation) return;
          duplex = await connectHomeNode({ npub: node.npub, relays: node.relays });
          if (mine !== generation) return void duplex.close();
          tunnel = duplex;
          onTheWay = new Set();
          set({ trouble: null });
          // A change on another device can land together with our first list,
          // which is then already out of date.
          let projectsTold = false;
          const c = new AcpClient(duplex, {
            onMessageChunk: (text) => stream("agent", text),
            onThoughtChunk: (text) => stream("thought", text),
            onAccepted: accepted,
            onNotification: receiveNotification,
            onNotificationCleared: dismissNotification,
            onUserChunk(sent, from, messageId) {
              const text = withoutIntro(sent);
              if (isBookkeeping(text)) return;
              // Ours, sent just before the connection dropped.
              if (isOwnMessage(messageId)) return accepted(messageId!);
              const parsed = splitFileLinks(text);
              if (parsed.text) stream("user", parsed.text, from, messageId);
              for (const link of parsed.links) addUserAttachment(link, from, messageId);
            },
            onUserAttachment(attachment, from, messageId) {
              // Ours, already on screen with its own preview.
              if (isOwnMessage(messageId)) return;
              addUserAttachment(attachment, from, messageId);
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
              // Sent on an earlier connection: this is how we learn its turn is over.
              for (const m of confirmed.values())
                if (!onTheWay.has(m.id) && !live.some((l) => l.sessionId === m.sessionId && l.busy))
                  turnOver(m.id);
            },
            onTurnDone({ sessionId, stopReason }) {
              // Someone stopped it: that's no reply.
              if (stopReason !== "cancelled") gotReply(sessionId);
              if (tabForSession(tabsNow(), sessionId)) playReplyPop();
            },
            onProjects(projects) {
              projectsTold = true;
              set({ projects: projects as Project[] });
            },
            onBotAsks: (asks) => useOrgAsks.setState({ botAsks: asks as BotAsk[] }),
            onScheduled(news) {
              // Before the list there's nothing to change; the list will have it.
              set((s) => (s.scheduled ? { scheduled: applyNews(s.scheduled, news) } : {}));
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
            onSessionEnded(sessionId, reason) {
              const state = get();
              const tab = tabForSession(tabsNow(state), sessionId);
              const active =
                state.sessionId === sessionId || (!!tab && tab.key === state.activeTabKey);
              // Deleted on another device: remove its tab, and only replace the
              // view if that was the conversation on screen.
              if (/deleted/i.test(reason)) {
                setReplied(state.replied.filter((r) => r.sessionId !== sessionId));
                if (tab) {
                  const wasActive = tab.key === state.activeTabKey;
                  const next = removeTabState(tabsNow(state), tab.key);
                  applyTabs(next);
                  if (!wasActive) return;
                  streaming = null;
                  set({ status: "ready" });
                  const target = activeConversationTab(next);
                  if (target) {
                    void openTab(c, target);
                  } else {
                    void get().newConversation(state.cwd ?? undefined, state.agent ?? undefined);
                  }
                  return;
                }
                if (!active) return;
                streaming = null;
                set({ status: "ready" });
                void get().newConversation(state.cwd ?? undefined, state.agent ?? undefined);
                return;
              }
              // Its agent stopped in a background tab: selecting the tab later
              // reopens it; the tab strip derives busy state from `live`.
              if (!active) return;
              streaming = null;
              set({ status: "ready" });
              if (!sessionId) return;
              // Its agent stopped (crashed, or was updated). Reopen once, which
              // restarts it; if that fails too, say so.
              if (!reopened) {
                reopened = true;
                push({ kind: "note", id: uuid(), text: `${reason}. Restarting it…` });
                void open(c, sessionId, state.cwd ?? tab?.cwd, state.agent ?? tab?.agent).then(
                  (id) => {
                    if (id) push({ kind: "note", id: uuid(), text: "Back. Carry on." });
                  },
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
              return new Promise((resolve) =>
                waiting.set(id, (optionId) => {
                  const kind = req.options.find((o) => o.optionId === optionId)?.kind;
                  if (req.drive && req.sessionId && kind?.startsWith("allow"))
                    allowDrive(req.sessionId, kind === "allow_always");
                  resolve(optionId);
                }),
              );
            },
            onFormRequest(req) {
              streaming = null;
              const id = req.id || uuid();
              push({
                kind: "question",
                id,
                ...(req.toolCallId ? { toolCallId: req.toolCallId } : {}),
                message: req.message,
                fields: req.fields,
              });
              return new Promise((resolve) => formWaiting.set(id, resolve));
            },
            onFormResolved({ formId, toolCallId, result, by }) {
              const item = get().items.find(
                (it) =>
                  it.kind === "question" &&
                  it.answer === undefined &&
                  ((!!formId && it.id === formId) ||
                    (!!toolCallId && it.toolCallId === toolCallId)),
              );
              if (!item) return;
              const resolve = formWaiting.get(item.id);
              formWaiting.delete(item.id);
              // Our copy of the request is stale: answer it with cancel so it doesn't hang.
              resolve?.(null);
              const r = result as { action?: unknown; content?: unknown } | null | undefined;
              const answer =
                r?.action === "accept" && r.content && typeof r.content === "object"
                  ? (r.content as FormAnswer)
                  : null;
              patch(item.id, { answer, by } as Partial<AgentItem>);
            },
            onDrive: driveLogin,
            // Loaded when needed: it uses this store.
            onOrgSync: async (projectId) => (await import("./orgSync")).syncOrgProject(projectId),
          });
          await c.initialize();
          set({ agents: c.agents });
          // An older Karm on the computer has no projects; everything else works.
          void c.karm<{ projects?: Project[] }>("projects/list").then(
            (res) => {
              if (!projectsTold) set({ projects: res?.projects ?? null });
            },
            // Not on a dropped connection: that would close what you're editing.
            (e) => e instanceof JsonRpcError && set({ projects: null }),
          );
          void c.karm<{ asks?: BotAsk[] }>("bot/list").then(
            (res) => useOrgAsks.setState({ botAsks: res?.asks ?? [] }),
            (e) => e instanceof JsonRpcError && useOrgAsks.setState({ botAsks: [] }),
          );
          void c.karm<{ tasks?: ScheduledTask[]; zone?: string }>("scheduled/list").then(
            (res) => set({ scheduled: res?.tasks ?? false, scheduledZone: res?.zone }),
            (e) => e instanceof JsonRpcError && set({ scheduled: false }),
          );
          const there = await findArrived(c);
          // Reopen the active tab's conversation; else start a new one.
          // "." = the work folder the computer is set to (it decides, not the phone).
          const activeTab = activeTabNow();
          const savedSessionId = c.capabilities.loadSession ? (activeTab?.sessionId ?? null) : null;
          try {
            await open(c, savedSessionId, activeTab?.cwd, activeTab?.agent);
          } catch (e) {
            if (!savedSessionId) throw e;
            if (e instanceof ConnectionLost) throw e;
            // It was deleted, or the agent changed. What was written for it
            // isn't sent to another conversation without asking.
            for (const m of unsentHere())
              if (m.sessionId === savedSessionId)
                changeUnsent(m.id, { sessionId: null, ask: true });
            if (activeTab) {
              updateTab(activeTab.key, { sessionId: null, title: "New conversation", draft: "" });
            }
            await open(c, null);
          }
          if (mine !== generation) return void c.close();
          // An agent that hasn't written a message down yet doesn't replay it.
          showConfirmed(there, get().sessionId);
          client = c;
          deliveryChain = Promise.resolve();
          readyAt = Date.now();
          // Pick up notifications sent while this device was closed or asleep.
          void fetchMissedNotifications(c, node.npub);
          rememberNodeAccess(node);
          useSettingsStore.getState().setHomeNodeAgents(
            node.npub,
            c.agents.map((a) => ({ id: a.id, name: a.name })),
          );
          set({ status: "ready", problem: null });
          flush();
          void get().refreshSessions();
          // When the tunnel drops, say so instead of hanging.
          void duplex.closed.then(() => client === c && lost());
        } catch (e) {
          if (mine !== generation) return;
          tunnel = null; // not `lost` twice
          void duplex?.close().catch(() => {});
          const msg = e instanceof JsonRpcError ? e.details?.trim() || e.message : "";
          // An answer from the computer: the connection itself is fine.
          if (!(e instanceof JsonRpcError)) lost();
          else
            lost(
              /auth|log ?in|sign ?in|credential|api key/i.test(msg)
                ? `Claude isn't signed in on ${node.name}. On that computer, open a terminal, run \`claude\`, and sign in. Then try again.`
                : `Connected to ${node.name}, but its agent couldn't start: ${msg}`,
            );
        } finally {
          if (mine === generation) connecting = null;
        }
      })();
      connecting = attempt;
      watchRelays();
      return attempt;
    },

    retryNow() {
      retries = 0;
      getTransportRuntime().wake();
      if (tunnel) tunnel.check();
      else void get().connect();
    },

    send(text, opts) {
      const t = text.trim();
      const files = (opts?.attachments ?? []).filter((a) => !!a.data);
      const node = savedHomeNode();
      if ((!t && !files.length) || !node) return;
      askForNotificationsOnGesture();
      const active = activeTabNow();
      const message: Unsent = {
        id: uuid(),
        node: node.npub,
        // The conversation being opened, if we're not connected or still opening it.
        sessionId: client ? client.currentSession : (get().sessionId ?? active?.sessionId ?? null),
        text: t,
        ...(files.length ? { attachments: files } : {}),
        about: get().about,
        ...(opts?.voice ? { voice: true } : {}),
        ...(opts?.steer ? { steer: true } : {}),
        at: Date.now(),
      };
      addUnsent(message);
      streaming = null;
      if (active) {
        const patch: Partial<ConversationTab> = { draft: "", unread: false };
        if (!active.title.trim() || active.title === "New conversation")
          patch.title = t ? t.slice(0, 80) : files[0].name.slice(0, 80);
        updateTab(active.key, patch);
      }
      push({
        kind: "user",
        id: message.id,
        text: t,
        ...(files.length ? { attachments: files } : {}),
        mine: true,
        unsent: client && !get().trouble ? "sending" : "waiting",
      });
      set({ about: null });
      if (client) flush();
      else if (!connecting) get().retryNow();
    },

    async sendNow(id) {
      const c = client;
      if (!c) return;
      try {
        await c.steer(id);
      } catch {
        /* the connection handles it; the message stays queued */
      }
    },

    sendWaiting(id, yes) {
      if (yes) {
        changeUnsent(id, { ask: false, at: Date.now() });
        patch(id, { unsent: "waiting" } as Partial<AgentItem>);
        flush();
      } else {
        removeUnsent(id);
        confirmed.delete(id);
        set((s) => ({ items: s.items.filter((it) => it.id !== id) }));
      }
    },

    answer(id, optionId) {
      const resolve = waiting.get(id);
      if (!resolve) return;
      waiting.delete(id);
      patch(id, { answer: optionId ?? "reject" } as Partial<AgentItem>);
      resolve(optionId);
    },

    answerQuestion(id, answer) {
      const resolve = formWaiting.get(id);
      if (!resolve) return;
      formWaiting.delete(id);
      patch(id, { answer } as Partial<AgentItem>);
      resolve(answer);
    },

    stop() {
      client?.cancel();
    },

    async newConversation(cwd, agent, about) {
      if (!client) return;
      const info = get().agents;
      const name =
        info.find((a) => a.id === agent)?.name ?? info.find((a) => a.default)?.name ?? "your agent";
      const state = get();
      const current = activeTabNow();
      const reuse = !!current && !current.sessionId && state.items.length === 0;
      let tab: ConversationTab;
      if (reuse && current) {
        tab = { ...current, cwd: cwd ?? current.cwd, agent: agent ?? current.agent };
        applyTabs({
          tabs: state.tabs.map((t) => (t.key === tab.key ? tab : t)),
          activeKey: tab.key,
        });
      } else {
        tab = newConversationTab({ title: "New conversation", cwd, agent });
        applyTabs({ tabs: [...state.tabs, tab], activeKey: tab.key });
      }
      set({ starting: { name, since: Date.now() } });
      try {
        const seq = openSeq + 1;
        const opened = await open(client, null, cwd ?? tab.cwd, agent ?? tab.agent, about?.id);
        if (!opened) return;
        if (about && seq === openSeq) set({ about });
      } catch (e) {
        if (get().activeTabKey !== tab.key) return;
        set((s) => ({
          loading: false,
          items: s.items.map((it) =>
            it.kind === "user" && it.unsent === "sending"
              ? { ...it, unsent: "waiting" as const }
              : it,
          ),
        }));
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
      flush();
      void get().refreshSessions();
    },

    startFresh() {
      return get().newConversation(get().cwd ?? undefined, get().agent ?? undefined);
    },

    async switchNode(npub) {
      const before = savedHomeNode()?.npub ?? null;
      if (before === npub) {
        if (!client) await get().connect();
        return;
      }
      get().disconnect({ keepSession: true });
      setActiveHomeNode(npub);
      await get().connect();
      // The picked computer didn't answer: don't leave the device stranded on
      // it if the one it came from is still known.
      const nodes = useSettingsStore.getState().homeNodes;
      if (!client && before && before !== npub && nodes.some((n) => n.npub === before)) {
        get().disconnect({ keepSession: true });
        setActiveHomeNode(before);
        await get().connect();
      }
    },

    async newConversationOn(nodeNpub, cwd, agent, about) {
      const before = savedHomeNode()?.npub ?? null;
      if (before !== nodeNpub) await get().switchNode(nodeNpub);
      else if (connecting) await connecting;
      else if (!client) await get().connect();
      if (client) {
        const onRequested = savedHomeNode()?.npub === nodeNpub;
        const fallback = onRequested ? null : savedHomeNode();
        const useAgent =
          onRequested ||
          !agent ||
          !fallback?.agents?.length ||
          fallback.agents.some((a) => a.id === agent)
            ? agent
            : undefined;
        await get().newConversation(onRequested ? cwd : undefined, useAgent, about);
        return;
      }
      // The picked computer is asleep or unreachable: fall back to another
      // known computer (the previous one first, then the freshest).
      const nodes = useSettingsStore
        .getState()
        .homeNodes.filter((n) => n.npub !== nodeNpub && n.npub !== savedHomeNode()?.npub)
        .sort(
          (a, b) =>
            Number(b.npub === before) - Number(a.npub === before) ||
            (b.updatedAt ?? 0) - (a.updatedAt ?? 0),
        );
      for (const node of nodes) {
        get().disconnect({ keepSession: true });
        setActiveHomeNode(node.npub);
        await get().connect();
        if (!client) continue;
        const useAgent =
          !agent || !node.agents?.length || node.agents.some((a) => a.id === agent)
            ? agent
            : undefined;
        await get().newConversation(undefined, useAgent, about);
        return;
      }
    },

    async openConversation(sessionId, cwd, agent) {
      if (!client) return;
      const state = get();
      const existing = tabForSession(tabsNow(state), sessionId);
      if (existing) {
        if (state.activeTabKey === existing.key && state.sessionId === sessionId) return;
        await get().selectTab(existing.key);
        return;
      }
      const summary = state.sessions?.find((s) => s.sessionId === sessionId);
      const next = openSessionTabState(tabsNow(state), {
        sessionId,
        title: summary?.title ?? "",
        cwd: cwd ?? summary?.cwd,
        agent: agent ?? summary?.agent,
      });
      applyTabs(next);
      const tab = activeConversationTab(next);
      if (!tab) return;
      const opened = await openTab(client, tab);
      if (opened) void get().refreshSessions();
    },

    async selectTab(key) {
      const state = get();
      const tab = state.tabs.find((t) => t.key === key);
      if (!tab) return;
      if (state.activeTabKey === key && (!client || client.currentSession === tab.sessionId)) {
        if (tab.unread) applyTabs(selectTabState(tabsNow(state), key));
        return;
      }
      applyTabs(selectTabState(tabsNow(state), key));
      const next = activeConversationTab(tabsNow());
      if (!next) return;
      if (!client) {
        set({
          sessionId: next.sessionId,
          cwd: next.cwd ?? null,
          agent: next.agent ?? null,
          items: [],
          usage: null,
          loading: false,
          options: [],
          commands: [],
          about: null,
        });
        return;
      }
      await openTab(client, next);
    },

    async closeTab(key) {
      const state = get();
      if (state.tabs.length <= 1) return;
      const tab = state.tabs.find((t) => t.key === key);
      if (!tab) return;
      const wasActive = state.activeTabKey === key;
      const next = removeTabState(tabsNow(state), key);
      applyTabs(next);
      if (!wasActive) return;
      const target = activeConversationTab(next);
      if (!target) return;
      if (!client) {
        set({
          sessionId: target.sessionId,
          cwd: target.cwd ?? null,
          agent: target.agent ?? null,
          items: [],
          usage: null,
          loading: false,
          options: [],
          commands: [],
          about: null,
        });
        return;
      }
      await openTab(client, target);
    },

    markRead(sessionIds) {
      const read = (id: string | null) => !sessionIds || (!!id && sessionIds.includes(id));
      const { tabs, activeKey } = tabsNow();
      if (tabs.some((t) => t.unread && read(t.sessionId)))
        applyTabs({
          tabs: tabs.map((t) => (t.unread && read(t.sessionId) ? { ...t, unread: false } : t)),
          activeKey,
        });
      setReplied(get().replied.filter((r) => !read(r.sessionId)));
    },

    setDraft(text) {
      const key = get().activeTabKey;
      if (!key) return;
      updateTab(key, { draft: text });
    },

    async deleteConversation(sessionId, agent) {
      if (!client) throw new Error("Not connected");
      await client.deleteSession(sessionId, agent);
      set((s) => ({ sessions: s.sessions?.filter((x) => x.sessionId !== sessionId) ?? null }));
      setReplied(get().replied.filter((r) => r.sessionId !== sessionId));
      const state = get();
      const tab = tabForSession(tabsNow(state), sessionId);
      if (!tab) {
        if (state.sessionId === sessionId)
          await get().newConversation(state.cwd ?? undefined, state.agent ?? undefined);
        return;
      }
      const wasActive = tab.key === state.activeTabKey || state.sessionId === sessionId;
      if (state.tabs.length <= 1) {
        const empty = removeTabState(tabsNow(state), tab.key);
        applyTabs(empty);
        if (wasActive)
          await get().newConversation(
            state.cwd ?? tab.cwd ?? undefined,
            agent ?? state.agent ?? tab.agent ?? undefined,
          );
        return;
      }
      const next = removeTabState(tabsNow(state), tab.key);
      applyTabs(next);
      if (wasActive) {
        const target = activeConversationTab(next);
        if (target) await openTab(client, target);
      }
    },

    async refreshSessions() {
      if (!client?.capabilities.list) return;
      try {
        const sessions = await client.listSessions();
        set({ sessions });
        const current = tabsNow();
        const next = syncTabsWithSessions(current, sessions);
        if (next !== current) applyTabs(next);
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

    disconnect(opts) {
      const c = client;
      const t = tunnel;
      generation++;
      client = null;
      tunnel = null;
      connecting = null;
      clearTimeout(retryTimer);
      clearTimeout(troubleTimer);
      stopWatchingRelays?.();
      void c?.close();
      void t?.close();
      tabsNode = null;
      if (!opts?.keepSession) {
        clearConversationTabs(savedHomeNode()?.npub ?? null);
        saveReplied(savedHomeNode()?.npub, []);
        set({ tabs: [], activeTabKey: null });
      }
      set({
        problem: null,
        trouble: null,
        status: savedHomeNode() ? "idle" : "unpaired",
        items: [],
        usage: null,
        sessionId: null,
        sessions: null,
        projects: null,
        scheduled: null,
        about: null,
        live: [],
        replied: [],
      });
      syncBackgroundWatching();
    },
  };
});

/**
 * Reconnect the moment it makes sense: Karm is on screen again, or the network
 * changed. Call once when the app starts. Returns a function that stops it.
 */
export function watchConnection(): () => void {
  const inUse = () => {
    const { status, trouble } = useAgentStore.getState();
    return status === "offline" ? !!trouble : status !== "unpaired" && status !== "idle";
  };
  return watchComebacks({
    opened: () => {
      if (!inUse()) return;
      syncBackgroundWatching();
      useAgentStore.getState().retryNow();
    },
    networkChanged() {
      if (!inUse()) return;
      if (!tunnel) {
        if (onScreen() || backgroundWatchingActive()) useAgentStore.getState().retryNow();
        return;
      }
      getTransportRuntime().wake();
      tunnel.check(CHECK_NETWORK_MS);
    },
  });
}
