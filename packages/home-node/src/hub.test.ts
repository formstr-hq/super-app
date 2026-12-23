import { describe, expect, it } from "vitest";

import { AgentHub, type AgentLink, type HubDevice, type RpcMessage } from "./hub";

/** A scripted ACP agent: records what it receives, lets the test reply. */
function fakeAgent() {
  const received: RpcMessage[] = [];
  let toHub: (m: RpcMessage) => void = () => {};
  let exit: () => void = () => {};
  let starts = 0;
  const link = (): AgentLink => {
    starts++;
    return {
      pid: 1,
      send(m) {
        received.push(m);
        // Answer initialize right away, like a real agent.
        if (m.method === "initialize")
          queueMicrotask(() =>
            toHub({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: 1, ok: true } }),
          );
      },
      onMessage(h) {
        toHub = h;
      },
      onExit(h) {
        exit = h;
      },
      stop() {},
    };
  };
  return {
    link,
    received,
    get starts() {
      return starts;
    },
    say: (m: RpcMessage) => toHub(m),
    crash: () => exit(),
    last: (method: string) => [...received].reverse().find((m) => m.method === method)!,
  };
}

function device(name: string) {
  const inbox: RpcMessage[] = [];
  let closed = false;
  const d: HubDevice = {
    id: name,
    name,
    send: (m) => inbox.push(m),
    close: () => {
      closed = true;
    },
  };
  return {
    d,
    inbox,
    get closed() {
      return closed;
    },
    updates: () => inbox.filter((m) => m.method === "session/update"),
    response: (id: number | string) => inbox.find((m) => m.id === id && !m.method),
  };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

async function setup() {
  const agent = fakeAgent();
  const hub = new AgentHub({ startAgent: agent.link, workFolder: () => "/work" });
  const phone = device("Phone");
  const laptop = device("Laptop");
  const p = hub.attach(phone.d);
  const l = hub.attach(laptop.d);
  await tick();
  return { agent, hub, phone, laptop, p, l };
}

/** Open the same conversation on a device (session/load → agent answers). */
async function open(
  agent: ReturnType<typeof fakeAgent>,
  conn: { receive(m: RpcMessage): void },
  id: number,
  sessionId = "s1",
) {
  conn.receive({ jsonrpc: "2.0", id, method: "session/load", params: { sessionId, cwd: "." } });
  const req = agent.last("session/load");
  agent.say({ jsonrpc: "2.0", id: req.id, result: {} });
  await tick();
}

describe("AgentHub", () => {
  it("starts one agent for all devices and shares its initialize answer", async () => {
    const { agent, phone, laptop, p, l } = await setup();
    p.receive({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
    l.receive({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
    await tick();
    expect(agent.starts).toBe(1);
    expect(agent.received.filter((m) => m.method === "initialize")).toHaveLength(1);
    expect(phone.response(1)?.result).toMatchObject({ ok: true });
    expect(laptop.response(1)?.result).toMatchObject({ ok: true });
  });

  it("rewrites ids so two devices' requests don't collide", async () => {
    const { agent, phone, laptop, p, l } = await setup();
    p.receive({ jsonrpc: "2.0", id: 5, method: "session/list", params: {} });
    l.receive({ jsonrpc: "2.0", id: 5, method: "session/list", params: {} });
    const [a, b] = agent.received.filter((m) => m.method === "session/list");
    expect(a.id).not.toBe(b.id);
    agent.say({ jsonrpc: "2.0", id: b.id, result: { sessions: [{ sessionId: "x" }] } });
    expect(laptop.response(5)).toBeTruthy();
    expect(phone.response(5)).toBeUndefined();
  });

  it("means the computer's work folder by '.'", async () => {
    const { agent, p } = await setup();
    p.receive({
      jsonrpc: "2.0",
      id: 1,
      method: "session/new",
      params: { cwd: ".", mcpServers: [] },
    });
    expect(agent.last("session/new").params.cwd).toBe("/work");
  });

  it("shows one conversation live on every device viewing it, including prompts", async () => {
    const { agent, phone, laptop, p, l } = await setup();
    await open(agent, p, 1);
    await open(agent, l, 1);
    l.receive({
      jsonrpc: "2.0",
      id: 2,
      method: "session/prompt",
      params: { sessionId: "s1", prompt: [{ type: "text", text: "fix the bug" }] },
    });
    // The phone sees what was typed on the laptop; the laptop doesn't get an echo.
    expect(phone.updates().at(-1)?.params.update).toMatchObject({
      sessionUpdate: "user_message_chunk",
      content: { text: "fix the bug" },
    });
    expect(laptop.updates()).toHaveLength(0);
    agent.say({
      jsonrpc: "2.0",
      method: "session/update",
      params: { sessionId: "s1", update: { sessionUpdate: "agent_message_chunk" } },
    });
    expect(phone.updates().at(-1)?.params.update.sessionUpdate).toBe("agent_message_chunk");
    expect(laptop.updates().at(-1)?.params.update.sessionUpdate).toBe("agent_message_chunk");
  });

  it("sends a replay only to the device loading the conversation", async () => {
    const { agent, phone, laptop, p, l } = await setup();
    await open(agent, p, 1);
    l.receive({ jsonrpc: "2.0", id: 1, method: "session/load", params: { sessionId: "s1" } });
    agent.say({
      jsonrpc: "2.0",
      method: "session/update",
      params: { sessionId: "s1", update: { sessionUpdate: "user_message_chunk" } },
    });
    expect(laptop.updates()).toHaveLength(1);
    expect(phone.updates()).toHaveLength(0);
  });

  it("asks every viewer for permission; the first answer counts", async () => {
    const { agent, phone, laptop, p, l } = await setup();
    await open(agent, p, 1);
    await open(agent, l, 1);
    agent.say({
      jsonrpc: "2.0",
      id: 99,
      method: "session/request_permission",
      params: { sessionId: "s1", toolCall: { toolCallId: "t1" }, options: [] },
    });
    const ask = (d: ReturnType<typeof device>) =>
      d.inbox.find((m) => m.method === "session/request_permission")!;
    expect(ask(phone)).toBeTruthy();
    expect(ask(laptop)).toBeTruthy();
    const allow = { outcome: { outcome: "selected", optionId: "allow" } };
    p.receive({ jsonrpc: "2.0", id: ask(phone).id, result: allow });
    l.receive({ jsonrpc: "2.0", id: ask(laptop).id, result: allow });
    // The agent hears exactly one answer, with its own id.
    const answers = agent.received.filter((m) => m.id === 99);
    expect(answers).toHaveLength(1);
    expect(answers[0].result).toEqual(allow);
    expect(
      laptop.inbox.find((m) => m.method === "_karm/permission_resolved")?.params,
    ).toMatchObject({ toolCallId: "t1", optionId: "allow", by: "Phone" });
  });

  it("keeps an unanswered question for whoever opens the conversation next", async () => {
    const { agent, laptop, l } = await setup();
    agent.say({
      jsonrpc: "2.0",
      id: 7,
      method: "session/request_permission",
      params: { sessionId: "s1", toolCall: { toolCallId: "t1" }, options: [] },
    });
    expect(laptop.inbox.some((m) => m.method === "session/request_permission")).toBe(false);
    await open(agent, l, 1);
    expect(laptop.inbox.some((m) => m.method === "session/request_permission")).toBe(true);
  });

  it("ignores a cancel from a device that moved to another conversation", async () => {
    const { agent, phone, p } = await setup();
    await open(agent, p, 1);
    agent.say({
      jsonrpc: "2.0",
      id: 8,
      method: "session/request_permission",
      params: { sessionId: "s1", options: [] },
    });
    const ask = phone.inbox.find((m) => m.method === "session/request_permission")!;
    await open(agent, p, 2, "s2");
    p.receive({ jsonrpc: "2.0", id: ask.id, result: { outcome: { outcome: "cancelled" } } });
    expect(agent.received.some((m) => m.id === 8)).toBe(false);
  });

  it("marks live conversations in session/list and announces changes", async () => {
    const { agent, laptop, p, l } = await setup();
    await open(agent, p, 1);
    l.receive({ jsonrpc: "2.0", id: 3, method: "session/list", params: {} });
    const req = agent.last("session/list");
    agent.say({
      jsonrpc: "2.0",
      id: req.id,
      result: { sessions: [{ sessionId: "s1" }, { sessionId: "s2" }] },
    });
    const sessions = laptop.response(3)!.result.sessions;
    expect(sessions[0]._meta.karm).toMatchObject({ devices: ["Phone"], busy: false });
    expect(sessions[1]._meta).toBeUndefined();
    const live = laptop.inbox.filter((m) => m.method === "_karm/live").at(-1)!;
    expect(live.params.sessions[0]).toMatchObject({ sessionId: "s1", devices: ["Phone"] });
  });

  it("closes every device when the agent dies, and starts a new one on next connect", async () => {
    const { agent, hub, phone, laptop } = await setup();
    agent.crash();
    expect(phone.closed && laptop.closed).toBe(true);
    hub.attach(device("Phone again").d);
    await tick();
    expect(agent.starts).toBe(2);
  });
});
