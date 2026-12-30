import { describe, expect, it } from "vitest";

import { conversationOf, conversationsIn, type ChatMessage } from "./chatStore";

const [me, ann, bob] = ["a", "b", "c"].map((c) => c.repeat(64));
const msg = (
  id: string,
  from: string,
  to: string[],
  at: number,
  subject?: string,
): ChatMessage => ({
  ...{ id, from, to, at, text: id, subject },
});
const kept = (messages: ChatMessage[], more = {}) => ({
  ...{ messages, seen: [], accepted: [], blocked: [], unread: [], synced: {}, ...more },
});

describe("conversations", () => {
  it("are the same whoever writes, and apart for a group", () => {
    expect(conversationOf({ from: me, to: [ann] }, me)).toBe(ann);
    expect(conversationOf({ from: ann, to: [me] }, me)).toBe(ann);
    expect(conversationOf({ from: bob, to: [me, ann] }, me)).toBe(`${ann},${bob}`);
    expect(conversationOf({ from: me, to: [bob, ann] }, me)).toBe(`${ann},${bob}`);
    expect(conversationOf({ from: me, to: [me] }, me)).toBe(me);
  });

  it("from strangers are requests until you accept or write back", () => {
    const first = msg("1", ann, [me], 1);
    expect(conversationsIn(kept([first]), me)[0].request).toBe(true);
    expect(conversationsIn(kept([first], { accepted: [ann] }), me)[0].request).toBe(false);
    expect(conversationsIn(kept([first, msg("2", me, [ann], 2)]), me)[0].request).toBe(false);
  });

  it("count what's new, newest first, and leave out blocked people", () => {
    const all = [
      msg("1", ann, [me], 1),
      msg("2", me, [ann], 2),
      msg("3", bob, [me], 3),
      msg("4", ann, [me], 4),
    ];
    const list = conversationsIn(kept(all, { unread: ["3", "4"] }), me);
    expect(list.map((c) => [c.id, c.unread])).toEqual([
      [ann, 1],
      [bob, 1],
    ]);
    expect(conversationsIn(kept(all, { blocked: [bob] }), me).map((c) => c.id)).toEqual([ann]);
  });

  it("use the latest name a group was given", () => {
    const all = [msg("1", me, [ann, bob], 1, "Old"), msg("2", ann, [me, bob], 2, "New")];
    expect(conversationsIn(kept([...all, msg("3", bob, [me, ann], 3)]), me)[0].name).toBe("New");
  });
});
