import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { BoardStore, type Card } from "./boards";
import { AgentHub, type AgentLink, type RpcMessage } from "./hub";
import { ProjectStore } from "./projects";

const tick = () => new Promise((r) => setTimeout(r, 5));

/** An agent that starts conversations and waits for the test to finish its turns. */
function setup(http = true) {
  const dir = mkdtempSync(join(tmpdir(), "karm-work-"));
  const received: RpcMessage[] = [];
  let toHub: (m: RpcMessage) => void = () => {};
  let exit: () => void = () => {};
  let n = 0;
  const start = (): AgentLink => ({
    pid: 1,
    onMessage: (h) => (toHub = h),
    onExit: (h) => (exit = h),
    stop() {},
    send(m) {
      received.push(m);
      const result =
        m.method === "initialize"
          ? { agentCapabilities: { mcpCapabilities: { http } } }
          : m.method === "session/new"
            ? { sessionId: `s${++n}` }
            : m.method === "session/load" || m.method === "session/close"
              ? {}
              : null;
      if (result) queueMicrotask(() => toHub({ jsonrpc: "2.0", id: m.id, result }));
    },
  });
  const projects = new ProjectStore(join(dir, "projects.json"));
  const hub = new AgentHub({
    agents: () => [{ id: "claude", name: "Claude", start }],
    workFolder: () => "/work",
    projects,
    boards: new BoardStore(join(dir, "boards")),
    mcpUrl: "http://127.0.0.1:1/mcp",
  });
  const inbox: RpcMessage[] = [];
  const conn = hub.attach({
    id: "phone",
    name: "Phone",
    send: (m) => inbox.push(m),
    close() {},
  });
  let id = 0;
  const request = async (method: string, params: object = {}) => {
    const mine = `r${++id}`;
    conn.receive({ jsonrpc: "2.0", id: mine, method, params });
    await tick();
    return inbox.find((m) => m.id === mine && !m.method);
  };
  const project = projects.save({ name: "Launch", goal: "Ship it", folder: dir });
  const p = { projectId: project.id };
  const sent = (method: string) => received.filter((m) => m.method === method);
  return {
    dir,
    hub,
    inbox,
    p,
    projects,
    request,
    sent,
    crash: () => exit(),
    say: (m: RpcMessage) => toHub(m),
    card: async () => ((await request("_karm/board/get", p))?.result.cards as Card[])[0],
    addCard: async () =>
      (await request("_karm/board/add", { ...p, title: "Write the plan" }))?.result.card as Card,
    /** The agent finishes the latest message. */
    finish: async (answer: Partial<RpcMessage> = { result: { stopReason: "end_turn" } }) => {
      toHub({ jsonrpc: "2.0", id: sent("session/prompt").at(-1)!.id, ...answer });
      await tick();
    },
    token: (method = "session/new"): string =>
      sent(method).at(-1)!.params.mcpServers[0].headers[0].value.replace("Bearer ", ""),
  };
}

const call = (name: string, args: object) => ({
  jsonrpc: "2.0",
  id: 1,
  method: "tools/call",
  params: { name, arguments: args },
});

const said = (answer: any) => answer.result as { content: [{ text: string }]; isError: boolean };

describe("cards worked on by agents", () => {
  it("starts a conversation in the project's folder, and waits for the person when it's over", async () => {
    const t = setup();
    const card = await t.addCard();
    const res = await t.request("_karm/board/give", { ...t.p, cardId: card.id, agent: "claude" });
    expect(res?.result.card).toMatchObject({ column: "doing", agent: "claude", sessionId: "s1" });
    expect(t.sent("session/new")[0].params.cwd).toBe(t.dir);
    const prompt = t.sent("session/prompt")[0].params.prompt;
    expect(prompt[0].text).toBe("Write the plan");
    expect(prompt[1].text).toMatch(/^<karm-project>[\s\S]*Ship it/);
    expect(t.hub.live()).toMatchObject([{ sessionId: "s1", busy: true }]);

    const twice = await t.request("_karm/board/give", { ...t.p, cardId: card.id });
    expect(twice?.error?.message).toMatch(/already working/);

    await t.finish();
    const after = await t.card();
    expect(after.column).toBe("review");
    expect(after.comments).toMatchObject([{ by: "karm" }]);
    expect(t.inbox.filter((m) => m.method === "_karm/board").at(-1)?.params.cards.review).toBe(1);
  });

  it("starts only one conversation for two quick taps", async () => {
    const t = setup();
    const card = await t.addCard();
    const both = await Promise.all([
      t.request("_karm/board/give", { ...t.p, cardId: card.id }),
      t.request("_karm/board/give", { ...t.p, cardId: card.id }),
    ]);
    expect(both.filter((r) => r?.error)).toHaveLength(1);
    expect(t.sent("session/new")).toHaveLength(1);
  });

  it("lets the agent use this board, but not finish a card", async () => {
    const t = setup();
    const card = await t.addCard();
    await t.request("_karm/board/give", { ...t.p, cardId: card.id });
    const use = (name: string, args: object) => said(t.hub.mcp(t.token(), call(name, args)));
    writeFileSync(join(t.dir, "notes.md"), "x");

    expect(use("list_cards", {}).content[0].text).toContain(card.id);
    expect(use("comment_on_card", { card_id: card.id, text: "Wrote it." }).isError).toBe(false);
    expect(use("link_to_card", { card_id: card.id, target: "notes.md" }).isError).toBe(false);
    expect(use("link_to_card", { card_id: card.id, target: "javascript:alert(1)" }).isError).toBe(
      true,
    );
    expect(use("link_to_card", { card_id: card.id, target: "/etc/hosts" }).isError).toBe(true);
    expect(use("move_card", { card_id: card.id, column: "done" }).isError).toBe(true);
    expect(use("move_card", { card_id: card.id, column: "review" }).isError).toBe(false);
    await t.finish();
    const after = await t.card();
    expect(after.column).toBe("review");
    // Its own comment is the report; Karm adds nothing.
    expect(after.comments.map((c) => c.name)).toEqual(["Claude"]);
    expect(after.links).toMatchObject([{ kind: "doc", target: "notes.md", title: "notes" }]);

    await t.request("_karm/board/move", { ...t.p, cardId: card.id, column: "done" });
    expect(use("move_card", { card_id: card.id, column: "doing" }).isError).toBe(true);
    expect(t.hub.mcp("made-up", call("list_cards", {}))).toBeUndefined();
  });

  it("sends changes back to the same conversation, reopening it if needed", async () => {
    const t = setup();
    const card = await t.addCard();
    await t.request("_karm/board/give", { ...t.p, cardId: card.id });
    await t.finish();
    const token = t.token();
    t.crash(); // the agent closed; its conversation has to be opened again
    const res = await t.request("_karm/board/reply", {
      ...t.p,
      cardId: card.id,
      text: "Shorter, please",
    });
    expect(res?.result.card).toMatchObject({ column: "doing", sessionId: "s1" });
    expect(t.sent("session/load")[0].params.sessionId).toBe("s1");
    expect(t.token("session/load")).toBe(token);
    expect(t.sent("session/prompt").at(-1)!.params.prompt[0].text).toBe("Shorter, please");
    await t.finish();
    expect((await t.card()).column).toBe("review");
  });

  it("says so when the agent stops, and leaves the card in Doing", async () => {
    const t = setup();
    const card = await t.addCard();
    await t.request("_karm/board/give", { ...t.p, cardId: card.id });
    t.crash();
    await tick();
    const after = await t.card();
    expect(after.column).toBe("doing");
    expect(after.comments.at(-1)?.text).toMatch(/stopped/);
    expect(t.hub.live()).toEqual([]);
  });

  it("gives your own project conversations the board, and allows only its tools unasked", async () => {
    const t = setup();
    await t.request("session/new", { cwd: ".", _meta: { karm: { project: t.p.projectId } } });
    expect(t.sent("session/new")[0].params.mcpServers).toHaveLength(1);
    const options = [{ kind: "allow_once", optionId: "allow" }];
    const ask = (id: number, toolCall: object, sessionId = "s1") =>
      t.say({
        jsonrpc: "2.0",
        id,
        method: "session/request_permission",
        params: { sessionId, toolCall, options },
      });
    const asked = () => t.inbox.filter((m) => m.method === "session/request_permission").length;
    ask(1, { title: "mcp__karm__move_card", kind: "other" });
    expect(asked()).toBe(0);
    ask(2, { title: "mcp__karm__move_card", kind: "execute" }); // a shell command with that text
    ask(3, { title: "mcp__other__move_card", kind: "other" });
    expect(asked()).toBe(2);

    await t.request("session/new", { cwd: "." });
    expect(t.sent("session/new")[1].params.mcpServers ?? []).toHaveLength(0);
  });

  it("works without the tools for agents that can't use them", async () => {
    const t = setup(false);
    const card = await t.addCard();
    await t.request("_karm/board/give", { ...t.p, cardId: card.id });
    expect(t.sent("session/new")[0].params.mcpServers).toEqual([]);
    await t.finish();
    expect((await t.card()).column).toBe("review");
  });

  it("forgets a deleted project's board, and its token opens nothing", async () => {
    const t = setup();
    const card = await t.addCard();
    await t.request("_karm/board/give", { ...t.p, cardId: card.id });
    const token = t.token();
    await t.request("_karm/projects/delete", { id: t.p.projectId });
    expect(t.hub.mcp(token, call("list_cards", {}))).toBeUndefined();
    await t.finish(); // and the agent finishing harms nothing
    expect((await t.request("_karm/board/get", t.p))?.error).toBeTruthy();
  });

  it("makes a folder with a folderless project's first doc", async () => {
    const t = setup();
    const home = process.env.HOME;
    process.env.HOME = t.dir;
    try {
      const { id } = t.projects.save({ name: "Taxes 2026" });
      expect((await t.request("_karm/docs/list", { projectId: id }))?.result.docs).toEqual([]);
      const made = await t.request("_karm/docs/create", { projectId: id, title: "Receipts" });
      expect(made?.result).toMatchObject({ path: "Receipts.md", text: "# Receipts\n\n" });
      expect(t.projects.find(id).folderLabel).toBe("~/Karm/Taxes-2026");
      expect(t.inbox.some((m) => m.method === "_karm/projects")).toBe(true);
    } finally {
      process.env.HOME = home;
    }
  });
});
