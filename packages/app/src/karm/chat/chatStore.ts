/**
 * Private messages with people, one to one or in small groups.
 *
 * They're ordinary Nostr private messages (NIP-17), so they wait on relays
 * while someone is offline and work with other Nostr apps. What was read is
 * kept on this device, encrypted with a key only the account can open.
 */
import {
  aesGcmDecrypt,
  aesGcmEncrypt,
  relayManager,
  signerManager,
  type NostrSigner,
} from "@formstr/core";
import type { Event } from "nostr-tools";
import { SimplePool } from "nostr-tools/pool";
import { bytesToHex, hexToBytes } from "nostr-tools/utils";
import { create } from "zustand";

import { useAuthStore } from "../../stores/authStore";
import { keepListening } from "../keepListening";

import {
  BACKDATED_SECONDS,
  newMessage,
  unwrap,
  WRAP_KIND,
  wrapFor,
  type PlainMessage,
} from "./giftWrap";

/** Not relay.formstr.app: it refuses the moved-back times private messages have. */
const CHAT_RELAYS = ["wss://relay.primal.net", "wss://nos.lol", "wss://relay.damus.io"];
const LOOKUP_RELAYS = [...CHAT_RELAYS, "wss://purplepag.es", "wss://relay.formstr.app"];
/** Where someone wants their private messages (NIP-17). */
const INBOX_KIND = 10050;
const KEEP_MESSAGES = 2_000;
const KEEP_SEEN = 4_000;
const MAX_TEXT = 10_000;
export const MAX_PEOPLE = 9;
const fileOf = (account: string) => `karm:chat:${account}`;

export interface ChatMessage extends PlainMessage {
  /** Not given: sent, or received. */
  state?: "sending" | "failed";
}

/** What is kept on this device. */
interface Kept {
  messages: ChatMessage[];
  /** Wraps opened before, so the signer isn't asked again. */
  seen: string[];
  /** Conversations from strangers that you accepted. */
  accepted: string[];
  blocked: string[];
  /** Messages you haven’t looked at. By id: the times on them are from others’ clocks. */
  unread: string[];
  /** When each relay had given everything it had. */
  synced: Record<string, number>;
}
const nothing = (): Kept => ({
  messages: [],
  seen: [],
  accepted: [],
  blocked: [],
  unread: [],
  synced: {},
});

export interface Conversation {
  /** The others' keys, sorted, with commas. */
  id: string;
  people: string[];
  /** A group's, if it has one. */
  name?: string;
  messages: ChatMessage[];
  unread: number;
  /** From someone you never wrote to. */
  request: boolean;
}

/** Everyone in it except you; only yourself if there's nobody else. */
export function conversationOf({ from, to }: Pick<PlainMessage, "from" | "to">, me: string) {
  const others = [...new Set([from, ...to])].filter((p) => p !== me).sort();
  return (others.length ? others : [me]).join(",");
}

export function conversationsIn(kept: Kept, me: string): Conversation[] {
  const all = new Map<string, ChatMessage[]>();
  const unread = new Set(kept.unread);
  for (const m of kept.messages) {
    if (kept.blocked.includes(m.from)) continue;
    const id = conversationOf(m, me);
    all.set(id, [...(all.get(id) ?? []), m]);
  }
  return [...all]
    .map(([id, messages]) => ({
      ...{ id, people: id.split(","), messages },
      name: messages.filter((m) => m.subject).at(-1)?.subject,
      unread: messages.filter((m) => unread.has(m.id)).length,
      request: !kept.accepted.includes(id) && !messages.some((m) => m.from === me),
    }))
    .sort((a, b) => b.messages.at(-1)!.at - a.messages.at(-1)!.at);
}

interface ChatStore extends Kept {
  me: string | null;
  status: "off" | "starting" | "on";
  problem: string | null;
  /** Turn chat on for the account. Asks to unlock it if needed. */
  start(): Promise<void>;
  stop(): void;
  send(people: string[], text: string, groupName?: string): Promise<void>;
  again(id: string): Promise<void>;
  markRead(conversation: string): void;
  accept(conversation: string): void;
  block(person: string): void;
}

/** One account's chat while it's on. */
interface Session {
  me: string;
  signer: NostrSigner;
  pool: SimplePool;
  key: Uint8Array;
  inboxes: Map<string, string[]>;
  /** Stop listening. */
  hush?: () => void;
}
let session: Session | null = null;
let turn = 0;
let saving: ReturnType<typeof setTimeout> | undefined;

type Listener = (message: ChatMessage, conversation: string) => void;
const listeners = new Set<Listener>();
/** Messages arriving now, in conversations you're part of. */
export function onNewMessage(listener: Listener): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** Chat was turned on for this account on this device. */
export const chatIsOn = (account: string) => localStorage.getItem(fileOf(account)) !== null;

async function readKept(me: string, signer: NostrSigner): Promise<{ key: Uint8Array; kept: Kept }> {
  if (!signer.nip44Encrypt || !signer.nip44Decrypt)
    throw new Error("This way of signing in can’t open private messages.");
  const raw = localStorage.getItem(fileOf(me));
  if (raw) {
    const { key: locked, data } = JSON.parse(raw) as { key: string; data: string };
    const key = hexToBytes(await signer.nip44Decrypt(me, locked));
    return { key, kept: { ...nothing(), ...(JSON.parse(await aesGcmDecrypt(data, key)) as Kept) } };
  }
  const key = crypto.getRandomValues(new Uint8Array(32));
  const locked = await signer.nip44Encrypt(me, bytesToHex(key));
  const data = await aesGcmEncrypt(JSON.stringify(nothing()), key);
  localStorage.setItem(fileOf(me), JSON.stringify({ key: locked, data }));
  return { key, kept: nothing() };
}

async function writeKept(s: Session, kept: Kept): Promise<void> {
  const data = await aesGcmEncrypt(JSON.stringify(kept), s.key);
  const raw = localStorage.getItem(fileOf(s.me));
  if (!raw) return; // signed out meanwhile
  try {
    const { key } = JSON.parse(raw) as { key: string };
    localStorage.setItem(fileOf(s.me), JSON.stringify({ key, data }));
  } catch {
    /* full: the relays still have them */
  }
}

const cleanRelays = (event: Event | undefined) =>
  [
    ...new Set(
      (event?.tags ?? [])
        .filter((t) => t[0] === "relay" && /^wss:\/\/[^\s]+$/.test(t[1] ?? ""))
        .map((t) => t[1].replace(/\/+$/, "")),
    ),
  ].slice(0, 5);

/** Someone's own choice of relays, or none if they haven't made one. */
async function inboxOf(s: Session, person: string): Promise<string[]> {
  const known = s.inboxes.get(person);
  if (known) return known;
  const relays = [...new Set([...LOOKUP_RELAYS, ...relayManager.getAllRelays()])];
  const found = await s.pool.querySync(
    relays,
    { kinds: [INBOX_KIND], authors: [person] },
    { maxWait: 5_000 },
  );
  const inbox = cleanRelays(found.sort((a, b) => b.created_at - a.created_at)[0]);
  if (inbox.length) s.inboxes.set(person, inbox);
  return inbox;
}

export const useChatStore = create<ChatStore>((set, get) => {
  const save = () => {
    clearTimeout(saving);
    saving = setTimeout(() => {
      if (!session) return;
      const { messages, seen, accepted, blocked, unread, synced } = get();
      void writeKept(session, { messages, seen, accepted, blocked, unread, synced });
    }, 50);
  };
  const keep = (change: Partial<Kept>) => {
    set(change);
    save();
  };
  const put = (message: ChatMessage) => {
    const others = get().messages.filter((m) => m.id !== message.id);
    keep({
      messages: [...others, message]
        .sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1))
        .slice(-KEEP_MESSAGES),
    });
  };

  const receive = async (s: Session, wrap: Event) => {
    if (session !== s || get().seen.includes(wrap.id)) return;
    let opened: PlainMessage | null;
    try {
      opened = await unwrap(wrap, s.me, s.signer);
    } catch {
      return; // the signer may have said no; it's asked about again next time
    }
    if (session !== s) return;
    keep({ seen: [...get().seen, wrap.id].slice(-KEEP_SEEN) });
    if (!opened || get().messages.some((m) => m.id === opened.id)) return;
    const { text } = opened;
    const message = {
      ...opened,
      text: text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text,
    };
    put(message);
    if (message.from !== s.me) keep({ unread: [...get().unread, message.id] });
    const id = conversationOf(message, s.me);
    const shown = conversationsIn(get(), s.me).find((c) => c.id === id);
    const fresh = Date.now() / 1000 - message.at < 120;
    if (fresh && message.from !== s.me && shown && !shown.request)
      for (const listener of listeners) listener(message, id);
  };

  const deliver = async (message: PlainMessage) => {
    const s = session;
    if (!s) return;
    put({ ...message, state: "sending" });
    const sendTo = async (person: string) => {
      const wrap = await wrapFor(message, person, s.signer);
      const inbox = await inboxOf(s, person);
      const relays = inbox.length ? inbox : CHAT_RELAYS;
      await Promise.any(s.pool.publish(relays, wrap));
    };
    try {
      for (const person of message.to) await sendTo(person);
      if (session === s) put(message);
    } catch {
      if (session === s) put({ ...message, state: "failed" });
      return;
    }
    // For your other devices.
    if (!message.to.includes(s.me)) await sendTo(s.me).catch(() => {});
  };

  return {
    ...nothing(),
    ...{ me: null, status: "off", problem: null },

    async start() {
      if (get().status !== "off") return;
      const mine = ++turn;
      set({ status: "starting", problem: null });
      const pool = new SimplePool({ enablePing: true });
      try {
        const signer = await signerManager.getSigner();
        const me = await signer.getPublicKey();
        const { key, kept } = await readKept(me, signer);
        if (mine !== turn) return pool.destroy();
        const s: Session = { me, signer, pool, key, inboxes: new Map() };
        // Only sent, being sent when the app closed: whether it arrived isn't known.
        kept.messages = kept.messages.map((m) =>
          m.state === "sending" ? { ...m, state: "failed" } : m,
        );
        session = s;
        set({ ...kept, me, status: "on" });

        const mineNow = await inboxOf(s, me);
        if (session !== s) return;
        const relays = [...new Set([...mineNow, ...CHAT_RELAYS])];
        // Some relays give private messages only to whom they're for.
        pool.automaticallyAuth = (url) =>
          relays.includes(url.replace(/\/+$/, "")) ? (event) => signer.signEvent(event) : null;
        // One at a time: some signers ask the person.
        let queue = Promise.resolve();
        s.hush = keepListening(pool, relays, {
          filter: (relay) => {
            const synced = get().synced[relay];
            return {
              ...{ kinds: [WRAP_KIND], "#p": [me], limit: 1_000 },
              // Wraps carry times up to two days before they were sent.
              ...(synced && { since: synced - BACKDATED_SECONDS - 60 * 60 }),
            };
          },
          onauth: (event) => signer.signEvent(event),
          onEvent: (wrap) => void (queue = queue.then(() => receive(s, wrap))),
          onCaughtUp: (relay) => {
            const at = Math.floor(Date.now() / 1000);
            void (queue = queue.then(() => {
              if (session === s) keep({ synced: { ...get().synced, [relay]: at } });
            }));
          },
        });
        // Tell others where to write, unless a relay that couldn't be asked may know better.
        const asked = [...pool.listConnectionStatus()].filter(([, up]) => up).length;
        if (!mineNow.length && asked >= 3) {
          const event = await signer.signEvent({
            ...{ kind: INBOX_KIND, created_at: Math.floor(Date.now() / 1000), content: "" },
            tags: CHAT_RELAYS.map((url) => ["relay", url]),
          });
          if (session === s)
            pool.publish(LOOKUP_RELAYS, event).forEach((p) => void p.catch(() => {}));
        }
      } catch (e) {
        if (mine !== turn) return pool.destroy();
        if (session) return; // on already; only telling others didn't work
        pool.destroy();
        set({ status: "off", problem: (e as Error).message });
      }
    },

    stop() {
      turn++;
      clearTimeout(saving);
      if (session) {
        const { messages, seen, accepted, blocked, unread, synced } = get();
        void writeKept(session, { messages, seen, accepted, blocked, unread, synced });
        session.hush?.();
        session.pool.destroy();
      }
      session = null;
      set({ ...nothing(), me: null, status: "off", problem: null });
    },

    async send(people, text, groupName) {
      if (!session || !text.trim()) return;
      await deliver(
        newMessage(session.me, people, text.trim().slice(0, MAX_TEXT), groupName?.trim()),
      );
    },

    async again(id) {
      const failed = get().messages.find((m) => m.id === id && m.state === "failed");
      if (!failed) return;
      const { state: _, ...message } = failed;
      await deliver(message);
    },

    markRead(conversation) {
      const { messages, me, unread } = get();
      if (!me || !unread.length) return;
      const waiting = new Set(unread);
      for (const m of messages) if (conversationOf(m, me) === conversation) waiting.delete(m.id);
      if (waiting.size < unread.length) keep({ unread: [...waiting] });
    },

    accept: (conversation) => keep({ accepted: [...get().accepted, conversation] }),
    block: (person) => keep({ blocked: [...get().blocked, person] }),
  };
});

/** Follow the account: another one, a locked one or none has other messages. */
export function followAccount(): () => void {
  const check = () => {
    const { pubkey, locked } = useAuthStore.getState();
    const chat = useChatStore.getState();
    const me = pubkey && !locked ? pubkey : null;
    if (chat.me && chat.me !== me) chat.stop();
    if (me && chatIsOn(me) && useChatStore.getState().status === "off") void chat.start();
  };
  check();
  return useAuthStore.subscribe((now, before) => {
    if (now.pubkey !== before.pubkey || now.locked !== before.locked) check();
    // Signed out here: its messages leave this device.
    for (const { pubkey } of before.accounts)
      if (!now.accounts.some((a) => a.pubkey === pubkey)) localStorage.removeItem(fileOf(pubkey));
  });
}
