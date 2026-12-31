import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, it, vi } from "vitest";

import { FormstrAppChoices } from "./formstrApps";
import { AgentHub, type RpcMessage } from "./hub";

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));
type Reply = Partial<RpcMessage> | null;

/** What the app says about a call. */
const describeIt = (m: RpcMessage): Reply =>
  m.method === "_karm/apps/describe"
    ? {
        result: {
          app: "forms",
          wants: `use your Formstr Forms: ${m.params.tool}`,
          detail: JSON.stringify(m.params.arguments),
          always: m.params.tool.startsWith("list_"),
        },
      }
    : m.method === "_karm/apps/tools"
      ? { result: { text: "create_form: makes one" } }
      : { result: { text: "Done." } };

async function setup(choices = new FormstrAppChoices()) {
  let toHub: (m: RpcMessage) => void = () => {};
  const toAgent: RpcMessage[] = [];
  const drive = { list: vi.fn(async () => []), download: vi.fn(), upload: vi.fn() };
  const hub = new AgentHub({
    agents: () => [
      {
        id: "claude",
        name: "Claude Code (yours)",
        start: () => ({
          pid: 1,
          send(m) {
            toAgent.push(m);
            const answer = (result: object) =>
              queueMicrotask(() => toHub({ jsonrpc: "2.0", id: m.id, result }));
            if (m.method === "initialize")
              answer({ agentCapabilities: { mcpCapabilities: { http: true } } });
            if (m.method === "session/new") answer({ sessionId: "s1" });
          },
          onMessage: (h) => (toHub = h),
          onExit() {},
          stop() {},
        }),
      },
    ],
    workFolder: () => tmpdir(),
    mcpUrl: "http://127.0.0.1:1/mcp",
    apps: choices,
    drive,
  });
  const attach = (id: string, does: (m: RpcMessage) => Reply = describeIt) => {
    const inbox: RpcMessage[] = [];
    const conn = hub.attach({
      id,
      name: id,
      peer: id,
      send(m) {
        inbox.push(m);
        const answer = m.method?.startsWith("_karm/apps/") && does(m);
        if (answer) queueMicrotask(() => conn.receive({ jsonrpc: "2.0", id: m.id, ...answer }));
      },
      close() {},
    });
    const asks = () => inbox.filter((m) => m.method === "session/request_permission");
    return {
      ...conn,
      inbox,
      asks,
      ran: () => inbox.filter((m) => m.method === "_karm/apps/run").map((m) => m.params),
      answer: (optionId: string) =>
        conn.receive({
          jsonrpc: "2.0",
          id: asks().at(-1)!.id,
          result: { outcome: { outcome: "selected", optionId } },
        }),
    };
  };
  const phone = attach("Phone");
  const open = { cwd: ".", mcpServers: [] };
  phone.receive({ jsonrpc: "2.0", id: 1, method: "session/new", params: open });
  await tick();
  const token = toAgent
    .find((m) => m.method === "session/new")!
    .params.mcpServers[0].headers[0].value.replace("Bearer ", "") as string;
  const say = async (method: string, params: object = {}) =>
    (await hub.mcp(token, { jsonrpc: "2.0", id: 9, method, params })) as RpcMessage;
  const call = async (name: string, args: object = {}) => {
    const { result } = await say("tools/call", { name, arguments: args });
    return { text: result.content[0].text as string, failed: !!result.isError };
  };
  const use = (tool: string, args: object = {}) =>
    call("use_formstr_app", { tool, arguments: args });
  return { hub, phone, attach, say, call, use, drive };
}

it("runs nothing before a yes, then exactly that call on the device that said it", async () => {
  const t = await setup();
  const other = t.attach("Laptop");
  const answer = t.use("create_form", { name: "Lunch" });
  await tick();
  expect(t.phone.ran()).toEqual([]);
  expect(t.phone.asks()[0].params).toMatchObject({
    toolCall: { title: "Claude Code wants to use your Formstr Forms: create_form" },
    _meta: { karm: { app: { tool: "create_form", arguments: { name: "Lunch" } } } },
  });
  // Making something is asked about each time.
  expect(t.phone.asks()[0].params.options.map((o: { optionId: string }) => o.optionId)).toEqual([
    "once",
    "no",
  ]);
  t.phone.answer("once");
  expect(await answer).toEqual({ text: "Done.", failed: false });
  expect(t.phone.ran()).toEqual([
    { sessionId: "s1", tool: "create_form", arguments: { name: "Lunch" } },
  ]);
  expect(other.ran()).toEqual([]);

  const again = t.use("create_form", { name: "Lunch" });
  await tick();
  t.phone.answer("no");
  expect(await again).toMatchObject({ failed: true, text: expect.stringMatching(/said no/) });
  expect(t.phone.ran()).toHaveLength(1);
});

it("remembers “always here” for looking, until that device doesn't", async () => {
  const t = await setup();
  const first = t.use("list_forms");
  await tick();
  t.phone.answer("always");
  await first;
  expect(await t.use("list_forms")).toEqual({ text: "Done.", failed: false });
  expect(t.phone.asks()).toHaveLength(1);
  void t.use("create_form");
  await tick();
  expect(t.phone.asks()).toHaveLength(2);
  t.phone.detach();
  const back = t.attach("Phone", (m) =>
    m.method === "_karm/apps/run"
      ? { error: { code: -32000, message: "Not allowed here." } }
      : describeIt(m),
  );
  back.receive({
    ...{ jsonrpc: "2.0", id: 2, method: "session/load" },
    params: { sessionId: "s1", cwd: ".", mcpServers: [] },
  });
  void t.use("list_forms");
  await tick(20);
  expect(t.hub.live()[0].waiting).toBe(true);
});

it("offers and asks nothing for an app that's off, also Drive", async () => {
  const dir = mkdtempSync(join(tmpdir(), "karm-apps-"));
  const file = join(dir, "formstr-apps.json");
  const t = await setup(new FormstrAppChoices(file));
  const save = (app: unknown, on: unknown) =>
    t.phone.receive({ jsonrpc: "2.0", id: 5, method: "_karm/apps/save", params: { app, on } });
  save("forms", false);
  save("drive", false);
  expect(t.phone.inbox.at(-1)!.result.apps).toEqual({
    ...{ forms: false, calendar: true, pages: true, polls: true, drive: false },
  });
  for (const answer of [
    await t.use("create_form"),
    await t.call("list_formstr_tools", { app: "forms" }),
    await t.call("list_drive_files"),
  ])
    expect(answer).toMatchObject({ failed: true, text: expect.stringMatching(/turned off/) });
  expect(t.phone.asks()).toEqual([]);
  expect(new FormstrAppChoices(file).isOn("forms")).toBe(false);
  save("mail", false);
  expect(t.phone.inbox.at(-1)!.error).toBeTruthy();
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ off: ["forms", "drive"] });
  // Never on by accident.
  writeFileSync(file, "{}");
  expect(() => new FormstrAppChoices(file)).toThrow("doesn't say");
});

it("doesn't run what was turned off while it was asking", async () => {
  const choices = new FormstrAppChoices();
  const t = await setup(choices);
  const answer = t.use("create_form");
  await tick();
  choices.request("_karm/apps/save", { app: "forms", on: false });
  t.phone.answer("once");
  expect(await answer).toMatchObject({ failed: true, text: expect.stringMatching(/turned off/) });
  expect(t.phone.ran()).toEqual([]);
});

it("asks another device when one is too old, and says so when all are", async () => {
  const t = await setup();
  const old = () => ({ error: { code: -32601, message: "Method not found" } });
  t.attach("Old", old);
  expect(await t.call("list_formstr_tools", { app: "forms" })).toEqual({
    ...{ text: "create_form: makes one", failed: false },
  });
  t.phone.detach();
  expect((await t.use("create_form")).text).toMatch(/update it/);
});

it("says that the app has to be open", async () => {
  const t = await setup();
  t.phone.detach();
  expect((await t.use("create_form")).text).toMatch(/Ask the person to open it/);
});

it("offers its two tools, and says how to call them", async () => {
  const t = await setup();
  const names = (await t.say("tools/list")).result.tools.map((x: { name: string }) => x.name);
  expect(names).toEqual(expect.arrayContaining(["list_formstr_tools", "use_formstr_app"]));
  expect(await t.call("list_formstr_tools", { app: "drive" })).toMatchObject({ failed: true });
  expect(await t.call("use_formstr_app", { tool: "create_form", arguments: [] })).toMatchObject({
    failed: true,
  });
});
