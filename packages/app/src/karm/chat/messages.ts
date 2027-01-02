/**
 * Messages on the relays, as Concord has them (concordprotocol.org): signed by
 * who wrote them, and encrypted with the channel's key. packages/concord does
 * that part. They're only kept in memory: on disk they'd be readable without
 * the account.
 */
import {
  open,
  SEAL,
  seal,
  streamOf,
  tag,
  timed,
  timeOf,
  wrap,
  WRAP,
  type Rumor,
} from "@formstr/concord";
import { SHARED_BOARD_RELAYS } from "@formstr/core";
import { finalizeEvent, type Event } from "nostr-tools";

import { signer, teamRelays } from "../sharing";

import type { Room, Stream } from "./rooms";

const MESSAGE = 9;
/** Our own id of a message. Sent again after a failure, it may be there twice. */
const ID_TAG = "karm";
/** Of each chat at the start, for what's new. Opening one gets more. */
const FIRST = 30;
const MORE = 100;
/** Checking signatures keeps the page busy, so a few at a time. */
const AT_ONCE = 8;
const LATE_S = 120;

export interface ChatMessage {
  id: string;
  from: string;
  /** Milliseconds. Others' clocks may be ahead, so never later than when it came. */
  at: number;
  /** When it was by the sender's clock, if that's later than when it came. */
  ahead?: number;
  text: string;
}
interface Known extends ChatMessage {
  /** Under the key the chat uses now, as far as we knew. */
  address: string;
}
interface Log {
  messages: Map<string, Known>;
  /** Everything since then is here, by when it was sent. Undefined: everything. */
  from?: number;
  /** Read at least once. */
  read: boolean;
  /** Events opened already, also those that were nothing. */
  seen: Set<string>;
}

export interface Listener {
  /** Something about these chats changed. */
  onChange(): void;
  /** Arrived now, from someone else. */
  onNew(key: string, message: ChatMessage): void;
  /** Somebody renewed a project's keys. */
  onRenewed(): void;
}

/** What it says, or null if it isn't a message of this chat. */
export function toMessage(rumor: Rumor, { channel, epoch }: Stream): ChatMessage | null {
  const at = timeOf(rumor);
  if (
    rumor.kind !== MESSAGE ||
    at === null ||
    tag(rumor, "channel")?.[1] !== channel ||
    (epoch !== undefined && tag(rumor, "epoch")?.[1] !== String(epoch))
  )
    return null;
  const id = tag(rumor, ID_TAG)?.[1];
  const file = !!tag(rumor, "imeta");
  const now = Date.now();
  return {
    id: id ? `${rumor.pubkey}:${id}` : rumor.id,
    from: rumor.pubkey,
    at: Math.min(at, now),
    ...(at > now && { ahead: at }),
    text: file ? `${rumor.content}\nSent a file. Karm can’t open these yet.`.trim() : rumor.content,
  };
}

export type Messages = ReturnType<typeof openMessages>;
export function openMessages(me: string, listener: Listener) {
  const started = Date.now();
  let rooms = new Map<string, Room>();
  const logs = new Map<string, Log>();
  let watched = "";
  let watch: { unsub(): void } | null = null;
  let closed = false;
  /** Everything until then was asked for, and at least one relay answered. */
  let caughtUp = started;

  const logOf = (key: string): Log => {
    const log = logs.get(key) ?? { messages: new Map(), read: false, seen: new Set() };
    logs.set(key, log);
    return log;
  };
  const counts = (room: Room, m: Known) =>
    room.people.includes(m.from) ||
    // With an old key somebody who's gone could still write.
    (m.address !== room.streams[0].key.pk && m.at <= room.until);
  /** Oldest first. */
  const messagesIn = (room: Room): ChatMessage[] =>
    [...logOf(room.key).messages.values()]
      .filter((m) => counts(room, m))
      .sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1));

  const take = (room: Room, event: Event): Known | null => {
    const log = logOf(room.key);
    if (log.seen.has(event.id)) return null;
    const stream = room.streams.find((s) => s.key.pk === event.pubkey);
    if (!stream) return null;
    log.seen.add(event.id);
    const opened = open(event, event.pubkey, stream.key, SEAL);
    const message = opened && toMessage(opened.rumor, stream);
    if (!message || log.messages.has(message.id)) return null;
    const known = { ...message, address: event.pubkey };
    log.messages.set(known.id, known);
    return known;
  };
  /** Also if it comes late: a relay may have been out of reach, and nobody was told yet. */
  const isNews = (room: Room, m: Known) =>
    m.from !== me && m.at >= started - 5_000 && room.people.includes(m.from);
  const arrived = (room: Room, event: Event) => {
    const m = take(room, event);
    if (!m) return;
    listener.onChange();
    if (isNews(room, m)) listener.onNew(room.key, m);
  };
  /** What was missed. Of those from a while ago only the last is told about, not one by one. */
  const arrivedLate = async (room: Room, events: Event[]) => {
    const news: Known[] = [];
    await takeAll(events, (e) => {
      const m = take(room, e);
      if (m && isNews(room, m)) news.push(m);
    });
    if (closed) return;
    listener.onChange();
    news.sort((a, b) => a.at - b.at);
    for (const m of news)
      if (m === news.at(-1) || Date.now() - m.at < LATE_S * 1000) listener.onNew(room.key, m);
  };

  const ask = (room: Room, filter: { since?: number; until?: number; limit?: number }) =>
    teamRelays.querySync(SHARED_BOARD_RELAYS, {
      ...{ kinds: [WRAP], authors: room.streams.map((s) => s.key.pk) },
      ...filter,
    });
  const takeAll = async (events: Event[], each: (event: Event) => void) => {
    for (let i = 0; i < events.length && !closed; i += AT_ONCE) {
      events.slice(i, i + AT_ONCE).forEach(each);
      await new Promise((r) => setTimeout(r));
    }
  };
  /** The newest ones, or those before what's here. */
  const load = async (key: string, limit: number): Promise<void> => {
    const room = rooms.get(key);
    if (!room) return;
    const log = logOf(key);
    const { from } = log;
    const events = await ask(room, { limit, ...(from === undefined ? {} : { until: from }) });
    events.sort((a, b) => b.created_at - a.created_at);
    await takeAll(events, (e) => void take(room, e));
    // One relay may give fewer than another: only until the last that all of them give, it's whole.
    const edge = events.length < limit ? undefined : events[limit - 1].created_at;
    log.from = edge !== undefined && edge === from ? edge - 1 : edge;
    log.read = true;
    listener.onChange();
  };

  const listen = () => {
    const at = new Map<string, Room>();
    for (const room of rooms.values()) for (const { key } of room.streams) at.set(key.pk, room);
    const renewals = new Set([...rooms.values()].flatMap((r) => r.renewed?.pk ?? []));
    const authors = [...at.keys(), ...renewals].sort();
    if (watched === authors.join()) return;
    watched = authors.join();
    watch?.unsub();
    watch = null;
    if (!authors.length) return;
    const since = Math.floor(Date.now() / 1000) - LATE_S;
    watch = teamRelays.subscribe(SHARED_BOARD_RELAYS, [{ kinds: [WRAP], authors, since }], {
      onEvent: (event) => {
        if (closed) return;
        if (renewals.has(event.pubkey)) return listener.onRenewed();
        // The newest version of it: people may have changed since.
        const room = rooms.get(at.get(event.pubkey)?.key ?? "");
        if (room) arrived(room, event);
      },
    });
  };

  return {
    /** These are the chats now. Reads the new ones, and what was missed in the others. */
    async keep(all: Room[]): Promise<void> {
      const before = rooms;
      rooms = new Map(all.map((r) => [r.key, r]));
      for (const key of logs.keys()) if (!rooms.has(key)) logs.delete(key);
      // Some relays only give messages to whoever has the key of the address they're under.
      teamRelays.signInAs(
        all.flatMap((r) => [...r.streams.map((s) => s.key), ...(r.renewed ? [r.renewed] : [])]),
      );
      listen();
      listener.onChange();
      await Promise.all(
        all
          .map(async (room) => {
            const log = logOf(room.key);
            const known = before.get(room.key)?.streams.length;
            // Other keys: what's under them may be older than all that's here.
            if (log.read && known !== room.streams.length) {
              log.from = undefined;
              log.read = false;
            }
            if (!log.read) return load(room.key, FIRST);
            const last = Math.max(0, ...[...log.messages.values()].map((m) => m.at));
            // Relays refuse a time below zero.
            const since = Math.max(0, Math.floor(last / 1000) - LATE_S);
            await arrivedLate(room, await ask(room, { since }));
          })
          .map((work) =>
            // One that can't be read holds up no other. It's tried again at the next look.
            work.catch((e) => console.warn("Chat not read:", (e as Error).message)),
          ),
      );
    },
    /**
     * What the subscription missed: a relay can stop sending without a word, or not
     * let us listen at all. One question for all chats, so it can be asked often.
     */
    async catchUp(): Promise<void> {
      const read = [...rooms.values()].filter((r) => logOf(r.key).read);
      if (!read.length) return;
      const now = Date.now();
      const events = await teamRelays.querySync(SHARED_BOARD_RELAYS, {
        ...{ kinds: [WRAP], authors: read.flatMap((r) => r.streams.map((s) => s.key.pk)) },
        since: Math.max(0, Math.floor(caughtUp / 1000) - LATE_S),
      });
      if (closed) return;
      caughtUp = now;
      for (const { key, streams } of read) {
        const room = rooms.get(key);
        const theirs = events.filter((e) => streams.some((s) => s.key.pk === e.pubkey));
        if (room && theirs.length) await arrivedLate(room, theirs);
      }
    },
    messages: (key: string): ChatMessage[] => {
      const room = rooms.get(key);
      return room ? messagesIn(room) : [];
    },
    isRead: (key: string) => !!logs.get(key)?.read,
    hasEarlier: (key: string) => logs.get(key)?.from !== undefined,
    earlier: (key: string) => load(key, MORE),

    async send(key: string, text: string, id: string): Promise<void> {
      const room = rooms.get(key);
      if (!room) throw new Error("This chat isn’t there any more.");
      const [stream] = room.streams;
      const { created_at, ms } = timed();
      const tags = [
        ["channel", stream.channel],
        ...(stream.epoch === undefined ? [] : [["epoch", String(stream.epoch)]]),
        ms,
        [ID_TAG, id],
      ];
      const sealed = await seal(
        signer,
        { kind: MESSAGE, content: text, tags, created_at },
        stream.key,
      );
      const event = wrap(sealed.seal, streamOf(stream.key));
      await teamRelays.publish(SHARED_BOARD_RELAYS, event);
      // Relays don't tell us about our own.
      take(room, event);
      listener.onChange();
    },

    close() {
      closed = true;
      watch?.unsub();
      teamRelays.signInAs([]);
    },
  };
}

/** For the others' Karm, and for phones where it's closed: the chat has other keys from now on. */
export const sayRenewed = ({ renewed }: Room): Promise<void> =>
  renewed
    ? teamRelays.publish(
        SHARED_BOARD_RELAYS,
        finalizeEvent(
          { kind: WRAP, created_at: Math.floor(Date.now() / 1000), tags: [], content: "" },
          renewed.sk,
        ),
      )
    : Promise.resolve();
