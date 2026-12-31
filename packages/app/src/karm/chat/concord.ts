/**
 * Karm's chats over Concord (concordprotocol.org), the protocol Armada speaks.
 *
 * Every chat is a private Concord community: a shared key opens it, and removing
 * someone gives the others a new key. The protocol itself is @applesauce/concord
 * (MIT); this keeps who's in a community the same as who's on the project, and
 * turns it into what Karm shows.
 *
 * Big, so it's loaded once there is a shared project.
 */
import {
  ConcordClient,
  PERM,
  type ConcordChannelMessage,
  type ConcordCommunity,
} from "@applesauce/concord";
import { DirectInviteFactory } from "@applesauce/concord/factories";
import {
  buildInviteBundle,
  baseRekeyGroupKey,
  deriveKeys,
  filterRelays,
  STOCK_RELAYS,
} from "@applesauce/concord/helpers";
import type { NostrSigner } from "@formstr/core";
import { SimplePool } from "nostr-tools/pool";
import { hexToBytes } from "nostr-tools/utils";

import type { Chat, ChatMessage } from "./chatStore";
import { aboutRoom, roomIn, type Room } from "./rooms";
import type { Vault } from "./vault";

/** Where people say how to reach them, for sending an invitation. */
const LOOKUP_RELAYS = [
  "wss://relay.damus.io",
  "wss://nos.lol",
  "wss://relay.primal.net",
  "wss://purplepag.es",
];
const INBOX_KIND = 10050;
const MESSAGE_KIND = 9;
/**
 * Inside the encrypted message: its id in Karm. Sending again after a failure
 * makes a new event, and a relay may have taken the first one after all; with
 * this both are the same message.
 */
const ID_TAG = "karm";
/** What the project's admins are in Concord: they can remove people while the owner is away. */
const ADMIN_ROLE = "Project admin";
/**
 * In the chat's own settings: who was taken off the project, and has none of the
 * keys since. Concord goes on listing whoever wrote something, unless they're
 * banned, but a ban also hides everything they wrote.
 */
const OUT_KEY = "karm_out";
/** Relays don't keep an invitation forever, and someone may first open Karm much later. */
const INVITE_AGAIN_S = 7 * 24 * 60 * 60;

/**
 * Two people making new keys at once would split the chat in two. So whoever takes
 * someone off the project makes them at once; the owner's and the admins' other
 * Karms only do if it still hasn't happened after this, and not all together.
 */
const LEAVE_TO_OTHERS_MS = 20_000;

/** Who was invited, by community: under which key, and when. */
type Invited = Record<string, Record<string, { epoch: number; at: number }>>;

export interface ConcordEvents {
  onChats(chats: Chat[]): void;
  /** Newest last. */
  onMessages(messages: ChatMessage[]): void;
  /** Arrived now, from someone else. */
  onNew(chat: Chat, message: ChatMessage): void;
}
export type ConcordSession = Awaited<ReturnType<typeof openConcord>>;

const now = () => Math.floor(Date.now() / 1000);
const outOf = (community: ConcordCommunity): string[] => {
  const out = community.state$.value.metadata?.custom?.[OUT_KEY];
  return Array.isArray(out) ? out.filter((p) => typeof p === "string") : [];
};
/** Milliseconds: Concord keeps what’s below a second in a tag. */
const timeOf = ({ created_at, tags }: ConcordChannelMessage["rumor"]) =>
  created_at * 1000 + (Number(tags.find((t) => t[0] === "ms")?.[1]) || 0);

export function toMessage({ rumor, content }: ConcordChannelMessage): ChatMessage {
  const file = rumor.tags.some((t) => t[0] === "imeta");
  const id = rumor.tags.find((t) => t[0] === ID_TAG)?.[1];
  return {
    id: id ? `${rumor.pubkey}:${id}` : rumor.id,
    from: rumor.pubkey,
    // Others' clocks may be ahead.
    at: Math.min(rumor.created_at, now()),
    text: file
      ? `${content}\nSent a file. Karm can’t open these yet.`.trim()
      : content || rumor.content,
  };
}

/** Newest last, each once. */
export function inOrder(messages: ConcordChannelMessage[]): ChatMessage[] {
  const all = new Map<string, ChatMessage>();
  for (const m of [...messages].sort((a, b) => timeOf(a.rumor) - timeOf(b.rumor))) {
    const message = toMessage(m);
    if (!all.has(message.id)) all.set(message.id, message);
  }
  return [...all.values()];
}

/** Wait for something to become true, or say that it didn't. */
function until<T>(
  source: { subscribe(next: (value: T) => void): { unsubscribe(): void } },
  ready: (value: T) => boolean,
  ms: number,
  problem: string,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const end = () => setTimeout(() => subscription.unsubscribe());
    const timer = setTimeout(() => {
      end();
      reject(new Error(problem));
    }, ms);
    const subscription = source.subscribe((value) => {
      if (!ready(value)) return;
      clearTimeout(timer);
      end();
      resolve(value);
    });
  });
}

export async function openConcord(
  me: string,
  signer: NostrSigner,
  vault: Vault,
  events: ConcordEvents,
) {
  const started = now();
  const client = new ConcordClient({
    signer: {
      getPublicKey: () => signer.getPublicKey(),
      signEvent: (event) => signer.signEvent(event),
      nip44: {
        encrypt: (person, text) => signer.nip44Encrypt!(person, text),
        decrypt: (person, text) => signer.nip44Decrypt!(person, text),
      },
    },
    relays: STOCK_RELAYS,
    storage: vault,
    decryptionCache: {
      getItem: (id) => vault.getItem(`opened:${id}`),
      setItem: (id, text) => vault.setItem(`opened:${id}`, text),
    },
    giftWrapReceiverOptions: {
      decryptionCache: {
        getItem: (id) => vault.getItem(`invitation:${id}`),
        setItem: (id, text) => vault.setItem(`invitation:${id}`, text),
      },
    },
    // Messages stay in memory (the default): on disk they'd be readable without the account.
    autoUnlock: true,
    autoSaveCommunityList: true,
  });
  /** For invitations: they go to relays that the communities don't use. */
  const pool = new SimplePool();
  let closed = false;
  /** On the screen. Its channel can be replaced by another object, after a new key for example. */
  let showing: { key: string; channel: string } | null = null;
  let shown: { handle: unknown; stop: () => void } | null = null;
  const showNow = () => {
    const handle = showing && communityOf(showing.key)?.getChannel(showing.channel);
    if (handle === shown?.handle) return;
    shown?.stop();
    shown = null;
    if (!handle) return;
    const subscription = handle.messages$.subscribe((m) => events.onMessages(inOrder(m)));
    shown = { handle, stop: () => subscription.unsubscribe() };
  };
  let rooms: Room[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timers = new Set<ReturnType<typeof setTimeout>>();
  let keeping: Promise<void> | null = null;
  let again = false;
  /** The last change to who's on a project was made here. */
  let changedHere = false;
  /** Since when someone is in a chat who shouldn't be. */
  const outSince = new Map<string, number>();
  const patience = LEAVE_TO_OTHERS_MS * (1 + Math.random());
  const invited = JSON.parse((await vault.getItem("karm:invited")) ?? "{}") as Invited;
  const saveInvited = () => vault.setItem("karm:invited", JSON.stringify(invited)).catch(() => {});

  /** Each running community, and the last that was heard about it. */
  interface Followed {
    community: ConcordCommunity;
    stop: () => void;
    channels: Map<string, { last?: ConcordChannelMessage; stop: () => void }>;
    unread: Map<string, number>;
    members: number;
  }
  const followed = new Map<string, Followed>();

  /**
   * The community of a project. There can be two if the owner's computers made one
   * at the same moment: everybody then has to use the same.
   */
  const communityOf = (key: string): ConcordCommunity | undefined =>
    [...followed.values()]
      .map((f) => f.community)
      .filter((c) => {
        const { metadata, material, dissolved } = c.state$.value;
        return !dissolved && roomIn(metadata?.description, material.owner) === key;
      })
      .sort(
        (a, b) =>
          b.state$.value.members.size - a.state$.value.members.size ||
          a.communityId.localeCompare(b.communityId),
      )[0];
  const need = (key: string) => {
    const community = communityOf(key);
    if (!community) throw new Error("This chat isn’t there any more.");
    return community;
  };

  let telling = false;
  /** Once for everything that changed together. */
  const tell = () => {
    if (telling) return;
    telling = true;
    queueMicrotask(() => {
      telling = false;
      if (closed) return;
      showNow();
      const keys = new Set(
        [...followed.values()].flatMap(({ community }) => {
          const { metadata, material } = community.state$.value;
          return roomIn(metadata?.description, material.owner) ?? [];
        }),
      );
      events.onChats([...keys].flatMap((key) => chatOf(key) ?? []));
    });
  };
  const chatOf = (key: string): Chat | undefined => {
    const community = communityOf(key);
    const f = community && followed.get(community.communityId);
    if (!f) return;
    const { material, metadata, members, channels } = community.state$.value;
    const last = [...f.channels.values()]
      .flatMap((c) => c.last ?? [])
      .sort((a, b) => timeOf(b.rumor) - timeOf(a.rumor))[0];
    return {
      key,
      id: community.communityId,
      name: metadata?.name ?? material.name,
      people: [...members].filter((p) => p !== me && !outOf(community).includes(p)).sort(),
      out: outOf(community),
      channels: channels
        .filter((c) => f.channels.has(c.channel_id))
        .map((c) => ({ id: c.channel_id, name: c.name, unread: f.unread.get(c.channel_id) ?? 0 })),
      unread: [...f.unread.values()].reduce((sum, n) => sum + n, 0),
      last: last && toMessage(last),
    };
  };

  const follow = (id: string) => {
    const community = client.getCommunity(id);
    if (!community || followed.get(id)?.community === community) return;
    followed.get(id)?.stop();
    const f: Followed = {
      ...{ community, stop: () => {}, channels: new Map(), unread: new Map(), members: 0 },
    };
    followed.set(id, f);
    const subscriptions = [
      community.state$.subscribe(({ members }) => {
        tell();
        // Someone joined, so an admin can be made one now.
        if (f.members && members.size !== f.members) soon();
        f.members = members.size;
      }),
      community.unread$.subscribe(({ channels }) => {
        f.unread = new Map([...channels].map(([channel, u]) => [channel, u.messages.count]));
        tell();
      }),
      community.channelViews$.subscribe((views) => {
        const open = new Set(views.filter((v) => v.accessible).map((v) => v.channel_id));
        for (const [channel, { stop }] of f.channels)
          if (!open.has(channel)) {
            stop();
            f.channels.delete(channel);
          }
        for (const channel of open) {
          if (f.channels.has(channel)) continue;
          const handle = community.getChannel(channel);
          if (!handle) continue;
          const entry: { last?: ConcordChannelMessage; stop: () => void } = { stop: () => {} };
          f.channels.set(channel, entry);
          const subscription = handle.lastMessage$.subscribe((message) => {
            const before = entry.last;
            entry.last = message;
            tell();
            if (
              !message ||
              (before && toMessage(message).id === toMessage(before).id) ||
              message.silent
            )
              return;
            const { pubkey, created_at } = message.rumor;
            const older = before && created_at < before.rumor.created_at;
            if (pubkey === me || older || created_at < started - 5 || now() - created_at >= 120)
              return;
            const key = roomIn(
              community.state$.value.metadata?.description,
              community.state$.value.material.owner,
            );
            const chat = key && chatOf(key);
            if (chat && chat.id === id) events.onNew(chat, toMessage(message));
          });
          entry.stop = () => subscription.unsubscribe();
        }
        tell();
      }),
    ];
    f.stop = () => {
      subscriptions.forEach((s) => s.unsubscribe());
      f.channels.forEach((c) => c.stop());
    };
  };

  const watching = [
    client.communities$.subscribe((states) => {
      const ids = new Set(states.map((s) => s.material.community_id));
      ids.forEach(follow);
      for (const [id, f] of followed)
        if (!ids.has(id)) {
          f.stop();
          followed.delete(id);
        }
      tell();
    }),
    client.directInvites$.subscribe(() => soon()),
  ];

  const inboxOf = async (person: string): Promise<string[]> => {
    const found = await pool.querySync(
      [...LOOKUP_RELAYS, ...STOCK_RELAYS],
      { kinds: [INBOX_KIND], authors: [person] },
      { maxWait: 3_000 },
    );
    const newest = found.sort((a, b) => b.created_at - a.created_at)[0];
    const relays = (newest?.tags ?? []).filter((t) => t[0] === "relay").map((t) => t[1]);
    // Someone else wrote these: nothing on this network may be opened because of them.
    return filterRelays(relays).slice(0, 5);
  };
  const invite = async (community: ConcordCommunity, key: string, person: string) => {
    const { material } = community;
    const bundle = buildInviteBundle(material, {
      ...{ name: community.state$.value.metadata?.name, description: aboutRoom(key) },
      creator_npub: me,
    });
    const [wrap, inbox] = await Promise.all([
      DirectInviteFactory.create(bundle, person, community.signer),
      inboxOf(person).catch(() => []),
    ]);
    await Promise.any(pool.publish([...new Set([...inbox, ...material.relays])], wrap));
    (invited[community.communityId] ??= {})[person] = { epoch: material.root_epoch, at: now() };
    await saveInvited();
  };

  /** Join, if whoever runs the project has invited you. The newest first: an older one's key may be gone. */
  const accept = async ({ key, owner, admins }: Room) => {
    const mine = client.directInvites$.value.invites.filter(
      ({ bundle, inviter }) =>
        bundle &&
        bundle.owner === owner &&
        (inviter === owner || admins.includes(inviter)) &&
        roomIn(bundle.description, owner) === key,
    );
    for (const invitation of mine.filter(
      (i, n) => mine.findIndex((other) => other.communityId === i.communityId) === n,
    )) {
      if (!client.getCommunity(invitation.communityId!))
        await client.joinByBundle(invitation.bundle!);
      for (const old of mine)
        if (old.communityId === invitation.communityId)
          await client.dismissDirectInvite(old).catch(() => {});
    }
  };

  /** Everyone on the project is in the chat or invited, and nobody else is. */
  const keepPeople = async (community: ConcordCommunity, room: Room) => {
    const { admin } = community;
    const id = community.communityId;
    const people = new Set(room.people);
    const state = () => community.state$.value;
    const out = [...new Set([...state().members, ...Object.keys(invited[id] ?? {})])].filter(
      (p) =>
        !people.has(p) &&
        ![me, room.owner, ...outOf(community)].includes(p) &&
        // Only the owner can put out an admin.
        (me === room.owner || !state().grants.get(p)?.length),
    );
    const since = out.map((p) => {
      const at = outSince.get(`${id}:${p}`) ?? Date.now();
      outSince.set(`${id}:${p}`, at);
      return at;
    });
    const wait = changedHere ? 0 : Math.min(...since) + patience - Date.now();
    if (out.length && wait > 0) soon(wait);
    else if (out.length) {
      // The others get new keys, so what is written from now on can't be read with the old.
      for (const p of out) if (state().grants.get(p)?.length) await admin.grantRoles(p, []);
      const keep = [...state().members].filter(
        (p) => people.has(p) && !outOf(community).includes(p),
      );
      await admin.refound({
        ...{ keep: [...new Set([...keep, me, room.owner])], exclude: out, sever: true },
      });
      await admin.editMetadata({ custom: { [OUT_KEY]: [...outOf(community), ...out] } });
      for (const p of out) {
        delete invited[id]?.[p];
        outSince.delete(`${id}:${p}`);
      }
      await saveInvited();
    }
    // Banned in another app, but on the project.
    for (const p of people) if (state().banlist.has(p)) await admin.unban(p);

    if (me === room.owner) {
      const name = state().metadata?.name;
      if (name !== room.name) await admin.editMetadata({ name: room.name });
      const roleOf = () => state().roles.find((r) => r.name === ADMIN_ROLE && !r.deleted)?.role_id;
      for (const p of state().members) {
        if (p === me) continue;
        const should = room.admins.includes(p);
        const role = roleOf();
        const is = !!role && !!state().grants.get(p)?.includes(role);
        if (should && !is)
          await admin.grantRoles(p, [
            role ??
              (await admin.createRole(
                ADMIN_ROLE,
                1,
                PERM.BAN | PERM.MANAGE_METADATA | PERM.MANAGE_ROLES,
              )),
          ]);
        if (!should && is) await admin.grantRoles(p, []);
      }
    }
    // One at a time: some signers ask the person.
    for (const p of people) {
      const back = outOf(community).includes(p);
      if (p === me || (state().members.has(p) && !back)) continue;
      const before = invited[id]?.[p];
      // After someone was removed, the key in an earlier invitation opens nothing.
      if (
        !back &&
        before?.epoch === community.material.root_epoch &&
        now() - before.at < INVITE_AGAIN_S
      )
        continue;
      await invite(community, room.key, p);
      if (back)
        await admin.editMetadata({
          custom: { [OUT_KEY]: outOf(community).filter((other) => other !== p) },
        });
    }
  };

  const keepRoom = async (room: Room) => {
    let community = communityOf(room.key);
    if (me !== room.owner) await accept(room);
    else if (!community && room.people.length > 1 && !room.key.startsWith("everyone:")) {
      // It may have been made on another device.
      await until(
        client.memberships$,
        (m) => m.knowledge === "complete" || m.knowledge === "confirmed-empty",
        30_000,
        "Your chats couldn’t be read.",
      );
      await settled();
      community = communityOf(room.key) ?? (await make(room));
    }
    if (!community || !room.people.length) return;
    // Until then, who's in it isn't known.
    await until(community.phase$, (p) => p === "live", 30_000, "The chat couldn’t be reached.");
    if (me === room.owner || community.admin.canDo(PERM.BAN)) await keepPeople(community, room);
  };
  /** What each community is for is only known once it has been read. */
  const settled = () =>
    Promise.all(
      [...followed.values()].map(({ community }) =>
        until(community.state$, (s) => !!s.metadata, 15_000, "A chat couldn’t be read."),
      ),
    );
  const make = async (room: Room) => {
    const about = aboutRoom(room.key);
    const community = await client.createNewCommunity(room.name, about, STOCK_RELAYS);
    follow(community.communityId);
    return community;
  };

  /** One at a time, and once more if something changed meanwhile. */
  const keep = (): Promise<void> => {
    again = true;
    keeping ??= (async () => {
      while (again && !closed) {
        again = false;
        for (const room of rooms) {
          if (closed) return;
          // One that can't be reached holds up no other. It's tried again later.
          await keepRoom(room).catch((e) =>
            console.warn("Chat not in step:", (e as Error).message),
          );
        }
      }
    })().finally(() => {
      keeping = null;
    });
    return keeping;
  };
  function soon(ms = 1_000) {
    if (ms <= 1_000) clearTimeout(timer);
    const next = setTimeout(() => void keep(), ms);
    timers.add(next);
    if (ms <= 1_000) timer = next;
  }

  const close = () => {
    closed = true;
    timers.forEach(clearTimeout);
    shown?.stop();
    watching.forEach((s) => s.unsubscribe());
    followed.forEach((f) => f.stop());
    client.dispose();
    pool.destroy();
  };
  try {
    await client.start();
  } catch (e) {
    close();
    throw e;
  }

  return {
    /** Make the chats what they should be, now and whenever something about them changes. */
    async keep(all: Room[], here = false): Promise<void> {
      rooms = all;
      changedHere ||= here;
      await keep();
      if (here) changedHere = false;
    },
    /** A chat for everyone on your projects. Only when asked for: they'll all see each other. */
    async startEveryone(key: string): Promise<void> {
      const room = rooms.find((r) => r.key === key);
      if (!room || room.owner !== me) throw new Error("Your projects haven’t been read yet.");
      if (!communityOf(key)) await make(room);
      void keep();
    },
    /** For everyone, and for good. */
    async end(key: string): Promise<void> {
      const community = need(key);
      await community.admin.dissolve();
      await client.leave(community.communityId);
    },
    async leave(key: string): Promise<void> {
      rooms = rooms.filter((r) => r.key !== key);
      const community = communityOf(key);
      if (community) await client.leave(community.communityId);
    },

    /** Give `onMessages` this channel's messages, until another is shown. */
    show(key: string, channel: string): void {
      showing = { key, channel };
      showNow();
    },
    hide(): void {
      showing = null;
      showNow();
    },

    async send(key: string, channel: string, text: string, id: string): Promise<void> {
      const handle = need(key).getChannel(channel);
      if (!handle) throw new Error("This channel isn’t there any more.");
      await until(
        handle.writeReadiness$("send"),
        (r) => r.ready,
        15_000,
        "This chat couldn’t be reached.",
      );
      await handle.sendEvent({
        ...{ kind: MESSAGE_KIND, content: text, created_at: now(), tags: [[ID_TAG, id]] },
      });
    },

    /**
     * Where each chat's messages are found on the relays, for a phone that looks
     * while Karm is closed. That shows when something was written, but not what:
     * reading takes the chat's key, which stays here. After something at `renewed`
     * the messages are elsewhere, which only Karm itself can work out.
     */
    addresses(): {
      key: string;
      name: string;
      authors: string[];
      renewed: string;
      relays: string[];
    }[] {
      return [...followed.values()].flatMap(({ community }) => {
        const { material, metadata, channels } = community.state$.value;
        const key = roomIn(metadata?.description, material.owner);
        if (!key || communityOf(key) !== community) return [];
        const authors = [...deriveKeys(material, channels).channels.values()].map((k) => k.pk);
        const { name, relays } = { name: metadata?.name ?? material.name, relays: material.relays };
        const renewed = baseRekeyGroupKey(
          hexToBytes(material.community_root),
          hexToBytes(material.community_id),
          material.root_epoch + 1,
        ).pk;
        return authors.length ? [{ key, name, authors, renewed, relays }] : [];
      });
    },

    async markRead(key: string, channel: string): Promise<void> {
      const handle = communityOf(key)?.getChannel(channel);
      if (!handle) return;
      const unread = await until(handle.unread$, () => true, 5_000, "");
      if (unread.messages.count) await handle.markRead(unread.readBoundary);
    },
    close,
  };
}
