/** Messages a device sends again because it can't tell whether they arrived. */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { AcceptedMessages } from "./acceptedMessages";
import { AgentHub, type AgentLink, type RpcMessage } from "./hub";

const dir = mkdtempSync(join(tmpdir(), "karm-accepted-"));
afterEach(() => rmSync(join(dir, "ids.json"), { force: true }));
const tick = () => new Promise((r) => setTimeout(r, 0));

function start(accepted?: AcceptedMessages) {
  const toAgent: RpcMessage[] = [];
  let say: (m: RpcMessage) => void = () => {};
  const link = (): AgentLink => ({
    pid: 1,
    send(m) {
      toAgent.push(m);
      if (m.method === "initialize")
        queueMicrotask(() => say({ id: m.id, result: { agentCapabilities: {} } }));
      if (m.method === "session/load") queueMicrotask(() => say({ id: m.id, result: {} }));
    },
    onMessage: (h) => (say = h),
    onExit() {},
    stop() {},
  });
  const hub = new AgentHub({
    agents: () => [{ id: "a", name: "A", start: link }],
    workFolder: () => "/w",
    accepted,
  });
  const connect = (id: string, name = id) => {
    const inbox: RpcMessage[] = [];
    const h = hub.attach({ id, name, send: (m) => inbox.push(m), close() {} });
    let n = 0;
    return {
      inbox,
      detach: h.detach,
      ask(method: string, params: unknown) {
        h.receive({ jsonrpc: "2.0", id: ++n, method, params });
        return n;
      },
      answer: (n: number) => inbox.find((m) => m.id === n && !m.method),
      reply: (id: RpcMessage["id"], result: unknown) => h.receive({ jsonrpc: "2.0", id, result }),
    };
  };
  const prompts = () => toAgent.filter((m) => m.method === "session/prompt");
  return { hub, connect, prompts, toAgent, say: (m: RpcMessage) => say(m) };
}

const prompt = (messageId?: string, text = "do it") => ({
  sessionId: "s1",
  prompt: [{ type: "text", text }],
  ...(messageId ? { _meta: { karm: { messageId } } } : {}),
});
const load = { sessionId: "s1", cwd: "." };

describe("a message sent twice", () => {
  it("reaches the agent once, and both times the device hears it's there", async () => {
    const t = start();
    const before = t.connect("phone-1", "Pixel 9");
    before.ask("session/load", load);
    await tick();
    before.ask("session/prompt", prompt("m1"));
    before.detach(); // dropped before it heard anything

    const after = t.connect("phone-2", "Pixel 9");
    after.ask("session/load", load);
    await tick();
    const again = after.ask("session/prompt", prompt("m1"));
    expect(t.prompts()).toHaveLength(1);
    expect(after.inbox).toContainEqual(
      expect.objectContaining({ method: "_karm/accepted", params: { messageId: "m1" } }),
    );
    expect(after.answer(again)?.result).toMatchObject({ stopReason: "end_turn" });
    // The agent is still on the first one.
    expect(t.hub.live()[0].busy).toBe(true);
  });

  it("without ids, or with different ones, is two messages", async () => {
    const t = start();
    const phone = t.connect("phone");
    phone.ask("session/load", load);
    await tick();
    for (const id of [undefined, undefined, "a", "b"]) phone.ask("session/prompt", prompt(id));
    // They go to the agent one at a time, but all four are sent.
    for (let i = 0; i < 4; i++) {
      expect(t.prompts()).toHaveLength(i + 1);
      const sent = t.prompts().at(-1)!;
      t.say({ jsonrpc: "2.0", id: sent.id, result: { stopReason: "end_turn" } });
      await tick();
    }
    expect(t.prompts()).toHaveLength(4);
  });

  it("is recognised after Karm restarts, and only its id is written down", async () => {
    const file = join(dir, "ids.json");
    const one = start(new AcceptedMessages(file));
    one.connect("phone").ask("session/prompt", prompt("m1", "a secret plan"));
    expect(readFileSync(file, "utf8")).toContain("m1");
    expect(readFileSync(file, "utf8")).not.toContain("secret");

    const two = start(new AcceptedMessages(file));
    const phone = two.connect("phone");
    const n = phone.ask("_karm/messages/accepted", { ids: ["m1", "m2"] });
    expect(phone.answer(n)?.result).toEqual({ ids: ["m1"] });
    phone.ask("session/prompt", prompt("m1"));
    expect(two.prompts()).toHaveLength(0);
  });

  it("isn't counted as sent if no agent could take it", async () => {
    const accepted = new AcceptedMessages();
    const hub = new AgentHub({ agents: () => [], workFolder: () => "/w", accepted });
    const h = hub.attach({ id: "p", name: "p", send() {}, close() {} });
    h.receive({ id: 1, method: "session/prompt", params: prompt("m1") });
    expect(accepted.has("m1")).toBe(false);
  });
});

describe("a permission question", () => {
  const question = {
    id: 77,
    method: "session/request_permission",
    params: { sessionId: "s1", toolCall: { toolCallId: "t1" }, options: [] },
  };
  const asked = (c: { inbox: RpcMessage[] }) =>
    c.inbox.filter((m) => m.method === "session/request_permission");

  it("that came while the phone was away is asked when it's back", async () => {
    const t = start();
    const before = t.connect("phone-1");
    before.ask("session/load", load);
    await tick();
    before.ask("session/prompt", prompt("m1"));
    before.detach();
    t.say(question);
    expect(t.hub.live()[0].waiting).toBe(true);

    const after = t.connect("phone-2");
    after.ask("session/load", load);
    await tick();
    expect(asked(after)).toHaveLength(1);
  });

  it("is asked again if the answer was lost, and not once it arrived", async () => {
    const t = start();
    const one = t.connect("phone-1");
    one.ask("session/load", load);
    await tick();
    t.say(question);
    expect(asked(one)).toHaveLength(1);
    one.detach(); // the answer never came through

    const two = t.connect("phone-2");
    two.ask("session/load", load);
    await tick();
    expect(asked(two)).toHaveLength(1);
    two.reply(asked(two)[0].id, { outcome: { outcome: "selected", optionId: "yes" } });
    expect(t.toAgent.find((m) => m.id === 77)?.result.outcome.optionId).toBe("yes");
    two.detach();

    const three = t.connect("phone-3");
    three.ask("session/load", load);
    await tick();
    expect(asked(three)).toHaveLength(0);
  });
});
