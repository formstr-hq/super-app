/** Copies of what people signed before they were taken off a board, without an organization around it. */
import { boardPointer, encryptWithViewKey, KanbanSDK, LocalSigner } from "@formstr/kanban-sdk";
import {
  finalizeEvent,
  generateSecretKey,
  getPublicKey,
  matchFilter,
  nip19,
  type Event,
  type Filter,
} from "nostr-tools";
import { beforeEach, expect, it } from "vitest";

import { copiesOf, COPY, readBoard, type OrgBoard } from "./leavers.js";

let events: Event[];
beforeEach(() => void (events = []));
const d = (e: Event) => e.tags.find((t) => t[0] === "d")?.[1];
/** Gives at most 500 at a time, newest first, like the relays we use. */
const runtime = {
  querySync: async (_: string[], f: Filter) =>
    events
      .filter((e) => matchFilter(f, e))
      .sort((a, b) => b.created_at - a.created_at)
      .slice(0, Math.min(500, f.limit ?? 500)),
  subscribe: () => ({ unsub() {} }),
  publish: async (_: string[], e: Event) => {
    if (e.kind >= 30000)
      events = events.filter((x) => x.kind !== e.kind || x.pubkey !== e.pubkey || d(x) !== d(e));
    events.push(e);
  },
};
const sdkOf = (sk: Uint8Array) =>
  new KanbanSDK({ signer: new LocalSigner(sk), relays: ["wss://r"], runtime: runtime as never });

const [owner, ben] = [generateSecretKey(), generateSecretKey()];
const benKey = getPublicKey(ben);
const key = nip19.nsecEncode(generateSecretKey());
const sdk = sdkOf(owner);
const REMOVED = 1_700_000_000;
const board = (changes: Partial<OrgBoard> = {}): OrgBoard => ({
  id: "website",
  pubkey: getPublicKey(owner),
  eventId: "",
  title: "Website",
  description: "",
  columns: [{ id: "todo", name: "To do", order: 0 }],
  admins: [],
  participants: [],
  legacyViewers: [],
  baked: 0,
  noZap: true,
  createdAt: 0,
  legacy: false,
  isPrivate: true,
  viewKey: key,
  rawTags: [],
  team: {
    firstKey: key,
    relay: "",
    keys: [key],
    computers: [],
    needsKey: false,
    hasCurrentKey: true,
    lastChange: 0,
  },
  former: [{ pubkey: benKey, until: REMOVED, epoch: 1 }],
  leftOut: [{ pubkey: benKey, until: REMOVED, epoch: 1 }],
  epochs: [0],
  opened: new Map(),
  ...changes,
});
/** A card Ben signed then. */
async function card(id: string, at: number, description = "", sk = ben): Promise<Event> {
  const tags = [
    ["d", id],
    ["a", `32301:${getPublicKey(owner)}:website`],
    ["title", id],
    ["description", description],
    ["s", "todo"],
    ["rank", "0"],
  ];
  const content = await encryptWithViewKey(key, JSON.stringify(tags));
  const where = [
    ["d", id],
    ["b", boardPointer(board(), key)],
  ];
  return finalizeEvent({ kind: 32302, created_at: at, tags: where, content }, sk);
}
const titles = async (b = board()) => (await readBoard(sdk, b)).cards.map((c) => c.title).sort();
const copies = () => events.filter((e) => e.kind === COPY);
const copyAll = async () => {
  const sends = await copiesOf(sdk, board(), [benKey]);
  for (const send of sends) await send();
  return sends.length;
};

it("reads on past a page that's nearly all from after the removal", async () => {
  const late = Array.from({ length: 450 }, (_, i) => card(`late ${i}`, REMOVED + 1 + i));
  const good = Array.from({ length: 150 }, (_, i) => card(`good ${i}`, REMOVED - i));
  events = await Promise.all([...late, ...good]);
  const found = await titles();
  expect(found).toHaveLength(150);
  expect(found.every((t) => t.startsWith("good"))).toBe(true);
}, 30_000);

it("puts several cards in one copy, a big one in its own, and leaves out one that can't fit", async () => {
  const small = await Promise.all([1, 2, 3, 4, 5].map((i) => card(`small ${i}`, REMOVED - i)));
  const big = await card("big", REMOVED - 10, "x".repeat(35_000));
  const huge = await card("huge", REMOVED - 20, "x".repeat(60_000));
  events = [...small, big, huge];
  expect(await copyAll()).toBe(2);
  // Nothing new: nothing sent again.
  expect(await copyAll()).toBe(0);
  expect(new Set(copies().map((e) => e.pubkey)).size).toBe(2);

  // Ben saves all of them again.
  for (const e of [...small, big, huge]) await runtime.publish([], await card(d(e)!, REMOVED + 5));
  expect(await titles()).toEqual(["big", ...small.map(d)]);
}, 30_000);

it("splits many cards over more copies and reads all of them", async () => {
  const many = await Promise.all(
    Array.from({ length: 60 }, (_, i) => card(`c${i}`, REMOVED - i, "x".repeat(2000))),
  );
  events = [...many];
  expect(await copyAll()).toBeGreaterThan(3);
  events = copies();
  expect(await titles()).toEqual(many.map(d).sort());
}, 30_000);

it("believes signatures only, and isn't stopped by nonsense at the same address", async () => {
  const real = await card("real", REMOVED - 1);
  const pointer = boardPointer(board(), key);
  const send = (content: string) =>
    events.push(
      finalizeEvent(
        { kind: COPY, created_at: REMOVED, tags: [["b", pointer]], content },
        generateSecretKey(),
      ),
    );
  const { id, pubkey, kind, created_at, tags, content, sig } = await card("forged", REMOVED - 1);
  const forged = { id, pubkey, kind, created_at: created_at - 1, tags, content, sig };
  const stranger = await card("stranger", REMOVED - 1, "", generateSecretKey());
  send("nonsense");
  send(await encryptWithViewKey(key, "{}"));
  send(await encryptWithViewKey(key, JSON.stringify([forged, stranger, real])));
  const b = board();
  expect(await titles(b)).toEqual(["real"]);
  // Only what could be opened is remembered, and only with this board.
  expect(b.opened.size).toBe(1);
  expect(await titles(b)).toEqual(["real"]);
});
