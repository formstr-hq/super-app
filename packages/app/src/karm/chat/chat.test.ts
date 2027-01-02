import { Org } from "@formstr/concord";
import { LocalSigner, type KanbanBoard } from "@formstr/kanban-team";
import {
  finalizeEvent,
  generateSecretKey,
  getPublicKey,
  matchFilter,
  nip44,
  type Event,
  type Filter,
} from "nostr-tools";
import { nsecEncode } from "nostr-tools/nip19";
import { beforeEach, describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({
  events: [] as Event[],
  sk: null as unknown as Uint8Array,
  subs: new Set<{ filters: Filter[]; onEvent(e: Event): void }>(),
}));
/** One relay for everyone, and whoever is signed in signs. */
vi.mock("../sharing", () => {
  const key = (p: string) => nip44.v2.utils.getConversationKey(world.sk, p);
  return {
    signer: {
      getPublicKey: async () => getPublicKey(world.sk),
      signEvent: async (e: Parameters<typeof finalizeEvent>[0]) => finalizeEvent(e, world.sk),
      nip44Encrypt: async (p: string, t: string) => nip44.v2.encrypt(t, key(p)),
      nip44Decrypt: async (p: string, t: string) => nip44.v2.decrypt(t, key(p)),
    },
    teamRelays: {
      signInAs: () => {},
      querySync: async (_: string[], f: Filter) => {
        if (f.since! < 0) throw new Error("ERROR: bad req: error parsing since");
        return world.events
          .filter((e) => matchFilter(f, e))
          .sort((a, b) => b.created_at - a.created_at)
          .slice(0, f.limit);
      },
      publish: async (_: string[], e: Event) => {
        world.events.push(e);
        for (const s of world.subs) if (s.filters.some((f) => matchFilter(f, e))) s.onEvent(e);
      },
      subscribe: (_: string[], filters: Filter[], o: { onEvent(e: Event): void }) => {
        const sub = { filters, onEvent: o.onEvent };
        world.subs.add(sub);
        return { unsub: () => world.subs.delete(sub) };
      },
    },
    coordinateOf: (b: KanbanBoard) => `32301:${b.pubkey}:${b.id}`,
    peopleOn: (b: KanbanBoard) =>
      [b.pubkey, ...b.admins, ...b.participants].map((pubkey) => ({ pubkey })),
  };
});
vi.mock("../orgs", async () => {
  const { movedFrom, movedMark } = await import("@formstr/concord/board");
  return {
    movedTo: (orgs: Org[], coordinate: string, key: string) =>
      orgs.flatMap((org) =>
        org
          .projects()
          .filter((p) => movedFrom(p) === movedMark(coordinate, key))
          .map((p) => ({ org, id: p.id })),
      )[0],
  };
});

import { openMessages, sayRenewed, toMessage, type ChatMessage } from "./messages";
import { roomPath, roomsFor, type Room } from "./rooms";

const person = () => {
  const sk = generateSecretKey();
  return { sk, pubkey: getPublicKey(sk), signer: new LocalSigner(sk) };
};
const nsec = () => nsecEncode(generateSecretKey());
type Person = ReturnType<typeof person>;
const board = (owner: Person, others: Person[], keys: string[], lastChange = 1): KanbanBoard =>
  ({
    ...{ id: "launch", pubkey: owner.pubkey, title: "Launch", admins: [] },
    participants: others.map((p) => p.pubkey),
    viewKey: keys.at(-1),
    team: { firstKey: keys[0], keys, hasCurrentKey: true, lastChange, computers: [] },
  }) as unknown as KanbanBoard;

const quiet = { onChange: () => {}, onNew: () => {}, onRenewed: () => {} };
/** Everything someone does here is signed by them. */
const as = <T>({ sk }: Person, work: () => Promise<T>) => {
  world.sk = sk;
  return work();
};
async function chatting(who: Person, rooms: Room[], listener = {}) {
  const chat = openMessages(who.pubkey, { ...quiet, ...listener });
  await chat.keep(rooms);
  return chat;
}
const texts = (messages: ChatMessage[]) => messages.map((m) => m.text);
let id = 0;
const nextId = () => `${++id}`;

beforeEach(() => {
  world.events = [];
  world.subs.clear();
});

describe("a shared project's chat", () => {
  const [ann, bob, eve] = [person(), person(), person()];
  const key = `32301:${ann.pubkey}:launch`;

  it("is the same for everyone with the project's key, and nobody else", async () => {
    const first = nsec();
    const rooms = roomsFor([board(ann, [bob], [first])], []);
    const heard: string[] = [];
    const a = await chatting(ann, rooms);
    await as(ann, () => a.send(key, "before he looked", nextId()));
    const b = await chatting(bob, rooms, {
      onNew: (_: string, m: ChatMessage) => heard.push(m.text),
    });
    await as(ann, () => a.send(key, "hello", nextId()));
    expect(texts(b.messages(key))).toEqual(["before he looked", "hello"]);
    expect(heard).toEqual(["hello"]);
    expect(JSON.stringify(world.events)).not.toContain("hello");
    const e = await chatting(eve, roomsFor([board(ann, [eve], [nsec()])], []));
    expect(e.messages(key)).toEqual([]);
  });

  it("finds the first message at the next look, if it wasn't heard of", async () => {
    const rooms = roomsFor([board(ann, [bob], [nsec()])], []);
    const b = await chatting(bob, rooms);
    world.subs.clear();
    const a = await chatting(ann, rooms);
    await as(ann, () => a.send(key, "first", nextId()));
    await b.keep(rooms);
    expect(texts(b.messages(key))).toEqual(["first"]);
  });

  it("tells about what it didn't hear of, once, and however late", async () => {
    vi.useFakeTimers({ now: 1_000_000_000, toFake: ["Date"] });
    try {
      const rooms = roomsFor([board(ann, [bob], [nsec()])], []);
      const heard: string[] = [];
      const a = await chatting(ann, rooms);
      vi.setSystemTime(1_000_010_000);
      await as(ann, () => a.send(key, "from before", nextId()));
      vi.setSystemTime(1_000_060_000);
      const b = await chatting(bob, rooms, {
        onNew: (_: string, m: ChatMessage) => heard.push(m.text),
      });
      // The relay goes quiet.
      world.subs.clear();
      vi.setSystemTime(1_000_120_000);
      await as(ann, () => a.send(key, "one", nextId()));
      vi.setSystemTime(1_000_121_000);
      await as(ann, () => a.send(key, "two", nextId()));
      vi.setSystemTime(1_000_122_000);
      await as(bob, () => b.send(key, "mine", nextId()));
      vi.setSystemTime(1_000_600_000);
      await b.catchUp();
      expect(texts(b.messages(key))).toEqual(["from before", "one", "two", "mine"]);
      // Not one by one.
      expect(heard).toEqual(["two"]);
      await b.catchUp();
      await b.keep(rooms);
      expect(heard).toEqual(["two"]);
      await as(ann, () => a.send(key, "call me", nextId()));
      vi.setSystemTime(1_000_601_000);
      await as(ann, () => a.send(key, "now", nextId()));
      vi.setSystemTime(1_000_630_000);
      await b.catchUp();
      expect(heard).toEqual(["two", "call me", "now"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows a message sent twice once, and one of a stranger with the key never", async () => {
    const rooms = roomsFor([board(ann, [bob], [nsec()])], []);
    const a = await chatting(ann, rooms);
    await as(ann, () => a.send(key, "once", "same"));
    const again = await chatting(ann, rooms);
    await as(ann, () => again.send(key, "once", "same"));
    const e = await chatting(eve, rooms);
    await as(eve, () => e.send(key, "let me in", nextId()));
    const b = await chatting(bob, rooms);
    expect(texts(b.messages(key))).toEqual(["once"]);
  });

  it("goes on under new keys after someone is taken off, who can't read or write then", async () => {
    vi.useFakeTimers({ now: 1_000_000_000, toFake: ["Date"] });
    try {
      const [old, fresh] = [nsec(), nsec()];
      const before = roomsFor([board(ann, [bob, eve], [old])], []);
      const e = await chatting(eve, before);
      await as(eve, () => e.send(key, "my last words", nextId()));
      vi.setSystemTime(1_000_060_000);
      let renewed = 0;
      const b = await chatting(bob, before, { onRenewed: () => renewed++ });
      const now = roomsFor([board(ann, [bob], [old, fresh], 1_000_060)], []);
      await sayRenewed(before[0]);
      expect(renewed).toBe(1);
      const a = await chatting(ann, now);
      vi.setSystemTime(1_000_120_000);
      await as(ann, () => a.send(key, "without her", nextId()));
      await as(eve, () => e.send(key, "still here", nextId()));
      await b.keep(now);
      expect(texts(b.messages(key))).toEqual(["my last words", "without her"]);
      expect(texts(e.messages(key))).not.toContain("without her");
    } finally {
      vi.useRealTimers();
    }
  });

  it("reads a few at first, and the rest when asked", async () => {
    vi.useFakeTimers({ now: 1_000_000_000, toFake: ["Date"] });
    try {
      const rooms = roomsFor([board(ann, [bob], [nsec()])], []);
      const a = await chatting(ann, rooms);
      for (let i = 0; i < 45; i++) {
        // Some within the same second.
        vi.setSystemTime(1_000_000_000 + i * 400);
        await as(ann, () => a.send(key, `${i}`, nextId()));
      }
      const b = await chatting(bob, rooms);
      expect(b.messages(key)).toHaveLength(30);
      expect(b.hasEarlier(key)).toBe(true);
      await b.earlier(key);
      expect(texts(b.messages(key))).toEqual(Array.from({ length: 45 }, (_, i) => `${i}`));
      expect(b.hasEarlier(key)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

// Making an organization takes a while on a busy computer.
it("notes when the sender's clock is ahead, as the time then isn't the message's own", () => {
  const stream = { channel: "c" } as Room["streams"][0];
  const sent = (at: number) =>
    toMessage(
      {
        ...{ id: "1", pubkey: "a", kind: 9, content: "hi" },
        ...{ created_at: at, tags: [["channel", "c"]] },
      },
      stream,
    )!;
  const now = Math.floor(Date.now() / 1000);
  expect(sent(now + 120).ahead).toBe((now + 120) * 1000);
  expect(sent(now + 120).at).toBeLessThanOrEqual(Date.now());
  expect(sent(now - 5)).toMatchObject({ at: (now - 5) * 1000 });
  expect(sent(now - 5).ahead).toBeUndefined();
});

describe("an organization's chats", { timeout: 20_000 }, () => {
  const net = {
    query: async (f: Filter) => world.events.filter((e) => matchFilter(f, e)),
    publish: async (e: Event) => void world.events.push(e),
  };
  const joined = async (p: Person) =>
    Org.join((await Org.invitations(p.signer, net))[0], p.signer, net);
  const acme = async () => {
    const [owner, ann, bob, pc] = [person(), person(), person(), person()];
    const org = await Org.create("Acme", owner.signer, net, ["wss://r"]);
    const old = nsec();
    const project = await org.addProject("Website", { columns: [] });
    for (const p of [ann, bob]) await org.invite(p.pubkey);
    const annOrg = await joined(ann);
    const bobOrg = await joined(bob);
    await bobOrg.inviteComputer(pc.pubkey, "laptop");
    await joined(pc);
    for (const o of [org, annOrg, bobOrg]) await o.sync();
    return { org, owner, ann, bob, annOrg, bobOrg, project, old };
  };

  it("are one for each project and one for everyone, with its people but not their computers", async () => {
    const { org, owner, ann, bob, bobOrg, project } = await acme();
    const rooms = roomsFor([], [bobOrg]);
    const work = rooms.find((r) => r.key === `32301:${owner.pubkey}:${project.id}`)!;
    const everyone = rooms.find((r) => r.key.startsWith(`org:${org.id}:`))!;
    expect(rooms).toHaveLength(2);
    expect(everyone.name).toBe("Acme");
    for (const r of rooms) expect([...r.people].sort()).toEqual([ann.pubkey, bob.pubkey].sort());
    expect(roomPath(work, [])).toBe(`/projects/org/${org.id}/${project.id}?tab=chat`);
    expect(roomPath(everyone, [])).toMatch(`/projects/org/${org.id}/chat/`);
    expect(roomPath(work, [{ id: "p1", shared: { coordinate: work.key } }])).toBe(
      "/projects/p1?tab=chat",
    );
  });

  it("are read by the organization's own package too, so other Concord apps can", async () => {
    const { ann, annOrg, bobOrg, project } = await acme();
    const room = roomsFor([], [annOrg]).find((r) => r.key.endsWith(project.id))!;
    const a = await chatting(ann, [room]);
    await as(ann, () => a.send(room.key, "hi Bob", nextId()));
    expect(await bobOrg.messages(project.id)).toEqual([{ from: ann.pubkey, text: "hi Bob" }]);
    await bobOrg.post(project.id, "hi Ann");
    await a.keep([room]);
    expect(texts(a.messages(room.key))).toEqual(["hi Bob", "hi Ann"]);
  });

  it("go on without somebody who was removed, and keep what they wrote", async () => {
    const { org, ann, bob, annOrg, bobOrg, project } = await acme();
    const find = (o: Org) => roomsFor([], [o]).find((r) => r.key.endsWith(project.id))!;
    const b = await chatting(bob, [find(bobOrg)]);
    await as(bob, () => b.send(find(bobOrg).key, "bye", nextId()));
    await org.remove([bob.pubkey]);
    await annOrg.sync();
    const room = find(annOrg);
    const a = await chatting(ann, [room]);
    await as(ann, () => a.send(room.key, "just us", nextId()));
    expect(texts(a.messages(room.key))).toEqual(["bye", "just us"]);
    expect(texts(b.messages(room.key))).toEqual(["bye"]);
  });

  it("include what was written before the project moved in, for who was on it", async () => {
    const { org, ann, bob, annOrg, bobOrg, project } = await acme();
    const { movedMark } = await import("@formstr/concord/board");
    const first = nsec();
    const shared = board(ann, [bob], [first]);
    const [before] = roomsFor([shared], []);
    const a = await chatting(ann, [before]);
    await as(ann, () => a.send(before.key, "long ago", nextId()));
    await org.changeProject(project.id, { from: movedMark(before.key, first) });
    for (const o of [annOrg, bobOrg]) await o.sync();
    const rooms = roomsFor([shared], [bobOrg]);
    expect(rooms.map((r) => r.key)).not.toContain(before.key);
    const room = rooms.find((r) => r.key.endsWith(project.id))!;
    const b = await chatting(bob, rooms);
    expect(texts(b.messages(room.key))).toEqual(["long ago"]);
  });
});
