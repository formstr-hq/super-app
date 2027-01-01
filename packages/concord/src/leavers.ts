/**
 * Reading the work of people who are no longer on a board.
 *
 * In an organization, everyone keeps a list of who was in it and until when
 * (`Org.former`). What they signed up to then counts, and nothing later. Relays
 * keep only the newest version of a card, so saving it again would take away the
 * one that counts: whoever removes them keeps copies first (`copiesOf`).
 *
 * People who leave a shared board by themselves (one in no organization): only
 * what people on it signed counts, and nobody who leaves can hand theirs over.
 * So it goes on counting until an owner's or admin's app has signed it again,
 * which it does before it changes the keys.
 */
import {
  blindedPointer,
  decryptWithViewKey,
  encryptWithViewKey,
  foldTeam,
  KANBAN_KINDS,
  queryAll,
  viewKeyFromNsec,
  boardPointer,
  type KanbanBoard,
  type KanbanSDK,
  type KanbanCard,
  type KanbanComment,
  type NostrRuntime,
} from "@formstr/kanban-sdk";
import {
  finalizeEvent,
  generateSecretKey,
  matchFilter,
  verifyEvent,
  type Event,
  type Filter,
} from "nostr-tools";

import type { Former } from "./org.js";
import { WRAP } from "./stream.js";

/** A project's board in an organization, with whose earlier work still counts. */
export type OrgBoard = KanbanBoard & { former: Former[] };
const formerOf = (board: KanbanBoard) => (board as Partial<OrgBoard>).former ?? [];

/** The library doesn't say who left, and keeps what it reads with to itself. */
const ctxOf = (sdk: KanbanSDK) =>
  (sdk as unknown as { ctx: { runtime: NostrRuntime; relays: string[] } }).ctx;
const runtimeOf = (sdk: KanbanSDK) => ctxOf(sdk).runtime;

const WORK: number[] = [KANBAN_KINDS.privateCard, KANBAN_KINDS.privateComment];
/** What fits in one encrypted text, and how much of it to use when there's more than one event. */
const FITS = 65_535;
const ENOUGH = 30_000;
const pointersOf = (board: KanbanBoard) =>
  new Map(board.team!.keys.map((key) => [boardPointer(board, key), key]));

/** Copies never change, and checking signatures takes long. By the id of what they came in. */
const opened = new Map<string, Event[]>();
async function open(copy: Event, key: string): Promise<Event[]> {
  const known = opened.get(copy.id);
  if (known) return known;
  let events: Event[] = [];
  try {
    const all = JSON.parse(await decryptWithViewKey(key, copy.content)) as Event[];
    events = all.filter((e) => WORK.includes(e.kind) && verifyEvent(e));
  } catch {
    /* anyone can send something to this address */
  }
  opened.set(copy.id, events);
  return events;
}

/** Cards and comments somebody kept as they were signed. Anyone on the board can: the signatures say whose they are. */
async function copiesOn(sdk: KanbanSDK, board: KanbanBoard): Promise<Event[]> {
  const { runtime, relays } = ctxOf(sdk);
  const keys = pointersOf(board);
  const found = await queryAll(runtime, relays, { kinds: [WRAP], "#b": [...keys.keys()] });
  const all = await Promise.all(
    found.map((e) => open(e, keys.get(e.tags.find((t) => t[0] === "b")?.[1] ?? "") ?? "")),
  );
  return all.flat();
}

/**
 * Copies of what these people signed on a board, ready to send, without those
 * that are there already. Each has a key of its own, so nobody can replace or
 * delete it, and nobody's signer is asked for anything.
 */
export async function copiesOf(
  sdk: KanbanSDK,
  board: KanbanBoard,
  people: string[],
): Promise<(() => Promise<unknown>)[]> {
  const { runtime, relays } = ctxOf(sdk);
  const [theirs, there] = await Promise.all([
    queryAll(runtime, relays, {
      kinds: WORK,
      authors: people,
      "#b": [...pointersOf(board).keys()],
    }),
    copiesOn(sdk, board),
  ]);
  const has = new Set(there.map((e) => e.id));
  const texts: string[] = [];
  for (const { id, pubkey, kind, created_at, tags, content, sig } of theirs) {
    const text = JSON.stringify({ id, pubkey, kind, created_at, tags, content, sig });
    if (has.has(id) || text.length + 2 > FITS) continue;
    const last = texts.at(-1);
    if (last && last.length + text.length < ENOUGH) texts[texts.length - 1] = `${last},${text}`;
    else texts.push(text);
  }
  const key = board.team!.keys.at(-1)!;
  return texts.map((text) => async () => {
    const copy = {
      kind: WRAP,
      created_at: Math.floor(Date.now() / 1000),
      tags: [["b", boardPointer(board, key)]],
      content: await encryptWithViewKey(key, `[${text}]`),
    };
    await runtime.publish(relays, finalizeEvent(copy, generateSecretKey()));
  });
}

/** Reads as if nothing was written by former members after they were removed. */
function upTo(sdk: KanbanSDK, former: Former[], copies: Event[]): KanbanSDK {
  const until = new Map(former.map((f) => [f.pubkey, f.until ?? Infinity]));
  const kept = copies.filter((e) => until.has(e.pubkey));
  const { runtime } = ctxOf(sdk);
  // The library reads page by page and stops at a short one, so it's given everything at once:
  // pages would get shorter here.
  const asked = new Map<string, Promise<Event[]>>();
  const querySync: NostrRuntime["querySync"] = async (relays, { limit: _, until: to, ...rest }) => {
    const filter = rest as Filter;
    const what = JSON.stringify([relays, filter]);
    const all = asked.get(what) ?? queryAll(runtime, relays, filter);
    asked.set(what, all);
    const found = new Map(
      [...kept.filter((e) => matchFilter(filter, e)), ...(await all)].map((e) => [e.id, e]),
    );
    return [...found.values()].filter(
      (e) => e.created_at <= Math.min(to ?? Infinity, until.get(e.pubkey) ?? Infinity),
    );
  };
  const ctx = {
    ...ctxOf(sdk),
    runtime: {
      querySync,
      subscribe: runtime.subscribe.bind(runtime),
      publish: runtime.publish.bind(runtime),
    },
  };
  return Object.create(sdk, { ctx: { value: ctx } }) as KanbanSDK;
}

/** Everything on a board, also from people who are no longer on it. `all` has them on it, to say who's who. */
export async function readBoard(
  sdk: KanbanSDK,
  board: KanbanBoard,
): Promise<{ all: KanbanBoard; cards: KanbanCard[]; comments: KanbanComment[] }> {
  const all = await withLeavers(sdk, board);
  const former = formerOf(board);
  const reader = former.length ? upTo(sdk, former, await copiesOn(sdk, board)) : sdk;
  const [cards, comments] = await Promise.all([reader.fetchCards(all), reader.fetchComments(all)]);
  return { all, cards, comments };
}

/**
 * The board with those who left still on it, for reading cards and comments.
 * Not for who's on it. The same board if nobody's work is waiting.
 */
export async function withLeavers(sdk: KanbanSDK, board: KanbanBoard): Promise<KanbanBoard> {
  const { team } = board;
  const former = formerOf(board);
  if (team && former.length) {
    const people = former.filter((f) => !f.computerOf).map((f) => f.pubkey);
    const computers = former.flatMap((f) =>
      f.computerOf ? [{ pubkey: f.pubkey, person: f.computerOf, name: f.computerName ?? "" }] : [],
    );
    return {
      ...board,
      participants: [...board.participants, ...people],
      team: { ...team, computers: [...team.computers, ...computers] },
    };
  }
  // The keys are changed once their work is kept.
  if (!team?.needsKey) return board;
  const coordinate = `32301:${board.pubkey}:${board.id}`;
  const firstId = viewKeyFromNsec(team.firstKey).pubkey;
  const events: Parameters<typeof foldTeam>[2] = [];
  for (const e of await queryAll(runtimeOf(sdk), [team.relay], {
    kinds: [KANBAN_KINDS.teamChange],
    "#b": [blindedPointer(firstId, coordinate)],
  })) {
    try {
      const rows = JSON.parse(await decryptWithViewKey(team.firstKey, e.content)) as string[][];
      if (rows.some((r) => r[0] === "a" && r[1] === coordinate))
        events.push({ id: e.id, pubkey: e.pubkey, created_at: e.created_at, rows });
    } catch {
      /* not one of this board's */
    }
  }
  // Who was on it from the start, as the board itself says.
  const named = (tag: string) => board.rawTags.filter((t) => t[0] === tag).map((t) => t[1]);
  const first = { ...board, admins: named("admin"), participants: named("maintainer") };
  const now = foldTeam(first, firstId, events);
  // Somebody without the newest key left before it was made: that's been dealt with.
  const { holders } = now.keys.at(-1)!;

  const left = new Map<string, { admin: boolean; computers: (typeof team)["computers"] }>();
  now.counted.forEach((event, i) => {
    for (const [what, who] of event.rows) {
      if (what !== "remove" || !who) continue;
      left.delete(who);
      if (who !== event.pubkey || now.people.has(who) || !holders.has(who)) continue;
      const before = foldTeam(first, firstId, now.counted.slice(0, i));
      if (!before.people.has(who)) continue;
      left.set(who, {
        admin: before.admins.has(who),
        computers: [...before.computers.values()].filter((c) => c.person === who),
      });
    }
  });
  if (!left.size) return board;
  const gone = [...left];
  const here = new Set([...now.people, ...now.computers.keys()]);
  return {
    ...board,
    // Comments an admin kept for somebody else only count as theirs from an admin.
    admins: [...board.admins, ...gone.filter(([, l]) => l.admin).map(([p]) => p)],
    participants: [...board.participants, ...gone.filter(([, l]) => !l.admin).map(([p]) => p)],
    team: {
      ...team,
      computers: [
        ...team.computers,
        ...gone.flatMap(([, l]) => l.computers).filter((c) => !here.has(c.pubkey)),
      ],
    },
  };
}
