/**
 * The chats of your shared projects, as Karm shows them. Which there are is in
 * rooms.ts; how they travel, in concord.ts; what stays on this device, in vault.ts.
 */
import { signerManager } from "@formstr/core";
import type { KanbanBoard } from "@formstr/kanban-team";
import { create } from "zustand";

import { useAuthStore } from "../../stores/authStore";
import { chatsLocked, watchChatsWhileClosed } from "../notifications";
import { coordinateOf, mySharedProjects } from "../sharing";
import { onTeamChange } from "../teamChange";

import type { ConcordSession } from "./concord";
import { roomsFor, type Room } from "./rooms";
import { emptyVault, openVault } from "./vault";

const MAX_TEXT = 10_000;
/** Others may have changed who's on a project. */
const LOOK_EVERY_MS = 5 * 60_000;

export interface ChatMessage {
  id: string;
  from: string;
  /** Seconds. */
  at: number;
  text: string;
}
/** Written here, and not on the relays yet. */
export interface Outgoing extends ChatMessage {
  chat: string;
  channel: string;
  state: "sending" | "failed";
}
export interface Chat {
  /** Which project it's for: see rooms.ts. */
  key: string;
  /** In Concord. */
  id: string;
  name: string;
  /** Everyone in it but you. */
  people: string[];
  /** Taken off the project. Its people, as known here, can be minutes behind. */
  out: string[];
  /** One, unless more were made in another app. */
  channels: { id: string; name: string; unread: number }[];
  unread: number;
  last?: ChatMessage;
}

interface ChatStore {
  me: string | null;
  status: "off" | "starting" | "on";
  problem: string | null;
  /** What there should be. A chat may still be missing: whoever owns the project makes it. */
  rooms: Room[];
  chats: Chat[];
  /** Of the chat on the screen. */
  messages: ChatMessage[];
  outgoing: Outgoing[];

  /** Look which projects are shared with whom, and start chat if any are. */
  look(): Promise<void>;
  stop(): void;
  startEveryone(key: string): Promise<void>;
  end(key: string): Promise<void>;
  show(chat: string, channel: string): () => void;
  send(chat: string, channel: string, text: string): Promise<void>;
  again(id: string): Promise<void>;
  markRead(chat: string, channel: string): void;
  addresses(): ReturnType<ConcordSession["addresses"]>;
}

let session: ConcordSession | null = null;
/** Changes when the account does: whatever is still under way for the last one is dropped. */
let turn = 0;
/** The shared projects, as last seen. */
const boards = new Map<string, KanbanBoard>();
/** Those are all of them. */
let complete = false;

export interface News {
  chat: Chat;
  message: ChatMessage;
}
const listeners = new Set<(news: News) => void>();
export function onNews(listener: (news: News) => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

const nothing = {
  ...{ me: null, status: "off" as const, problem: null, rooms: [], chats: [] },
  ...{ messages: [], outgoing: [] },
};
const need = (): ConcordSession => {
  if (!session) throw new Error("Chat isn’t ready yet. Try again in a moment.");
  return session;
};
const keepBoard = (board: KanbanBoard) => {
  const known = boards.get(coordinateOf(board));
  // A relay that's behind mustn't bring back or put out anyone.
  if (!known || (board.team?.lastChange ?? 0) >= (known.team?.lastChange ?? 0))
    boards.set(coordinateOf(board), board);
};

export const useChatStore = create<ChatStore>((set, get) => {
  /** The rooms from the projects known now, and the chats after them. */
  const keep = async (here = false) => {
    const mine = turn;
    const { pubkey, locked } = useAuthStore.getState();
    if (!pubkey || locked) return;
    const rooms = roomsFor([...boards.values()], pubkey).map((r) =>
      // Whoever is on a project that couldn't be read would be put out of it.
      !complete && r.key.startsWith("everyone:") ? { ...r, people: [] } : r,
    );
    set({ rooms });
    if (!rooms.some((r) => r.people.length > 1)) return;
    if (get().status === "off") await start();
    if (mine === turn) void session?.keep(get().rooms, here);
  };

  const start = async () => {
    const mine = turn;
    const live = () => mine === turn;
    set({ status: "starting", problem: null });
    try {
      const [{ openConcord }, signer] = await Promise.all([
        import("./concord"),
        signerManager.getSigner(),
      ]);
      const me = await signer.getPublicKey();
      const vault = await openVault(me, signer);
      if (!live()) return;
      const s = await openConcord(me, signer, vault, {
        onChats: (chats) => live() && set({ chats }),
        onMessages: (messages) => live() && set({ messages }),
        onNew: (chat, message) => live() && listeners.forEach((l) => l({ chat, message })),
      });
      if (!live()) return s.close();
      session = s;
      set({ me, status: "on" });
    } catch (e) {
      if (live()) set({ status: "off", problem: (e as Error).message });
    }
  };

  const deliver = async (message: Outgoing) => {
    const mine = turn;
    const { chat, channel, text, id } = message;
    const others = () => get().outgoing.filter((m) => m.id !== id);
    set({ outgoing: [...others(), { ...message, state: "sending" }] });
    try {
      await need().send(chat, channel, text, id.split(":")[1]);
      if (mine === turn) set({ outgoing: others() });
    } catch {
      if (mine === turn) set({ outgoing: [...others(), { ...message, state: "failed" }] });
    }
  };

  onTeamChange((board, left) => {
    if (left) {
      boards.delete(coordinateOf(board));
      void session?.leave(coordinateOf(board)).catch(() => {});
    } else keepBoard(board);
    void keep(true);
  });

  return {
    ...nothing,

    async look() {
      const mine = turn;
      const { pubkey } = useAuthStore.getState();
      try {
        const { boards: found, missed } = await mySharedProjects();
        if (mine !== turn) return;
        const keys = new Set(found.map(coordinateOf));
        // Your own can't go away: then the list is only behind.
        for (const [key, board] of boards)
          if (!missed && !keys.has(key) && board.pubkey !== pubkey) boards.delete(key);
        found.forEach(keepBoard);
        complete ||= !missed;
        await keep();
      } catch (e) {
        if (mine === turn && !session) set({ problem: (e as Error).message });
      }
    },

    stop() {
      turn++;
      session?.close();
      session = null;
      boards.clear();
      complete = false;
      set(nothing);
    },

    startEveryone: (key) => need().startEveryone(key),
    end: (key) => need().end(key),

    show(chat, channel) {
      set({ messages: [] });
      const s = session;
      s?.show(chat, channel);
      return () => {
        if (session !== s) return;
        s?.hide();
        set({ messages: [] });
      };
    },

    async send(chat, channel, text) {
      const { me } = get();
      if (!me || !text.trim()) return;
      await deliver({
        ...{ id: `${me}:${crypto.randomUUID()}`, from: me, at: Math.floor(Date.now() / 1000) },
        ...{ chat, channel, state: "sending", text: text.trim().slice(0, MAX_TEXT) },
      });
    },
    async again(id) {
      const failed = get().outgoing.find((m) => m.id === id && m.state === "failed");
      if (failed) await deliver(failed);
    },
    addresses: () => session?.addresses() ?? [],
    markRead: (chat, channel) => void session?.markRead(chat, channel).catch(() => {}),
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
  document.addEventListener("visibilitychange", look);
  window.addEventListener("online", look);
  const unfollow = useAuthStore.subscribe((now, before) => {
    if (now.pubkey !== before.pubkey || now.locked !== before.locked) {
      useChatStore.getState().stop();
      // At the start there's no account yet, and what the phone looks for stays.
      if (before.pubkey && now.pubkey !== before.pubkey) void watchChatsWhileClosed([], false);
      else if (now.locked) chatsLocked();
      look();
    }
    // Signed out here: its chats leave this device.
    for (const { pubkey } of before.accounts)
      if (!now.accounts.some((a) => a.pubkey === pubkey)) void emptyVault(pubkey).catch(() => {});
  });
  return () => {
    unfollow();
    clearInterval(timer);
    document.removeEventListener("visibilitychange", look);
    window.removeEventListener("online", look);
  };
}
