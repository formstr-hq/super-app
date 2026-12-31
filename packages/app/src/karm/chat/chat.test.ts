import type { KanbanBoard } from "@formstr/kanban-team";
import { describe, expect, it, vi } from "vitest";

import { inOrder, toMessage } from "./concord";
import { aboutRoom, everyoneKey, roomIn, roomName, roomPath, roomsFor } from "./rooms";

const key = (n: number) => n.toString(16).padStart(64, "0");
const board = (id: string, owner: string, participants: string[], admins: string[] = []) =>
  ({ id, pubkey: owner, title: id, admins, participants }) as unknown as KanbanBoard;

describe("the chats there should be", () => {
  const [me, bob, cat, dan] = [1, 2, 3, 4].map(key);
  const rooms = roomsFor(
    [board("a", me, [bob], [cat]), board("b", me, [bob]), board("c", dan, [me])],
    me,
  );
  const people = (k: string) => rooms.find((r) => r.key === k)?.people;
  it("is one per project, with exactly who is on it", () => {
    expect(people(`32301:${me}:a`)).toEqual([me, cat, bob]);
    expect(people(`32301:${dan}:c`)).toEqual([dan, me]);
  });
  it("has everyone on your own projects once, and doesn't guess who is on someone else's", () => {
    expect(people(everyoneKey(me))).toEqual([me, cat, bob]);
    expect(people(everyoneKey(dan))).toEqual([]);
  });
});

describe("which project a chat is for", () => {
  const project = `32301:${key(1)}:a-b:c`;
  it("is read back from what the chat says about itself", () => {
    expect(roomIn(aboutRoom(project), key(1))).toBe(project);
    expect(roomIn(aboutRoom(everyoneKey(key(1))), key(1))).toBe(everyoneKey(key(1)));
  });
  it("only counts from the project's owner", () => {
    expect(roomIn(aboutRoom(project), key(2))).toBeNull();
    expect(roomIn(aboutRoom(everyoneKey(key(1))), key(2))).toBeNull();
    expect(roomIn("Our friends", key(1))).toBeNull();
    expect(roomIn(undefined, key(1))).toBeNull();
  });
  it("opens the project on this computer, or else the shared one", () => {
    const here = [{ id: "p1", shared: { coordinate: project } }];
    expect(roomPath(project, here)).toBe("/projects/p1?tab=chat");
    expect(roomPath(project, [])).toBe("/projects/shared/a-b:c?tab=chat");
  });
  it("has a name that fits, without cutting a character in two", () => {
    expect(roomName("🚀".repeat(20))).toBe("🚀".repeat(16));
    expect(roomName("  ")).toBe("Project");
  });
});

describe("a Concord message in Karm", () => {
  const rumor = { id: "a", pubkey: key(1), kind: 9, content: "old", tags: [] as string[][] };
  it("shows the edited text, and never a time in the future", () => {
    vi.useFakeTimers({ now: 1_000_000 });
    expect(toMessage({ rumor: { ...rumor, created_at: 5_000 }, content: "new" })).toEqual({
      ...{ id: "a", from: key(1), at: 1_000, text: "new" },
    });
    vi.useRealTimers();
  });
  it("puts them in order below a second, and shows one that was sent twice once", () => {
    const sent = (id: string, ms: string, content: string, own?: string) => ({
      content,
      rumor: {
        ...{ ...rumor, id, created_at: 1 },
        tags: [["ms", ms], ...(own ? [["karm", own]] : [])],
      },
    });
    const all = [sent("c", "9", "last"), sent("b", "300", "x", "1"), sent("a", "20", "x", "1")];
    expect(inOrder(all).map((m) => m.text)).toEqual(["last", "x"]);
  });
  it("says when there is a file it can't show", () => {
    const withFile = { ...rumor, created_at: 1, tags: [["imeta", "url https://x.y/z"]] };
    expect(toMessage({ rumor: withFile, content: "look" }).text).toMatch(/^look\nSent a file/);
  });
});
