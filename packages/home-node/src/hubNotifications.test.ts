import { describe, expect, it } from "vitest";

import { AgentHub, type AgentLink, type HubDevice, type RpcMessage } from "./hub";
import { NotificationStore } from "./notifications";

const tick = () => new Promise((r) => setTimeout(r, 0));

/** A scripted ACP agent that supports Karm's HTTP MCP server. */
function agent() {
  const got: RpcMessage[] = [];
  let toHub: (m: RpcMessage) => void = () => {};
  let n = 0;
  const starts = () => {
    const link: AgentLink = {
      pid: 1,
      send(m) {
        got.push(m);
        const result =
          m.method === "initialize"
            ? { agentCapabilities: { mcpCapabilities: { http: true } } }
            : m.method === "session/new"
              ? { sessionId: `s${++n}` }
              : m.method === "session/load" || m.method === "session/close"
                ? {}
                : null;
        if (result) queueMicrotask(() => toHub({ jsonrpc: "2.0", id: m.id, result }));
      },
      onMessage: (h) => (toHub = h),
      onExit() {},
      stop() {},
    };
    return link;
  };
  return {
    starts,
    got,
    say: (m: RpcMessage) => toHub(m),
    last: (method: string) => [...got].reverse().find((m) => m.method === method)!,
  };
}

function device(name: string) {
  const inbox: RpcMessage[] = [];
  const d: HubDevice = { id: name, name, send: (m) => inbox.push(m), close() {} };
  return { d, inbox };
}

async function setup() {
  const fake = agent();
  const store = new NotificationStore();
  const hub = new AgentHub({
    agents: () => [{ id: "claude", name: "Claude", start: fake.starts }],
    workFolder: () => "/work",
    mcpUrl: "http://127.0.0.1:1/mcp",
    notifications: store,
  });
  const phone = device("Phone");
  const laptop = device("Laptop");
  const p = hub.attach(phone.d);
  const l = hub.attach(laptop.d);
  await tick(); // initialize answered
  let id = 0;
  const ask = async (
    conn: { receive(m: RpcMessage): void },
    inbox: RpcMessage[],
    method: string,
    params: object,
  ) => {
    const mine = ++id;
    conn.receive({ jsonrpc: "2.0", id: mine, method, params });
    await tick();
    return inbox.find((m) => m.id === mine && !m.method);
  };
  const newConversation = async () => {
    const res = await ask(p, phone.inbox, "session/new", { cwd: "." });
    return {
      sessionId: res!.result.sessionId as string,
      token: fake
        .last("session/new")
        .params.mcpServers[0].headers[0].value.replace("Bearer ", "") as string,
    };
  };
  const prompt = async (sessionId: string, text: string) => {
    p.receive({
      jsonrpc: "2.0",
      id: ++id,
      method: "session/prompt",
      params: { sessionId, prompt: [{ type: "text", text }] },
    });
    await tick();
    return fake.last("session/prompt").id;
  };
  const notifications = (dev: ReturnType<typeof device>) =>
    dev.inbox.filter((m) => m.method === "_karm/notification").map((m) => m.params);
  return { fake, hub, store, phone, laptop, p, l, ask, newConversation, prompt, notifications };
}

const call = (name: string, args: object) => ({
  jsonrpc: "2.0",
  id: 1,
  method: "tools/call",
  params: { name, arguments: args },
});

describe("notifications", () => {
  it("sends notify_user to every device and skips the automatic finish note", async () => {
    const t = await setup();
    const { sessionId, token } = await t.newConversation();
    const reqId = await t.prompt(sessionId, "run the long job");

    const answer = t.hub.mcp(
      token,
      call("notify_user", { title: "Long job done", body: "Wrote the report" }),
    ) as { result: { content: [{ text: string }]; isError: boolean } };
    expect(answer.result.isError).toBe(false);
    expect(answer.result.content[0].text).toMatch(/sent/i);

    for (const dev of [t.phone, t.laptop]) {
      expect(t.notifications(dev)).toMatchObject([
        {
          title: "Long job done",
          body: "Wrote the report",
          kind: "agent",
          sessionId,
          agent: "claude",
        },
      ]);
    }
    expect(t.store.list()).toMatchObject([{ title: "Long job done", kind: "agent" }]);

    // Its turn ends: no second notification for the same work.
    t.fake.say({ jsonrpc: "2.0", id: reqId, result: { stopReason: "end_turn" } });
    await tick();
    expect(t.notifications(t.phone)).toHaveLength(1);
    expect(t.notifications(t.laptop)).toHaveLength(1);
  });

  it("notifies an empty title as an error, and allows its own notification tool", async () => {
    const t = await setup();
    const { sessionId, token } = await t.newConversation();
    const answer = t.hub.mcp(token, call("notify_user", { title: "   " })) as {
      result: { isError: boolean; content: [{ text: string }] };
    };
    expect(answer.result.isError).toBe(true);
    expect(answer.result.content[0].text).toMatch(/title/i);
    expect(t.notifications(t.phone)).toEqual([]);

    // Karm's own tool is allowed without a permission card.
    t.fake.say({
      jsonrpc: "2.0",
      id: 77,
      method: "session/request_permission",
      params: {
        sessionId,
        toolCall: { toolCallId: "t1", title: "mcp__karm__notify_user", kind: "other" },
        options: [{ kind: "allow_once", optionId: "once" }],
      },
    });
    await tick();
    expect(t.fake.got.find((m) => m.id === 77)?.result).toMatchObject({
      outcome: { outcome: "selected", optionId: "once" },
    });
    expect(t.notifications(t.phone)).toEqual([]);
  });

  it("tells devices when a turn finishes, with a preview of the answer", async () => {
    const t = await setup();
    const { sessionId } = await t.newConversation();
    const reqId = await t.prompt(sessionId, "check tests");
    t.fake.say({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "All   tests\npass." },
        },
      },
    });
    t.fake.say({ jsonrpc: "2.0", id: reqId, result: { stopReason: "end_turn" } });
    await tick();
    for (const dev of [t.phone, t.laptop]) {
      expect(t.notifications(dev)).toMatchObject([
        {
          title: "Claude finished",
          body: "All tests pass.",
          kind: "turn_done",
          sessionId,
          agent: "claude",
        },
      ]);
    }
  });

  it("previews what's read aloud in conversation mode", async () => {
    const t = await setup();
    const { sessionId } = await t.newConversation();
    const reqId = await t.prompt(sessionId, "check tests");
    t.fake.say({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "| a | b |\n<spoken>All tests\npass.</spoken>" },
        },
      },
    });
    t.fake.say({ jsonrpc: "2.0", id: reqId, result: { stopReason: "end_turn" } });
    await tick();
    expect(t.notifications(t.phone)).toMatchObject([{ body: "All tests pass." }]);
  });

  it("still tells devices when a turn fails or stops early after notify_user", async () => {
    const t = await setup();
    const { sessionId, token } = await t.newConversation();
    const failed = await t.prompt(sessionId, "fail after notifying");
    t.hub.mcp(token, call("notify_user", { title: "Almost done" }));
    t.fake.say({
      jsonrpc: "2.0",
      id: failed,
      result: undefined,
      error: { code: 1, message: "ran out of credit" },
    });
    await tick();
    expect(t.notifications(t.phone)).toMatchObject([
      { title: "Almost done", kind: "agent" },
      { title: "Claude stopped", body: "ran out of credit", kind: "turn_done" },
    ]);

    const stopped = await t.prompt(sessionId, "stop early after notifying");
    t.hub.mcp(token, call("notify_user", { title: "Halfway there" }));
    t.fake.say({
      jsonrpc: "2.0",
      id: stopped,
      result: { stopReason: "max_tokens" },
    });
    await tick();
    expect(t.notifications(t.phone).slice(-2)).toMatchObject([
      { title: "Halfway there", kind: "agent" },
      { title: "Claude stopped early", kind: "turn_done" },
    ]);
  });

  it("tells the agent when no device was connected", async () => {
    const t = await setup();
    const { token } = await t.newConversation();
    t.p.detach();
    t.l.detach();
    const answer = t.hub.mcp(token, call("notify_user", { title: "Nobody home" })) as {
      result: { content: [{ text: string }] };
    };
    expect(answer.result.content[0].text).toMatch(/no devices are connected/i);
  });

  it("notifies about a permission question and clears it once answered", async () => {
    const t = await setup();
    const { sessionId } = await t.newConversation();
    t.fake.say({
      jsonrpc: "2.0",
      id: 88,
      method: "session/request_permission",
      params: {
        sessionId,
        toolCall: { toolCallId: "t1", title: "Run pnpm test" },
        options: [{ kind: "allow_once", optionId: "once" }],
      },
    });
    await tick();
    const askedNotification = t.notifications(t.phone)[0] as { id: string };
    expect(askedNotification).toMatchObject({
      title: "Claude needs your approval",
      body: "Wants to run: Run pnpm test",
      kind: "permission",
      sessionId,
    });
    const asked = t.phone.inbox.find((m) => m.method === "session/request_permission")!;
    t.p.receive({
      jsonrpc: "2.0",
      id: asked.id,
      result: { outcome: { outcome: "selected", optionId: "once" } },
    });
    expect(t.store.list()).toEqual([]);
    expect(t.fake.got.find((m) => m.id === 88)?.result).toMatchObject({
      outcome: { outcome: "selected", optionId: "once" },
    });
    expect(t.phone.inbox.find((m) => m.method === "_karm/notification_cleared")?.params).toEqual({
      notificationId: askedNotification.id,
    });
    expect(t.laptop.inbox.find((m) => m.method === "_karm/notification_cleared")?.params).toEqual({
      notificationId: askedNotification.id,
    });
  });

  it("keeps notifications for devices that were away, and filters by time", async () => {
    const t = await setup();
    t.l.detach();
    const sent = t.hub.notify({ title: "While you were away", body: "Done", kind: "agent" });
    expect(t.notifications(t.phone)).toHaveLength(1);
    expect(t.notifications(t.laptop)).toEqual([]);

    const back = device("Laptop");
    const handle = t.hub.attach(back.d);
    const listed = await t.ask(handle, back.inbox, "_karm/notifications/list", {});
    expect(listed?.result.notifications).toMatchObject([
      { id: sent.id, title: "While you were away", body: "Done" },
    ]);
    const newer = await t.ask(handle, back.inbox, "_karm/notifications/list", {
      since: sent.at,
    });
    expect(newer?.result.notifications).toEqual([]);
  });
});
