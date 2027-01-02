/**
 * The chats of your shared projects and organizations, as Karm shows them. Which
 * there are is in rooms.ts; their messages are in messages.ts.
 */
import { SHARED_BOARD_RELAYS, signerManager } from "@formstr/core";
import type { KanbanBoard } from "@formstr/kanban-team";
import { create } from "zustand";

import { useAuthStore } from "../../stores/authStore";
import { chatsLocked, watchChatsWhileClosed, type WatchedChat } from "../notifications";
import { loadOrgs, useOrgsStore } from "../orgs";
import { coordinateOf, mySharedProjects } from "../sharing";
import { onTeamChange } from "../teamChange";

import { openMessages, sayRenewed, type ChatMessage, type Messages } from "./messages";
import { roomsFor, type Room } from "./rooms";

export type { ChatMessage } from "./messages";

const MAX_TEXT = 10_000;
/** Others may have changed who's on a project. */
const LOOK_EVERY_MS = 5 * 60_000;
/** For messages only, which is one small question. */
const CATCH_UP_EVERY_MS = 60_000;
/** On a device that hasn't shown a chat before, what's older isn't new. */
const NEW_FOR_MS = 7 * 24 * 60 * 60_000;

/** Written here, and not on the relays yet. */
export interface Outgoing extends ChatMessage {
  chat: string;
  state: "sending" | "failed";
}
export interface Chat {
  /** Which project or organization it's for: see rooms.ts. */
  key: string;
  name: string;
  path: string;
  /** Everyone in it but you. */
  people: string[];
  unread: number;
  last?: ChatMessage;
  /** Its messages have been read from the relays. */
  ready: boolean;
}

interface ChatStore {
  me: string | null;
  /** The projects and organizations have been looked through. */
  looked: boolean;
  problem: string | null;
  chats: Chat[];
  /** Of the chat on the screen, oldest first. */
  messages: ChatMessage[];
  hasEarlier: boolean;
  outgoing: Outgoing[];

  /** Look which projects are shared with you, and what's new in their chats. */
  look(): Promise<void>;
  /** Something in an organization changed. */
  orgsChanged(): void;
  stop(): void;
  show(chat: string): () => void;
  earlier(chat: string): Promise<void>;
  send(chat: string, text: string): Promise<void>;
  again(id: string): Promise<void>;
  markRead(chat: string): void;
  /**
   * Where each chat's messages are on the relays, for a phone that looks while
   * Karm is closed. That shows when something was written, not what: reading
   * takes the keys, which stay here.
   */
  addresses(): WatchedChat[];
}

/** Changes when the account does: whatever is still under way for the last one is dropped. */
let turn = 0;
let session: Messages | null = null;
/** The shared projects, as last seen. */
const boards = new Map<string, KanbanBoard>();
let rooms: Room[] = [];
let showing: string | null = null;

export interface News {
  chat: Chat;
  message: ChatMessage;
}
const listeners = new Set<(news: News) => void>();
export function onNews(listener: (news: News) => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

// ── What you've read, on this device ──

interface ReadMark {
  at: number;
  /** Read too, though by their sender's clock they're from later than that. */
  ahead: string[];
}
const readKey = (account: string) => `karm:chat-read:${account}`;
function readMarks(account: string): Record<string, ReadMark | undefined> {
  try {
    return JSON.parse(localStorage.getItem(readKey(account)) ?? "{}") as Record<
      string,
      ReadMark | undefined
    >;
  } catch {
    return {};
  }
}

const nothing = {
  ...{ me: null, looked: false, problem: null, chats: [] },
  ...{ messages: [], hasEarlier: false, outgoing: [] },
};
const keepBoard = (board: KanbanBoard) => {
  const known = boards.get(coordinateOf(board));
  // A relay that's behind mustn't bring back or put out anyone.
  if (!known || (board.team?.lastChange ?? 0) >= (known.team?.lastChange ?? 0))
    boards.set(coordinateOf(board), board);
};

export const useChatStore = create<ChatStore>((set, get) => {
  const chatOf = (me: string, { key, name, path, people }: Room): Chat => {
    const { at: since = Date.now() - NEW_FOR_MS, ahead = [] } = readMarks(me)[key] ?? {};
    const messages = session?.messages(key) ?? [];
    return {
      ...{ key, name, path, people: people.filter((p) => p !== me) },
      unread: messages.filter((m) => m.from !== me && m.at > since && !ahead.includes(m.id)).length,
      last: messages.at(-1),
      ready: !!session?.isRead(key),
    };
  };
  let telling = false;
  /** Once for everything that changed together. */
  const tell = () => {
    if (telling) return;
    telling = true;
    queueMicrotask(() => {
      telling = false;
      const { me } = get();
      if (!me || !session) return;
      set({
        chats: rooms.map((r) => chatOf(me, r)),
        messages: showing ? session.messages(showing) : [],
        hasEarlier: !!showing && session.hasEarlier(showing),
      });
    });
  };

  /** The chats, from the projects and organizations known now. */
  const keep = async () => {
    const { pubkey, locked } = useAuthStore.getState();
    if (!pubkey || locked) return;
    const { account, orgs } = useOrgsStore.getState();
    rooms = roomsFor([...boards.values()], account === pubkey ? orgs : []);
    if (!session) {
      const mine = turn;
      session = openMessages(pubkey, {
        onChange: tell,
        onNew: (key, message) => {
          const room = rooms.find((r) => r.key === key);
          if (mine !== turn || !room) return;
          const news = { chat: chatOf(pubkey, room), message };
          listeners.forEach((l) => l(news));
        },
        onRenewed: () => mine === turn && void get().look(),
      });
      set({ me: pubkey });
    }
    await session.keep(rooms);
  };

  const deliver = async (message: Outgoing) => {
    const mine = turn;
    const { chat, text, id } = message;
    const others = () => get().outgoing.filter((m) => m.id !== id);
    set({ outgoing: [...others(), { ...message, state: "sending" }] });
    try {
      if (!session) throw new Error("Chat isn’t ready yet.");
      await session.send(chat, text, id.split(":")[1]);
      if (mine === turn) set({ outgoing: others() });
    } catch {
      if (mine === turn) set({ outgoing: [...others(), { ...message, state: "failed" }] });
    }
  };

  onTeamChange((board, left) => {
    const key = coordinateOf(board);
    const before = rooms.find((r) => r.key === key);
    const other = boards.has(key) && boards.get(key)!.viewKey !== board.viewKey;
    if (left) boards.delete(key);
    else keepBoard(board);
    void keep();
    if (!left && other && before) void sayRenewed(before).catch(() => {});
  });

  return {
    ...nothing,

    async look() {
      const mine = turn;
      const { pubkey } = useAuthStore.getState();
      if (!pubkey) return;
      const { account, loaded } = useOrgsStore.getState();
      const organizations =
        // Once read, they're kept up to date by themselves.
        account === pubkey && loaded && session ? undefined : loadOrgs(pubkey);
      try {
        const { boards: found, missed } = await mySharedProjects();
        if (mine !== turn) return;
        const keys = new Set(found.map(coordinateOf));
        for (const key of boards.keys()) if (!missed && !keys.has(key)) boards.delete(key);
        found.forEach(keepBoard);
        set({ problem: null });
      } catch (e) {
        if (mine === turn) set({ problem: (e as Error).message });
      }
      await organizations;
      if (mine !== turn) return;
      const done = keep();
      set({ looked: true });
      await done;
    },

    orgsChanged() {
      // Not before the first look, which starts all of it.
      if (session) void keep();
    },

    stop() {
      turn++;
      session?.close();
      session = null;
      showing = null;
      rooms = [];
      boards.clear();
      set(nothing);
    },

    show(chat) {
      showing = chat;
      set({ messages: [], hasEarlier: false });
      tell();
      // At the start only the last few are read, to know what's new.
      if (session?.hasEarlier(chat) && session.messages(chat).length <= 30)
        void session.earlier(chat).catch(() => {});
      return () => {
        if (showing !== chat) return;
        showing = null;
        set({ messages: [], hasEarlier: false });
      };
    },
    async earlier(chat) {
      await session?.earlier(chat);
    },

    async send(chat, text) {
      const { me } = get();
      if (!me || !text.trim()) return;
      await deliver({
        ...{ id: `${me}:${crypto.randomUUID()}`, from: me, at: Date.now() },
        ...{ chat, state: "sending", text: text.trim().slice(0, MAX_TEXT) },
      });
    },
    async again(id) {
      const failed = get().outgoing.find((m) => m.id === id && m.state === "failed");
      if (failed) await deliver(failed);
    },
    markRead(chat) {
      const { me } = get();
      const messages = session?.messages(chat) ?? [];
      const at = messages.at(-1)?.at;
      if (!me || !at) return;
      // After a reload those have another time.
      const ahead = messages.filter((m) => m.ahead && m.ahead > at).map((m) => m.id);
      const marks = { ...readMarks(me), [chat]: { at, ahead } };
      localStorage.setItem(readKey(me), JSON.stringify(marks));
      tell();
    },
    addresses: () =>
      rooms.map(({ key, name, path, streams, renewed }) => {
        const org = useOrgsStore
          .getState()
          .orgs.find((o) => path.startsWith(`/projects/org/${o.id}/`));
        return {
          ...{ key, name, path, relays: SHARED_BOARD_RELAYS },
          // Somebody may not have the newest key yet.
          authors: streams.slice(0, 2).map((s) => s.key.pk),
          // Of an organization, where its next keys will be.
          renewed: renewed?.pk ?? org?.addresses().at(-1) ?? "",
        };
      }),
  };
});

/** Follow the account: another one, a locked one or none has other chats. */
export function followAccount(): () => void {
  const ready = () => {
    const { pubkey, locked } = useAuthStore.getState();
    // The unlock dialog mustn't open by itself.
    return !!pubkey && !locked && !!signerManager.getSignerIfAvailable();
  };
  const look = () => {
    if (ready() && document.visibilityState === "visible") void useChatStore.getState().look();
  };
  look();
  const timer = setInterval(look, LOOK_EVERY_MS);
  // Also out of sight: that's when a notification matters.
  const catchUp = setInterval(() => {
    // Relays out of reach are asked again the next time.
    if (ready()) void session?.catchUp().catch(() => {});
  }, CATCH_UP_EVERY_MS);
  document.addEventListener("visibilitychange", look);
  window.addEventListener("online", look);
  const unfollowOrgs = useOrgsStore.subscribe((now, before) => {
    if (now.version !== before.version || now.orgs !== before.orgs)
      useChatStore.getState().orgsChanged();
  });
  const unfollow = useAuthStore.subscribe((now, before) => {
    if (now.pubkey !== before.pubkey || now.locked !== before.locked) {
      useChatStore.getState().stop();
      // At the start there's no account yet, and what the phone looks for stays.
      if (before.pubkey && now.pubkey !== before.pubkey) void watchChatsWhileClosed([], false);
      else if (now.locked) chatsLocked();
      look();
    }
    // Signed out here: nothing about its chats stays on this device.
    for (const { pubkey } of before.accounts)
      if (!now.accounts.some((a) => a.pubkey === pubkey)) localStorage.removeItem(readKey(pubkey));
  });
  return () => {
    unfollow();
    unfollowOrgs();
    clearInterval(timer);
    clearInterval(catchUp);
    document.removeEventListener("visibilitychange", look);
    window.removeEventListener("online", look);
  };
}
