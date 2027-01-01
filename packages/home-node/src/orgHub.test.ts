/** An organization's project in the hub: what agents and devices are told while changes wait. */
import { mkdirSync, mkdtempSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, it } from "vitest";

import { BoardStore } from "./boards.js";
import { AgentHub, type AgentLink, type RpcMessage } from "./hub.js";
import { ProjectStore } from "./projects.js";
import { TeamBoards } from "./teamBoards.js";

const [OWNER, BEN] = ["a", "b"].map((c) => c.repeat(64));
const columns = ["todo", "doing", "review", "done"].map((id, order) => ({ id, name: id, order }));
const wait = (ms = 0) => new Promise((r) => setTimeout(r, ms));
let stop = () => {};
afterEach(() => stop());

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), "karm-org-hub-"));
  // As left by a computer that was a member itself.
  mkdirSync(join(dir, "shared", "organizations"), { recursive: true });
  writeFileSync(join(dir, "shared", "organizations", "old.json"), "{}");
  const projects = new ProjectStore(join(dir, "projects.json"), () => [BEN]);
  const boards = new BoardStore(join(dir, "boards"));
  const { id } = projects.linkShared(
    { name: "Website", account: { pubkey: BEN, name: "Ben" } },
    { coordinate: `32301:${OWNER}:${"0".repeat(32)}`, key: "", org: "f".repeat(64) },
  ).project;
  const got: RpcMessage[] = [];
  const start = (): AgentLink => {
    let toHub: (m: RpcMessage) => void = () => {};
    return {
      pid: 1,
      send(m) {
        got.push(m);
        const result =
          m.method === "initialize"
            ? { agentCapabilities: { mcpCapabilities: { http: true } } }
            : m.method === "session/new"
              ? { sessionId: "s1" }
              : {};
        queueMicrotask(() => toHub({ jsonrpc: "2.0", id: m.id, result }));
      },
      onMessage: (h) => (toHub = h),
      onExit() {},
      stop() {},
    };
  };
  const hub = new AgentHub({
    projects,
    boards,
    agents: () => [{ id: "claude", name: "Claude", start }],
    workFolder: () => dir,
    mcpUrl: "http://127.0.0.1:1/mcp",
    waitingMs: 60,
    team: (changed, askApp) =>
      new TeamBoards({
        dir: join(dir, "shared"),
        projects,
        boards,
        relays: ["ws://127.0.0.1:1"],
        changed,
        askApp,
      }),
  });
  stop = () => hub.team?.stop();
  const inbox: RpcMessage[] = [];
  const app = hub.attach({ id: "Phone", name: "Phone", send: (m) => inbox.push(m), close() {} });
  await wait();
  let n = 0;
  const ask = async (method: string, params: object) => {
    const mine = `t${++n}`;
    app.receive({ jsonrpc: "2.0", id: mine, method, params });
    await wait(5);
    const answer = inbox.find((m) => m.id === mine && !m.method)!;
    if (answer.error) throw new Error(answer.error.message);
    return answer.result;
  };
  const bring = (more = {}) =>
    ask("_karm/share/bring", {
      projectId: id,
      account: BEN,
      board: { columns, admins: [], participants: [BEN] },
      cards: [],
      comments: [],
      ...more,
    });
  await ask("session/new", { cwd: "." });
  const token = got
    .filter((m) => m.method === "session/new")
    .at(-1)!
    .params.mcpServers[0].headers[0].value.replace("Bearer ", "");
  await ask("_karm/projects/keep", {
    id,
    conversation: { sessionId: "s1", title: "Work", cwd: dir, agent: "claude" },
  });
  const tool = async (name: string, args: object) => {
    const params = { name, arguments: args };
    const res = await hub.mcp(token, { jsonrpc: "2.0", id: 1, method: "tools/call", params });
    return (res as { result: { content: { text: string }[] } }).result.content[0].text;
  };
  const notes = () => inbox.filter((m) => m.method === "_karm/notification").map((m) => m.params);
  const cleared = () => inbox.filter((m) => m.method === "_karm/notification_cleared").length;
  return { dir, bring, tool, notes, cleared, inbox, app, hub, id, ask, boards, projects };
}

it("tells the agent that its changes wait, and once what the person said no to", async () => {
  const t = await setup();
  expect(await t.tool("add_card", { title: "Extra" })).toMatch(/once the person allows it/);
  const { requests } = await t.bring();
  expect(requests).toMatchObject([{ kind: "create", draft: { title: "Extra" } }]);
  await t.bring({ denied: [requests[0].id] });
  expect(await t.tool("list_cards", {})).toMatch(/said no to this.*\n- adding the card "Extra"/s);
  expect(await t.tool("list_cards", {})).not.toMatch(/said no/);
});

it("notifies the person once when changes wait, and takes it back when they're answered", async () => {
  const t = await setup();
  await t.tool("add_card", { title: "One" });
  await t.tool("add_card", { title: "Two" });
  const { requests } = await t.bring();
  expect(t.notes()).toEqual([]);
  await wait(120);
  expect(t.notes()).toMatchObject([{ title: "An agent's changes wait for your OK" }]);
  // What it's about isn't said there: it's shown in Karm.
  expect(JSON.stringify(t.notes())).not.toMatch(/One|Two/);
  await t.bring({ denied: requests.map((r: { id: string }) => r.id) });
  await wait(20);
  expect(t.cleared()).toBe(1);
  await wait(100);
  expect(t.notes()).toHaveLength(1);
});

it("asks the app to bring the board up to date, and says when it can't", async () => {
  const t = await setup();
  const refresh = t.hub.team!.request("_karm/share/refresh", { projectId: t.id });
  await wait(5);
  const asked = t.inbox.find((m) => m.method === "_karm/org/sync")!;
  expect(asked.params).toEqual({ projectId: t.id });
  t.app.receive({
    jsonrpc: "2.0",
    id: asked.id,
    error: { code: -32000, message: "Unlock Karm, or sign in." },
  });
  await expect(refresh).rejects.toThrow("Unlock Karm");
});

it("throws away the keys from when this computer was a member", async () => {
  const t = await setup();
  expect(existsSync(join(t.dir, "shared", "organizations"))).toBe(false);
});

it("keeps no notification about a request to the bot once it's answered", async () => {
  const t = await setup();
  const at = Math.floor(Date.now() / 1000);
  await t.tool("add_card", { title: "Plan" });
  const [card] = t.boards.get(t.id).cards;
  t.projects.setShared(t.id, { ...t.projects.find(t.id).shared!, bot: true });
  const [bot, asha] = ["c", "d"].map((c) => c.repeat(64));
  const comment = { id: "1", cardId: card.id, pubkey: asha, content: "Go", createdAt: at };
  const before = t.inbox.length;
  t.hub.team!.onBotRead!(t.id, {
    ...{ bot, person: BEN, board: { admins: [], participants: [BEN, asha] } },
    comments: [{ ...comment, mentions: [bot], rawTags: [] }],
  } as never);
  // An open app has the question before the notification, so it needn't show both.
  const sent = t.inbox.slice(before).map((m) => m.method);
  expect(sent.indexOf("_karm/bot/asks")).toBeLessThan(sent.indexOf("_karm/notification"));
  expect(sent).toContain("_karm/bot/asks");
  const kept = async () =>
    (await t.ask("_karm/notifications/list", {})).notifications.filter((n: { title: string }) =>
      n.title.includes("asks your bot"),
    );
  expect(await kept()).toHaveLength(1);
  const { asks } = await t.ask("_karm/bot/list", {});
  await t.ask("_karm/bot/answer", { id: asks[0].id, answer: "deny", account: BEN });
  expect(await kept()).toEqual([]);
  expect(t.cleared()).toBeGreaterThan(0);
});
