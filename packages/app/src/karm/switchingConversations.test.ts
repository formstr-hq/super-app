/** What's on screen after opening another conversation and coming back. */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AcpEvents, ChatAttachment } from "../ai/acp/acpClient";

type Said = { text: string; attachments?: string[] };
type Turn = { id: string; text: string; end: () => void; fail: () => void };

/** A computer with an agent: what it replays, and the turns it hasn't finished. */
const computer = vi.hoisted(() => ({
  history: {} as Record<string, unknown[]>,
  turns: [] as unknown[],
  events: null as unknown,
  onLoad: null as null | ((sessionId: string) => Promise<void>),
}));
const history = computer.history as Record<string, Said[]>;
const turns = computer.turns as Turn[];
const events = () => computer.events as AcpEvents;

vi.mock("../ai/acp/homeNode", () => ({
  connectHomeNode: async () => ({
    closed: new Promise(() => {}),
    close: async () => {},
    check() {},
  }),
  homeNodeRelays: (r?: string[]) => r ?? [],
  getTransportRuntime: () => ({
    reachable: () => true,
    status: () => [],
    onReachable: () => () => {},
    wake() {},
  }),
}));
vi.mock("./nodeAccess", () => ({ ensureNodeAccess: async () => {}, rememberNodeAccess() {} }));
vi.mock("../ai/acp/acpClient", async (orig) => ({
  ...(await orig<object>()),
  AcpClient: class {
    agents = [{ id: "a", name: "A", default: true }];
    capabilities = { loadSession: true };
    messageIds = true;
    currentSession: string | null = null;
    constructor(_duplex: unknown, events: unknown) {
      computer.events = events;
    }
    async initialize() {}
    async newSession() {
      return { sessionId: (this.currentSession = "new"), configOptions: [] };
    }
    async loadSession(sessionId: string) {
      this.currentSession = sessionId;
      const replay = [...((computer.history[sessionId] ?? []) as Said[])];
      await computer.onLoad?.(sessionId);
      const to = computer.events as AcpEvents;
      for (const m of replay) {
        to.onUserChunk?.(m.text);
        for (const name of m.attachments ?? [])
          to.onUserAttachment?.({
            kind: "file",
            name,
            mime: "image/png",
            size: 3,
            uri: `file:///w/.karm/attachments/${name}`,
          });
        to.onMessageChunk?.("ok");
      }
      return { sessionId, configOptions: [] };
    }
    prompt(text: string, _extra: string, id: string) {
      return new Promise((resolve, reject) =>
        computer.turns.push({
          id,
          text,
          end: () => resolve("end_turn"),
          fail: () => reject(new Error("no")),
        }),
      );
    }
    async karm(method: string) {
      return method === "messages/accepted" ? { ids: [] } : {};
    }
    async listNotifications() {
      return [];
    }
    async listSessions() {
      return [];
    }
    async close() {}
  },
}));

import { useAgentStore } from "./agentStore";
import { saveHomeNode } from "./homeNodeLink";
import { changeUnsent } from "./outbox";

const store = () => useAgentStore.getState();
const settle = () => new Promise((r) => setTimeout(r, 5));
const said = () =>
  store().items.flatMap((it) => (it.kind === "user" ? [[it.text, it.unsent ?? "sent"]] : []));
const file = (id: string, name: string): ChatAttachment => ({
  id,
  name,
  mime: "image/png",
  size: 3,
  kind: "file",
  data: "YWJj",
});
const open = async (id: string) => {
  await store().openConversation(id);
  await settle();
};
const awayAndBack = async () => {
  await open("two");
  await open("one");
};
const send = async (text: string, attachments?: ChatAttachment[]) => {
  store().send(text, attachments ? { attachments } : undefined);
  await settle();
  return turns[turns.length - 1];
};
const accept = (t: Turn) => events().onAccepted?.(t.id);

beforeEach(async () => {
  store().disconnect();
  localStorage.clear();
  for (const key of Object.keys(history)) delete history[key];
  turns.length = 0;
  computer.onLoad = null;
  saveHomeNode({ npub: "npub1pc", relays: ["wss://x"], name: "PC", cwd: "." });
  await store().connect();
  events().onLive?.([]); // the computer says this first: nothing is running
  await open("one");
});

describe("opening another conversation and coming back", () => {
  it("keeps a message the computer doesn't have yet, once", async () => {
    await send("big file");
    await awayAndBack();
    expect(said()).toEqual([["big file", "waiting"]]);
  });

  it("keeps one that's confirmed while the conversation is loading", async () => {
    const t = await send("big file");
    await open("two");
    computer.onLoad = async () => {
      accept(t);
      t.end();
      await settle();
    };
    await open("one");
    expect(said()).toEqual([["big file", "sent"]]);
  });

  it("keeps one that waits for the agent's current turn", async () => {
    const first = await send("first");
    accept(first);
    history.one = [{ text: "first" }];
    accept(await send("second"));
    await awayAndBack();
    await awayAndBack();
    expect(said()).toEqual([
      ["first", "sent"],
      ["second", "sent"],
    ]);
  });

  it("doesn't take an older message with the same words for the new one", async () => {
    history.one = [{ text: "continue" }];
    await awayAndBack();
    const t = await send("continue");
    accept(t);
    await awayAndBack();
    expect(said()).toHaveLength(2);
    history.one.push({ text: "continue" });
    await awayAndBack();
    expect(said()).toHaveLength(2);
  });

  it("doesn't bring back a discarded message", async () => {
    const t = await send("delete the branch");
    changeUnsent(t.id, { ask: true });
    await awayAndBack();
    expect(said()).toEqual([["delete the branch", "ask"]]);
    store().sendWaiting(t.id, false);
    await awayAndBack();
    expect(said()).toEqual([]);
  });

  it("doesn't bring back a message that failed", async () => {
    const t = await send("hello");
    accept(t);
    t.fail();
    await settle();
    await awayAndBack();
    expect(said()).toEqual([]);
  });

  it("shows two files of the same name once, during the turn and after it", async () => {
    const t = await send("look", [file("1", "image.png"), file("2", "image.png")]);
    accept(t);
    history.one = [{ text: "look", attachments: ["image.png", "image (2).png"] }];
    await awayAndBack();
    expect(said()).toEqual([["look", "sent"]]);
    t.end();
    await awayAndBack();
    expect(said()).toEqual([["look", "sent"]]);
  });

  it("doesn't move a finished slash command to the end", async () => {
    const t = await send("/context");
    accept(t);
    t.end();
    await settle();
    history.one = [{ text: "last" }];
    await awayAndBack();
    expect(said()).toEqual([["last", "sent"]]);
  });
});
