import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { useAuthStore } from "../../stores";
import { callText, meetLink } from "../meet/room";

const { me, ann, room, world } = vi.hoisted(() => ({
  me: "a".repeat(64),
  ann: "b".repeat(64),
  room: { key: "launch", name: "Launch", path: "/", people: [] as string[], streams: [] },
  /** What's on the relays, by when its sender says it was. */
  world: { sent: [] as { id: string; from: string; at: number; text: string }[] },
}));
vi.mock("../../lib/profileCache", () => ({ useProfileName: () => "Ann" }));
vi.mock("../orgs", () => ({
  loadOrgs: async () => {},
  useOrgsStore: { getState: () => ({ account: null, orgs: [], loaded: true }) },
}));
vi.mock("../sharing", () => ({
  mySharedProjects: async () => ({ boards: [], missed: false }),
  coordinateOf: () => "launch",
}));
vi.mock("./rooms", () => ({ roomsFor: () => [{ ...room, people: [me, ann] }] }));
let changed = () => {};
vi.mock("./messages", () => ({
  openMessages: (_: string, listener: { onChange(): void }) => {
    changed = listener.onChange;
    // As messages.ts does: a time is never later than when it came.
    const came = new Map<string, object>();
    const messages = () =>
      world.sent.map((m) => {
        const now = Date.now();
        const known = came.get(m.id) ?? {
          ...m,
          ...(m.at > now && { at: now, ahead: m.at }),
        };
        came.set(m.id, known);
        return known;
      });
    return {
      ...{ messages, keep: async () => listener.onChange(), close: () => {} },
      ...{ isRead: () => true, hasEarlier: () => false },
    };
  },
}));

import { useChatStore } from "./chatStore";
import { ProjectChat } from "./ProjectChat";

const secret = "0123456789abcdef";
const say = (text: string, { from = ann, ahead = 0 } = {}) =>
  act(async () => {
    world.sent.push({ id: `m${world.sent.length}`, from, at: Date.now() + ahead, text });
    changed();
  });
const Where = () => {
  const { pathname, hash } = useLocation();
  return <output>{pathname + hash}</output>;
};
const open = async () => {
  await act(() => useChatStore.getState().look());
  render(
    <MemoryRouter>
      <ProjectChat room="launch" />
      <Where />
    </MemoryRouter>,
  );
  await act(async () => {});
};
const unread = () => useChatStore.getState().chats[0].unread;
const focus = (here: boolean) =>
  act(async () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(here);
    window.dispatchEvent(new Event(here ? "focus" : "blur"));
  });

beforeEach(async () => {
  localStorage.clear();
  world.sent = [];
  useAuthStore.setState({ pubkey: me, locked: false });
  await focus(true);
});
afterEach(() => {
  cleanup();
  useChatStore.getState().stop();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("shows what's written with a meeting link, and only a button for a call", async () => {
  await open();
  await say(`Moved to Friday 3pm, bring the budget: ${meetLink(secret)}`);
  screen.getByText(/Moved to Friday 3pm, bring the budget/);
  fireEvent.click(screen.getByRole("button", { name: "Join the call" }));
  screen.getByText(`/meet#${secret}`);
  await say(callText(secret));
  expect(screen.getAllByRole("button", { name: "Join the call" })).toHaveLength(2);
  expect(screen.queryByText(/Join my call/)).toBeNull();
});

it("marks messages read only while someone is looking", async () => {
  await open();
  await focus(false);
  await say("hello");
  expect(unread()).toBe(1);
  await focus(true);
  expect(unread()).toBe(0);
});

it("keeps a message read after a reload if the sender's clock is ahead", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await open();
  await say("from the future", { ahead: 120_000 });
  expect(unread()).toBe(0);
  for (const later of [30_000, 300_000]) {
    useChatStore.getState().stop();
    vi.setSystemTime(Date.now() + later);
    cleanup();
    await act(() => useChatStore.getState().look());
    expect(unread()).toBe(0);
  }
  await say("another");
  expect(unread()).toBe(1);
});

it("stays where you're reading, until you write or go down yourself", async () => {
  await open();
  await say("first");
  const log = screen.getByRole("log");
  Object.defineProperties(log, {
    scrollHeight: { value: 1000 },
    clientHeight: { value: 200 },
  });
  const scroll = (to: number) => {
    log.scrollTop = to;
    fireEvent.scroll(log);
  };
  const button = () => screen.queryByRole("button", { name: "New messages below" });
  scroll(800);
  await say("at the end");
  expect(log.scrollTop).toBe(1000);
  scroll(100);
  await say("while reading");
  expect(log.scrollTop).toBe(100);
  fireEvent.click(button()!);
  expect(log.scrollTop).toBe(1000);
  fireEvent.scroll(log);
  expect(button()).toBeNull();
  scroll(100);
  await say("mine", { from: me });
  expect(log.scrollTop).toBe(1000);
});
