import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { AgentHub, type AgentLink, type HubDevice, type RpcMessage } from "./hub";
import { ProjectStore } from "./projects";

/** A scripted ACP agent: records what it receives, lets the test reply. */
function fakeAgent(sessionCapabilities: Record<string, unknown> = { list: {} }) {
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
            toHub({
              jsonrpc: "2.0",
              id: m.id,
              result: {
                protocolVersion: 1,
                ok: true,
                agentCapabilities: { sessionCapabilities },
              },
            }),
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
  const hub = new AgentHub({
    agents: () => [{ id: "claude", name: "Claude", start: agent.link }],
    workFolder: () => "/work",
  });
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
    p.receive({ jsonrpc: "2.0", id: 5, method: "session/new", params: { cwd: "." } });
    l.receive({ jsonrpc: "2.0", id: 5, method: "session/new", params: { cwd: "." } });
    const [a, b] = agent.received.filter((m) => m.method === "session/new");
    expect(a.id).not.toBe(b.id);
    agent.say({ jsonrpc: "2.0", id: b.id, result: { sessionId: "x" } });
    await tick();
    expect(laptop.response(5)).toBeTruthy();
    expect(phone.response(5)).toBeUndefined();
  });

  it("says what a question is about when the agent leaves it out", async () => {
    const { agent, phone, p } = await setup();
    await open(agent, p, 1);
    const call = { toolCallId: "c1", title: "web: search", kind: "execute", rawInput: { q: "x" } };
    agent.say({
      jsonrpc: "2.0",
      method: "session/update",
      params: { sessionId: "s1", update: { sessionUpdate: "tool_call", ...call } },
    });
    agent.say({
      jsonrpc: "2.0",
      id: 90,
      method: "session/request_permission",
      params: { sessionId: "s1", toolCall: { toolCallId: "c1", status: "pending" }, options: [] },
    });
    const asked = phone.inbox.find((m) => m.method === "session/request_permission")!;
    expect(asked.params.toolCall).toEqual({ ...call, status: "pending" });
  });

  it("shows a conversation Codex is working on without opening it again, which would stop it", async () => {
    const agent = fakeAgent();
    const hub = new AgentHub({
      agents: () => [{ id: "codex", name: "Codex", start: agent.link }],
      workFolder: () => "/work",
    });
    const phone = device("Phone");
    const laptop = device("Laptop");
    const p = hub.attach(phone.d);
    const l = hub.attach(laptop.d);
    await tick();
    const loads = () => agent.received.filter((m) => m.method === "session/load").length;
    const update = (update: object) =>
      agent.say({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "s1", update } });
    const text = (sessionUpdate: string, text: string) =>
      update({ sessionUpdate, content: { type: "text", text } });

    p.receive({
      jsonrpc: "2.0",
      id: 1,
      method: "session/load",
      params: { sessionId: "s1", cwd: "." },
    });
    text("user_message_chunk", "Earlier question");
    text("agent_message_chunk", "Earlier answer");
    const configOptions = [{ id: "model", currentValue: "big" }];
    agent.say({ jsonrpc: "2.0", id: agent.last("session/load").id, result: { configOptions } });
    await tick();
    const prompt = [{ type: "text", text: "Go" }];
    p.receive({
      jsonrpc: "2.0",
      id: 2,
      method: "session/prompt",
      params: { sessionId: "s1", prompt },
    });
    text("agent_message_chunk", "On ");
    text("agent_message_chunk", "it");
    const call = { toolCallId: "c1", title: "ls", kind: "execute" };
    update({ sessionUpdate: "tool_call", ...call });
    agent.say({
      jsonrpc: "2.0",
      id: 90,
      method: "session/request_permission",
      params: { sessionId: "s1", toolCall: { toolCallId: "c1" }, options: [] },
    });

    l.receive({
      jsonrpc: "2.0",
      id: 7,
      method: "session/load",
      params: { sessionId: "s1", cwd: "." },
    });
    await tick();
    expect(loads()).toBe(1);
    expect(
      laptop.updates().map((m) => m.params.update.content?.text ?? m.params.update.title),
    ).toEqual(["Earlier question", "Earlier answer", "Go", "On it", "ls"]);
    expect(laptop.response(7)!.result).toEqual({ configOptions });
    const asked = laptop.inbox.find((m) => m.method === "session/request_permission")!;
    expect(asked.params.toolCall).toEqual(call);
    // And it's live there from now on.
    text("agent_message_chunk", "More");
    expect(laptop.updates().at(-1)!.params.update.content.text).toBe("More");

    // Once it's done, the agent is asked again.
    agent.say({
      jsonrpc: "2.0",
      id: agent.last("session/prompt").id,
      result: { stopReason: "end_turn" },
    });
    await tick();
    l.receive({
      jsonrpc: "2.0",
      id: 8,
      method: "session/load",
      params: { sessionId: "s1", cwd: "." },
    });
    expect(loads()).toBe(2);
  });

  it("says how to sign in to an agent that isn't", async () => {
    const agent = fakeAgent();
    const hub = new AgentHub({
      agents: () => [{ id: "codex", name: "Codex", start: agent.link }],
      workFolder: () => "/work",
    });
    const phone = device("Phone");
    const p = hub.attach(phone.d);
    await tick();
    p.receive({ jsonrpc: "2.0", id: 5, method: "session/new", params: { cwd: "." } });
    agent.say({
      jsonrpc: "2.0",
      id: agent.last("session/new").id,
      error: { code: -32000, message: "Authentication required" },
    });
    await tick();
    expect(phone.response(5)!.error!.message).toBe(
      'Codex isn\'t signed in on this computer. Run "codex login" in a terminal there, then try again.',
    );
    // Codex only reads its sign-in when it starts, so every try gets a new one, however many.
    for (let tries = 1; tries < 5; tries++) {
      await new Promise((r) => setTimeout(r, 1));
      const id = 5 + tries;
      p.receive({ jsonrpc: "2.0", id, method: "session/new", params: { cwd: "." } });
      await tick();
      expect(agent.starts).toBe(1 + tries);
      const error = { code: -32000, message: "Authentication required" };
      agent.say({ jsonrpc: "2.0", id: agent.last("session/new").id, error });
    }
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

  it("saves attached files on the computer and forwards them as links", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "karm-hub-attach-"));
    const agent = fakeAgent();
    const hub = new AgentHub({
      agents: () => [{ id: "claude", name: "Claude", start: agent.link }],
      workFolder: () => cwd,
    });
    const phone = device("Phone");
    const p = hub.attach(phone.d);
    await tick();
    await open(agent, p, 1);
    const data = Buffer.from("hello").toString("base64");
    p.receive({
      jsonrpc: "2.0",
      id: 2,
      method: "session/prompt",
      params: {
        sessionId: "s1",
        prompt: [
          { type: "text", text: "read this" },
          { type: "image", data, mimeType: "image/png" },
          {
            type: "resource",
            resource: { name: "notes.txt", mimeType: "text/plain", blob: data },
          },
        ],
      },
    });
    await new Promise((r) => setTimeout(r, 30));
    const sent = agent.last("session/prompt").params.prompt as Array<Record<string, unknown>>;
    expect(sent[0]).toEqual({ type: "text", text: "read this" });
    expect(sent[1]).toEqual({ type: "image", data, mimeType: "image/png" });
    const link = sent[2] as { type: string; uri: string; name: string };
    expect(link).toMatchObject({ type: "resource_link", name: "notes.txt", size: 5 });
    expect(readFileSync(new URL(link.uri), "utf8")).toBe("hello");
  });

  it("keeps a file prompt before a text sent right after it", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "karm-hub-order-"));
    const agent = fakeAgent();
    const hub = new AgentHub({
      agents: () => [{ id: "claude", name: "Claude", start: agent.link }],
      workFolder: () => cwd,
    });
    const phone = device("Phone");
    const p = hub.attach(phone.d);
    await tick();
    await open(agent, p, 1);
    const data = Buffer.from("hello").toString("base64");
    p.receive({
      jsonrpc: "2.0",
      id: 2,
      method: "session/prompt",
      params: {
        sessionId: "s1",
        prompt: [
          { type: "text", text: "first with file" },
          { type: "resource", resource: { name: "a.txt", mimeType: "text/plain", blob: data } },
        ],
      },
    });
    p.receive({
      jsonrpc: "2.0",
      id: 3,
      method: "session/prompt",
      params: { sessionId: "s1", prompt: [{ type: "text", text: "second" }] },
    });
    await new Promise((r) => setTimeout(r, 30));
    const first = agent.received.filter((m) => m.method === "session/prompt");
    expect(first).toHaveLength(1);
    expect(first[0].params.prompt[0]).toEqual({ type: "text", text: "first with file" });
    agent.say({ jsonrpc: "2.0", id: first[0].id, result: { stopReason: "end_turn" } });
    await new Promise((r) => setTimeout(r, 30));
    const all = agent.received.filter((m) => m.method === "session/prompt");
    expect(all).toHaveLength(2);
    expect(all[1].params.prompt[0]).toEqual({ type: "text", text: "second" });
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

  it("shows an opencode question form to every viewer; the first answer counts", async () => {
    const { agent, hub, phone, laptop, p, l } = await setup();
    await open(agent, p, 1);
    await open(agent, l, 1);
    agent.say({
      jsonrpc: "2.0",
      id: 42,
      method: "elicitation/create",
      params: {
        sessionId: "s1",
        toolCallId: "q1",
        mode: "form",
        message: "Questions",
        requestedSchema: {
          type: "object",
          properties: {
            q0: {
              type: "string",
              title: "Colour",
              description: "Pick a colour",
              oneOf: [
                { const: "red", title: "Red" },
                { const: "blue", title: "Blue" },
              ],
            },
          },
        },
      },
    });
    const ask = (d: ReturnType<typeof device>) =>
      d.inbox.find((m) => m.method === "elicitation/create")!;
    expect(ask(phone)).toBeTruthy();
    expect(ask(laptop)).toBeTruthy();
    const formId = ask(phone).params._meta.karm.formId;
    expect(formId).toBe(ask(laptop).params._meta.karm.formId);
    expect(ask(phone).params.requestedSchema.properties.q0.description).toBe("Pick a colour");
    const waiting = hub.notifications.list().find((n) => n.kind === "question");
    expect(waiting).toMatchObject({
      title: "Claude has a question",
      body: "Pick a colour",
      sessionId: "s1",
    });

    const answer = { action: "accept", content: { q0: "blue" } };
    p.receive({ jsonrpc: "2.0", id: ask(phone).id, result: answer });
    l.receive({
      jsonrpc: "2.0",
      id: ask(laptop).id,
      result: { action: "accept", content: { q0: "red" } },
    });
    // The agent hears exactly one answer, with its own id.
    const answers = agent.received.filter((m) => m.id === 42);
    expect(answers).toHaveLength(1);
    expect(answers[0].result).toEqual(answer);
    expect(laptop.inbox.find((m) => m.method === "_karm/form_resolved")?.params).toMatchObject({
      sessionId: "s1",
      formId,
      toolCallId: "q1",
      result: answer,
      by: "Phone",
    });
    expect(
      phone.inbox.find((m) => m.method === "_karm/notification_cleared")?.params,
    ).toMatchObject({
      notificationId: waiting?.id,
    });
    expect(hub.notifications.list().some((n) => n.kind === "question")).toBe(false);
  });

  it("keeps a form question for whoever opens the conversation next", async () => {
    const { agent, laptop, l } = await setup();
    agent.say({
      jsonrpc: "2.0",
      id: 9,
      method: "elicitation/create",
      params: {
        sessionId: "s1",
        mode: "form",
        message: "Questions",
        requestedSchema: {
          type: "object",
          properties: { q0: { type: "string", description: "Which one?" } },
        },
      },
    });
    expect(laptop.inbox.some((m) => m.method === "elicitation/create")).toBe(false);
    await open(agent, l, 1);
    expect(laptop.inbox.some((m) => m.method === "elicitation/create")).toBe(true);
  });

  it("shows a pending form again when a device switches away and comes back", async () => {
    const { agent, phone, p } = await setup();
    await open(agent, p, 1, "s1");
    agent.say({
      jsonrpc: "2.0",
      id: 50,
      method: "elicitation/create",
      params: {
        sessionId: "s1",
        mode: "form",
        message: "Questions",
        requestedSchema: {
          type: "object",
          properties: { q0: { type: "string", description: "Which one?" } },
        },
      },
    });
    const first = phone.inbox.find((m) => m.method === "elicitation/create")!;
    expect(first).toBeTruthy();

    // Look at another conversation and come back.
    await open(agent, p, 2, "s2");
    await open(agent, p, 3, "s1");
    const asks = phone.inbox.filter((m) => m.method === "elicitation/create");
    expect(asks).toHaveLength(2);
    const latest = asks[1];
    p.receive({
      jsonrpc: "2.0",
      id: latest.id,
      result: { action: "accept", content: { q0: "yes" } },
    });
    const answers = agent.received.filter((m) => m.id === 50);
    expect(answers).toHaveLength(1);
    expect(answers[0].result).toEqual({ action: "accept", content: { q0: "yes" } });
  });

  it("does not cancel a form when an older device can't show it", async () => {
    const { agent, hub, phone, laptop, p, l } = await setup();
    await open(agent, p, 1);
    await open(agent, l, 1);
    agent.say({
      jsonrpc: "2.0",
      id: 60,
      method: "elicitation/create",
      params: {
        sessionId: "s1",
        mode: "form",
        message: "Questions",
        requestedSchema: {
          type: "object",
          properties: { q0: { type: "string", description: "Which one?" } },
        },
      },
    });
    const ask = (d: ReturnType<typeof device>) =>
      d.inbox.find((m) => m.method === "elicitation/create")!;
    // An app from before this feature answers with method-not-found.
    p.receive({
      jsonrpc: "2.0",
      id: ask(phone).id,
      error: { code: -32601, message: "no method elicitation/create" },
    });
    expect(agent.received.some((m) => m.id === 60)).toBe(false);
    expect(laptop.inbox.some((m) => m.method === "_karm/form_resolved")).toBe(false);
    expect(hub.live().find((s) => s.sessionId === "s1")?.waiting).toBe(true);

    l.receive({
      jsonrpc: "2.0",
      id: ask(laptop).id,
      result: { action: "accept", content: { q0: "from laptop" } },
    });
    const answers = agent.received.filter((m) => m.id === 60);
    expect(answers).toHaveLength(1);
    expect(answers[0].result).toEqual({
      action: "accept",
      content: { q0: "from laptop" },
    });
  });

  it("marks live conversations in session/list and announces changes", async () => {
    const { agent, laptop, p, l } = await setup();
    await open(agent, p, 1);
    l.receive({ jsonrpc: "2.0", id: 3, method: "session/list", params: {} });
    await tick();
    const req = agent.last("session/list");
    agent.say({
      jsonrpc: "2.0",
      id: req.id,
      result: { sessions: [{ sessionId: "s1" }, { sessionId: "s2" }] },
    });
    const sessions = laptop.response(3)!.result.sessions;
    expect(sessions[0]._meta.karm).toMatchObject({
      agent: "claude",
      devices: ["Phone"],
      busy: false,
    });
    expect(sessions[1]._meta.karm).toEqual({ agent: "claude" });
    const live = laptop.inbox.filter((m) => m.method === "_karm/live").at(-1)!;
    expect(live.params.sessions[0]).toMatchObject({ sessionId: "s1", devices: ["Phone"] });
  });

  it("leaves what Karm told the agent out of a title made from the first message", async () => {
    const { agent, laptop, l } = await setup();
    l.receive({ jsonrpc: "2.0", id: 3, method: "session/list", params: {} });
    await tick();
    const titles = ["Fix it<karm-project> This is", "Fix <b> tags", "<karm-project>", undefined];
    agent.say({
      jsonrpc: "2.0",
      id: agent.last("session/list").id,
      result: { sessions: titles.map((title, i) => ({ sessionId: `s${i}`, title })) },
    });
    const { sessions } = laptop.response(3)!.result;
    expect(sessions.map((s: { title?: string }) => s.title)).toEqual([
      "Fix it",
      "Fix <b> tags",
      "",
      undefined,
    ]);
  });

  it("queues a message sent while the agent is working, and stays busy until both are answered", async () => {
    const { agent, hub, phone, p } = await setup();
    await open(agent, p, 1);
    const ask = (id: number) =>
      p.receive({
        jsonrpc: "2.0",
        id,
        method: "session/prompt",
        params: { sessionId: "s1", prompt: [{ type: "text", text: `hi ${id}` }] },
      });
    ask(2);
    const first = agent.last("session/prompt").id;
    // Sent mid-turn: the agent only gets one prompt at a time.
    ask(3);
    expect(agent.received.filter((m) => m.method === "session/prompt")).toHaveLength(1);
    agent.say({ jsonrpc: "2.0", id: first, result: { stopReason: "end_turn" } });
    await tick();
    expect(phone.response(2)?.result).toMatchObject({ stopReason: "end_turn" });
    expect(hub.live()[0].busy).toBe(true);
    expect(phone.inbox.filter((m) => m.method === "_karm/turn_done")).toHaveLength(0);
    const prompts = agent.received.filter((m) => m.method === "session/prompt");
    expect(prompts).toHaveLength(2);
    expect(prompts[1].params.prompt[0].text).toBe("hi 3");
    agent.say({ jsonrpc: "2.0", id: prompts[1].id, result: { stopReason: "end_turn" } });
    await tick();
    expect(phone.response(3)?.result).toMatchObject({ stopReason: "end_turn" });
    expect(hub.live()[0].busy).toBe(false);
    expect(phone.inbox.filter((m) => m.method === "_karm/turn_done")).toHaveLength(1);
  });

  it("sends a queued message now, ahead of earlier queued ones, when steered", async () => {
    const { agent, hub, phone, p } = await setup();
    await open(agent, p, 1);
    const ask = (id: number, text: string, messageId: string) =>
      p.receive({
        jsonrpc: "2.0",
        id,
        method: "session/prompt",
        params: {
          sessionId: "s1",
          prompt: [{ type: "text", text }],
          _meta: { karm: { messageId } },
        },
      });
    ask(2, "first", "m1");
    const first = agent.last("session/prompt").id;
    ask(3, "second", "m2");
    ask(4, "third", "m3");
    expect(hub.live()[0].queued).toEqual(["m2", "m3"]);

    p.receive({
      jsonrpc: "2.0",
      id: 5,
      method: "_karm/steer",
      params: { sessionId: "s1", messageId: "m3" },
    });
    expect(phone.response(5)?.result).toEqual({ steered: true });
    expect(agent.last("session/cancel").params).toEqual({ sessionId: "s1" });
    agent.say({ jsonrpc: "2.0", id: first, result: { stopReason: "cancelled" } });
    await tick();
    let prompts = agent.received.filter((m) => m.method === "session/prompt");
    expect(prompts).toHaveLength(2);
    expect(prompts[1].params.prompt[0].text).toBe("third");
    expect(hub.live()[0].queued).toEqual(["m2"]);

    agent.say({ jsonrpc: "2.0", id: prompts[1].id, result: { stopReason: "end_turn" } });
    await tick();
    prompts = agent.received.filter((m) => m.method === "session/prompt");
    expect(prompts).toHaveLength(3);
    expect(prompts[2].params.prompt[0].text).toBe("second");
    agent.say({ jsonrpc: "2.0", id: prompts[2].id, result: { stopReason: "end_turn" } });
    await tick();
    expect(hub.live()[0].busy).toBe(false);
    expect(phone.response(3)?.result).toMatchObject({ stopReason: "end_turn" });
    expect(phone.response(4)?.result).toMatchObject({ stopReason: "end_turn" });
  });

  it("interrupts the agent for a new message marked steer", async () => {
    const { agent, hub, phone, p } = await setup();
    await open(agent, p, 1);
    p.receive({
      jsonrpc: "2.0",
      id: 2,
      method: "session/prompt",
      params: { sessionId: "s1", prompt: [{ type: "text", text: "first" }] },
    });
    const first = agent.last("session/prompt").id;
    p.receive({
      jsonrpc: "2.0",
      id: 3,
      method: "session/prompt",
      params: {
        sessionId: "s1",
        prompt: [{ type: "text", text: "urgent" }],
        _meta: { karm: { messageId: "m2", steer: true } },
      },
    });
    expect(agent.last("session/cancel").params).toEqual({ sessionId: "s1" });
    expect(hub.live()[0].queued).toEqual(["m2"]);
    agent.say({ jsonrpc: "2.0", id: first, result: { stopReason: "cancelled" } });
    await tick();
    const prompts = agent.received.filter((m) => m.method === "session/prompt");
    expect(prompts).toHaveLength(2);
    expect(prompts[1].params.prompt[0].text).toBe("urgent");
    agent.say({ jsonrpc: "2.0", id: prompts[1].id, result: { stopReason: "end_turn" } });
    await tick();
    expect(phone.response(3)?.result).toMatchObject({ stopReason: "end_turn" });
  });

  it("cancels queued messages when the conversation is stopped", async () => {
    const { agent, hub, phone, p } = await setup();
    await open(agent, p, 1);
    const ask = (id: number, text: string, messageId: string) =>
      p.receive({
        jsonrpc: "2.0",
        id,
        method: "session/prompt",
        params: {
          sessionId: "s1",
          prompt: [{ type: "text", text }],
          _meta: { karm: { messageId } },
        },
      });
    ask(2, "first", "m1");
    const first = agent.last("session/prompt").id;
    ask(3, "second", "m2");
    ask(4, "third", "m3");
    expect(hub.live()[0].queued).toEqual(["m2", "m3"]);

    p.receive({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId: "s1" } });
    expect(phone.response(3)?.result).toEqual({ stopReason: "cancelled" });
    expect(phone.response(4)?.result).toEqual({ stopReason: "cancelled" });
    expect(hub.live()[0].queued).toBeUndefined();
    expect(agent.last("session/cancel").params).toEqual({ sessionId: "s1" });
    agent.say({ jsonrpc: "2.0", id: first, result: { stopReason: "cancelled" } });
    await tick();
    expect(hub.live()[0].busy).toBe(false);
    expect(agent.received.filter((m) => m.method === "session/prompt")).toHaveLength(1);
  });

  it("announces a finished turn to every device, even after moving to another conversation", async () => {
    const { agent, phone, laptop, p } = await setup();
    await open(agent, p, 1, "s1");
    p.receive({
      jsonrpc: "2.0",
      id: 2,
      method: "session/prompt",
      params: { sessionId: "s1", prompt: [{ type: "text", text: "long job" }] },
    });
    const askId = agent.last("session/prompt").id;
    // Move to another tab before the first turn finishes.
    await open(agent, p, 3, "s2");
    expect(phone.inbox.some((m) => m.method === "_karm/turn_done")).toBe(false);
    agent.say({ jsonrpc: "2.0", id: askId, result: { stopReason: "end_turn" } });
    await tick();
    expect(phone.inbox.find((m) => m.method === "_karm/turn_done")?.params).toMatchObject({
      sessionId: "s1",
      stopReason: "end_turn",
      error: null,
    });
    // A device viewing nothing (or another conversation) also hears it.
    expect(laptop.inbox.find((m) => m.method === "_karm/turn_done")?.params).toMatchObject({
      sessionId: "s1",
    });
  });

  it("tells devices about a background conversation ending when the agent stops", async () => {
    const { agent, phone, laptop, p, l } = await setup();
    await open(agent, p, 1, "s1");
    await open(agent, l, 2, "s2");
    agent.crash();
    expect(
      laptop.inbox.find((m) => m.method === "_karm/session_ended" && m.params.sessionId === "s1")
        ?.params,
    ).toMatchObject({ sessionId: "s1", reason: "Claude stopped" });
    expect(
      phone.inbox.find((m) => m.method === "_karm/session_ended" && m.params.sessionId === "s2")
        ?.params,
    ).toMatchObject({ sessionId: "s2" });
  });

  it("when the agent stops, ends its conversations and restarts it on demand", async () => {
    const { agent, phone, p } = await setup();
    await open(agent, p, 1);
    agent.crash();
    expect(phone.closed).toBe(false);
    expect(phone.inbox.find((m) => m.method === "_karm/session_ended")?.params).toMatchObject({
      sessionId: "s1",
    });
    await open(agent, p, 2);
    expect(agent.starts).toBe(2);
  });
});

describe("AgentHub with several agents", () => {
  async function two() {
    const claude = fakeAgent();
    const codex = fakeAgent();
    const hub = new AgentHub({
      agents: () => [
        { id: "claude", name: "Claude", start: claude.link },
        { id: "codex", name: "Codex", start: codex.link },
      ],
      workFolder: () => "/work",
    });
    const phone = device("Phone");
    const p = hub.attach(phone.d);
    await tick();
    return { claude, codex, hub, phone, p };
  }

  it("offers the agents in initialize, the default first", async () => {
    const { phone, p, codex } = await two();
    p.receive({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
    await tick();
    expect(phone.response(1)?.result._meta.karm.agents).toMatchObject([
      { id: "claude", name: "Claude", default: true },
      { id: "codex", name: "Codex", default: false },
    ]);
    expect(codex.starts).toBe(0); // started only when needed
  });

  it("starts a conversation with the agent asked for, and keeps it there", async () => {
    const { claude, codex, phone, p } = await two();
    p.receive({
      jsonrpc: "2.0",
      id: 1,
      method: "session/new",
      params: { cwd: ".", _meta: { karm: { agent: "codex" } } },
    });
    await tick();
    const req = codex.last("session/new");
    expect(req).toBeTruthy();
    codex.say({ jsonrpc: "2.0", id: req.id, result: { sessionId: "cx1" } });
    await tick();
    expect(phone.response(1)?.result.sessionId).toBe("cx1");
    p.receive({
      jsonrpc: "2.0",
      id: 2,
      method: "session/prompt",
      params: { sessionId: "cx1", prompt: [{ type: "text", text: "hi" }] },
    });
    expect(codex.last("session/prompt")).toBeTruthy();
    expect(claude.received.some((m) => m.method === "session/prompt")).toBe(false);
  });

  it("lists every agent's conversations, and opens each with its own agent", async () => {
    const { claude, codex, phone, p } = await two();
    p.receive({ jsonrpc: "2.0", id: 9, method: "session/list", params: {} });
    await tick();
    claude.say({
      jsonrpc: "2.0",
      id: claude.last("session/list").id,
      result: { sessions: [{ sessionId: "c1", cwd: "/w" }] },
    });
    codex.say({
      jsonrpc: "2.0",
      id: codex.last("session/list").id,
      result: { sessions: [{ sessionId: "x1", cwd: "/w" }] },
    });
    const sessions = phone.response(9)!.result.sessions;
    expect(sessions.map((s: { _meta: { karm: { agent: string } } }) => s._meta.karm.agent)).toEqual(
      ["claude", "codex"],
    );
    p.receive({ jsonrpc: "2.0", id: 10, method: "session/load", params: { sessionId: "x1" } });
    expect(codex.last("session/load")).toBeTruthy();
    expect(claude.received.some((m) => m.method === "session/load")).toBe(false);
  });

  it("one agent stopping leaves the other's conversations alone", async () => {
    const { claude, codex, phone, p } = await two();
    await open(claude, p, 1, "c1");
    codex.crash(); // never started: nothing to end
    claude.say({
      jsonrpc: "2.0",
      method: "session/update",
      params: { sessionId: "c1", update: { sessionUpdate: "agent_message_chunk" } },
    });
    expect(phone.updates()).toHaveLength(1);
    expect(phone.inbox.some((m) => m.method === "_karm/session_ended")).toBe(false);
  });
});

describe("AgentHub defaults", () => {
  const options = (model: string, mode = "default") => [
    {
      id: "model",
      category: "model",
      currentValue: model,
      options: [{ value: "big" }, { value: "fast" }],
    },
    {
      id: "mode",
      category: "mode",
      currentValue: mode,
      options: [{ value: "default" }, { value: "yolo" }],
    },
  ];

  it("applies remembered choices to a new conversation, but never a mode", async () => {
    const agent = fakeAgent();
    const remembered: string[] = [];
    const hub = new AgentHub({
      agents: () => [{ id: "oc", name: "opencode", start: agent.link }],
      workFolder: () => "/work",
      defaults: () => ({ model: "fast", mode: "yolo" }),
      remember: (a, k, v) => remembered.push(`${a}.${k}=${v}`),
    });
    const phone = device("Phone");
    const p = hub.attach(phone.d);
    await tick();
    p.receive({ jsonrpc: "2.0", id: 1, method: "session/new", params: { cwd: "." } });
    agent.say({
      jsonrpc: "2.0",
      id: agent.last("session/new").id,
      result: { sessionId: "s1", configOptions: options("big") },
    });
    // The hub sets the model first, and only then answers the device.
    const set = agent.last("session/set_config_option");
    expect(set.params).toMatchObject({ sessionId: "s1", configId: "model", value: "fast" });
    expect(phone.response(1)).toBeUndefined();
    agent.say({ jsonrpc: "2.0", id: set.id, result: { configOptions: options("fast") } });
    await tick();
    expect(phone.response(1)?.result.configOptions[0].currentValue).toBe("fast");
    expect(agent.received.filter((m) => m.method === "session/set_config_option")).toHaveLength(1);

    // Picking a model remembers it; picking a mode doesn't.
    for (const [configId, value] of [
      ["model", "big"],
      ["mode", "yolo"],
    ]) {
      p.receive({
        jsonrpc: "2.0",
        id: `${configId}`,
        method: "session/set_config_option",
        params: { sessionId: "s1", configId, value },
      });
      agent.say({ jsonrpc: "2.0", id: agent.last("session/set_config_option").id, result: {} });
    }
    expect(remembered).toEqual(["oc.model=big"]);
  });
});

describe("AgentHub deleting", () => {
  it("uses the agent's session/delete when it has one, and tells other viewers", async () => {
    const agent = fakeAgent({ list: {}, close: {}, delete: {} });
    const hub = new AgentHub({
      agents: () => [{ id: "oc", name: "opencode", start: agent.link }],
      workFolder: () => "/work",
    });
    const phone = device("Phone");
    const laptop = device("Laptop");
    const p = hub.attach(phone.d);
    const l = hub.attach(laptop.d);
    await tick();
    await open(agent, l, 1);
    p.receive({
      jsonrpc: "2.0",
      id: 7,
      method: "_karm/delete_session",
      params: { sessionId: "s1" },
    });
    await tick();
    expect(laptop.inbox.find((m) => m.method === "_karm/session_ended")?.params.reason).toMatch(
      /deleted/,
    );
    // Closed first (it was open), then deleted.
    const close = agent.last("session/close");
    agent.say({ jsonrpc: "2.0", id: close.id, result: {} });
    await tick();
    const del = agent.last("session/delete");
    expect(del.params).toEqual({ sessionId: "s1" });
    agent.say({ jsonrpc: "2.0", id: del.id, result: {} });
    await tick();
    expect(phone.response(7)?.result).toEqual({});
  });

  it("tells a device viewing another tab that a conversation was deleted", async () => {
    const agent = fakeAgent({ list: {}, close: {}, delete: {} });
    const hub = new AgentHub({
      agents: () => [{ id: "oc", name: "opencode", start: agent.link }],
      workFolder: () => "/work",
    });
    const phone = device("Phone");
    const laptop = device("Laptop");
    const p = hub.attach(phone.d);
    const l = hub.attach(laptop.d);
    await tick();
    await open(agent, p, 1, "s1");
    await open(agent, l, 2, "s2");
    p.receive({
      jsonrpc: "2.0",
      id: 7,
      method: "_karm/delete_session",
      params: { sessionId: "s1" },
    });
    await tick();
    agent.say({ jsonrpc: "2.0", id: agent.last("session/close").id, result: {} });
    await tick();
    agent.say({ jsonrpc: "2.0", id: agent.last("session/delete").id, result: {} });
    await tick();
    expect(
      laptop.inbox.find((m) => m.method === "_karm/session_ended" && m.params.sessionId === "s1")
        ?.params,
    ).toMatchObject({ sessionId: "s1", reason: "This conversation was deleted" });
  });

  it("falls back to removing the transcript, and refuses while working", async () => {
    const agent = fakeAgent();
    const removed: string[] = [];
    const hub = new AgentHub({
      agents: () => [{ id: "claude-code", name: "Claude", start: agent.link }],
      workFolder: () => "/work",
      deleteTranscript: async (_a, sid) => {
        removed.push(sid);
        return true;
      },
    });
    const phone = device("Phone");
    const p = hub.attach(phone.d);
    await tick();
    p.receive({
      jsonrpc: "2.0",
      id: 1,
      method: "_karm/delete_session",
      params: { sessionId: "old" },
    });
    await tick();
    await tick();
    expect(removed).toEqual(["old"]);
    expect(phone.response(1)?.result).toEqual({});

    await open(agent, p, 2, "busy1");
    p.receive({
      jsonrpc: "2.0",
      id: 3,
      method: "session/prompt",
      params: { sessionId: "busy1", prompt: [] },
    });
    p.receive({
      jsonrpc: "2.0",
      id: 4,
      method: "_karm/delete_session",
      params: { sessionId: "busy1" },
    });
    await tick();
    expect(phone.response(4)?.error?.message).toMatch(/working/);
  });
});

describe("AgentHub projects", () => {
  it("shares projects with every device and never sends them to an agent", async () => {
    const agent = fakeAgent({ list: {}, delete: {} });
    const hub = new AgentHub({
      agents: () => [{ id: "claude", name: "Claude", start: agent.link }],
      workFolder: () => "/work",
      projects: new ProjectStore(join(mkdtempSync(join(tmpdir(), "karm-hub-")), "projects.json")),
    });
    const phone = device("Phone");
    const laptop = device("Laptop");
    const p = hub.attach(phone.d);
    hub.attach(laptop.d);
    const call = (id: number, name: string, params: object) =>
      p.receive({ jsonrpc: "2.0", id, method: `_karm/projects/${name}`, params });
    const seen = () => laptop.inbox.filter((m) => m.method === "_karm/projects").at(-1)?.params;

    call(1, "save", { project: { name: "Karm" } });
    const id = phone.response(1)!.result.project.id;
    expect(seen().projects).toMatchObject([{ name: "Karm" }]);

    // A conversation joins only when added, and leaves when it's deleted.
    call(2, "keep", { id, conversation: { sessionId: "s1", title: "Icons" } });
    expect(seen().projects[0].conversations).toHaveLength(1);
    p.receive({
      jsonrpc: "2.0",
      id: 3,
      method: "_karm/delete_session",
      params: { sessionId: "s1" },
    });
    await tick();
    agent.say({ jsonrpc: "2.0", id: agent.last("session/delete").id, result: {} });
    await tick();
    expect(seen().projects[0].conversations).toHaveLength(0);

    call(4, "save", { project: { name: "" } });
    expect(phone.response(4)!.error?.message).toMatch(/name/);
    call(5, "nonsense", {});
    expect(phone.response(5)!.error?.code).toBe(-32601);
    expect(agent.received.some((m) => m.method?.startsWith("_karm/"))).toBe(false);
  });
});
