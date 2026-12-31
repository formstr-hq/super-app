import { describe, expect, it } from "vitest";

import { AcpClient, formRequestOf } from "./acpClient";
import { JsonRpcPeer, type RpcParams } from "./jsonrpc";

/** Two linked in-memory duplexes (a.writable -> b.readable and vice versa). */
function duplexPair() {
  const a2b = new TransformStream<Uint8Array, Uint8Array>();
  const b2a = new TransformStream<Uint8Array, Uint8Array>();
  return {
    a: { readable: b2a.readable, writable: a2b.writable },
    b: { readable: a2b.readable, writable: b2a.writable },
  };
}

/** A scripted ACP agent good enough to exercise the client. */
function fakeAgent(duplex: {
  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<Uint8Array>;
}) {
  const peer: JsonRpcPeer = new JsonRpcPeer(duplex, {
    requests: {
      initialize: () => ({ protocolVersion: 1, agentCapabilities: {} }),
      "session/new": () => ({ sessionId: "sess_1" }),
      "session/prompt": async (params: RpcParams) => {
        const sessionId = params.sessionId as string;
        const u = (update: RpcParams) => peer.notify("session/update", { sessionId, update });
        u({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Hello " } });
        u({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "world" } });
        u({
          sessionUpdate: "tool_call",
          toolCallId: "t1",
          title: "read file",
          kind: "read",
          status: "pending",
        });
        // ask permission, then finish the tool
        const outcome = await peer.request<{ outcome: { outcome: string; optionId?: string } }>(
          "session/request_permission",
          {
            sessionId,
            toolCall: { toolCallId: "t1" },
            options: [
              { optionId: "allow-once", name: "Allow", kind: "allow_once" },
              { optionId: "reject-once", name: "Reject", kind: "reject_once" },
            ],
          },
        );
        u({
          sessionUpdate: "tool_call_update",
          toolCallId: "t1",
          status: outcome.outcome.optionId === "allow-once" ? "completed" : "failed",
        });
        return { stopReason: "end_turn" };
      },
    },
  });
  return peer;
}

describe("AcpClient", () => {
  it("initializes, streams a turn, and handles a permission request", async () => {
    const { a, b } = duplexPair();
    fakeAgent(b);

    let message = "";
    const toolCalls: string[] = [];
    const toolUpdates: Array<{ id: string; status?: string }> = [];
    let permissionAsked = false;

    const client = new AcpClient(a, {
      onMessageChunk: (t) => {
        message += t;
      },
      onToolCall: (tc) => toolCalls.push(tc.toolCallId),
      onToolCallUpdate: (tc) => toolUpdates.push({ id: tc.toolCallId, status: tc.status }),
      onPermissionRequest: async (req) => {
        permissionAsked = true;
        expect(req.toolCallId).toBe("t1");
        return req.options.find((o) => o.kind === "allow_once")!.optionId;
      },
    });

    const sessionId = await client.connect("/home/me/project");
    expect(sessionId).toBe("sess_1");

    const stop = await client.prompt("hi");
    expect(stop).toBe("end_turn");
    expect(message).toBe("Hello world");
    expect(toolCalls).toEqual(["t1"]);
    expect(permissionAsked).toBe(true);
    expect(toolUpdates).toEqual([{ id: "t1", status: "completed" }]);

    await client.close();
  });

  it("cancels a permission request when the UI declines", async () => {
    const { a, b } = duplexPair();
    fakeAgent(b);
    const updates: Array<string | undefined> = [];
    const client = new AcpClient(a, {
      onToolCallUpdate: (tc) => updates.push(tc.status),
      onPermissionRequest: async () => null, // decline
    });
    await client.connect();
    await client.prompt("do it");
    expect(updates).toEqual(["failed"]);
    await client.close();
  });

  it("advertises form elicitation and sends the chosen answers back", async () => {
    const { a, b } = duplexPair();
    let initialize: RpcParams | undefined;
    let received: unknown;
    const peer = new JsonRpcPeer(b, {
      requests: {
        initialize: (params) => {
          initialize = params;
          return { protocolVersion: 1, agentCapabilities: {} };
        },
        "session/new": () => ({ sessionId: "sess_1" }),
        "session/prompt": async (params) => {
          received = await peer.request("elicitation/create", {
            sessionId: params.sessionId,
            toolCallId: "q.call",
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
                    { const: "red", title: "Red", description: "Warm" },
                    { const: "blue", title: "Blue", description: "Cool" },
                  ],
                },
                q0_custom: { type: "string", title: "Colour (other)" },
                q1: {
                  type: "array",
                  title: "Extras",
                  description: "Pick extras",
                  items: {
                    anyOf: [
                      { const: "a", title: "A" },
                      { const: "b", title: "B" },
                    ],
                  },
                },
              },
            },
          });
          return { stopReason: "end_turn" };
        },
      },
    });

    let asked: unknown;
    const client = new AcpClient(a, {
      onFormRequest: async (req) => {
        asked = req;
        return { q0: "blue", q0_custom: "green", q1: ["a", "b"] };
      },
    });
    await client.connect();
    await client.prompt("ask me");

    expect((initialize?.clientCapabilities as { elicitation?: unknown })?.elicitation).toEqual({
      form: {},
    });
    expect(asked).toMatchObject({
      sessionId: "sess_1",
      toolCallId: "q.call",
      message: "Questions",
    });
    const req = asked as {
      fields: Array<{
        key: string;
        kind: string;
        multiple?: boolean;
        allowOther?: boolean;
        options?: unknown[];
      }>;
    };
    expect(req.fields).toHaveLength(2);
    expect(req.fields[0]).toMatchObject({
      key: "q0",
      kind: "choice",
      multiple: false,
      allowOther: true,
      otherKey: "q0_custom",
    });
    expect(req.fields[0].options).toHaveLength(2);
    expect(req.fields[1]).toMatchObject({
      key: "q1",
      kind: "choice",
      multiple: true,
    });
    expect(received).toEqual({
      action: "accept",
      content: { q0: "blue", q0_custom: "green", q1: ["a", "b"] },
    });
    await client.close();
  });

  it("keeps required flags and maps numeric form fields", () => {
    const req = formRequestOf({
      requestedSchema: {
        type: "object",
        required: ["count"],
        properties: {
          count: { type: "integer", title: "Count" },
          ratio: { type: "number", title: "Ratio" },
          note: { type: "string", title: "Note" },
        },
      },
    });
    expect(req.fields[0]).toMatchObject({
      key: "count",
      kind: "number",
      integer: true,
      required: true,
    });
    expect(req.fields[1]).toMatchObject({ key: "ratio", kind: "number" });
    expect(req.fields[1].integer).toBeUndefined();
    expect(req.fields[2]).toMatchObject({ key: "note", kind: "text" });
    expect(req.fields[2].required).toBeUndefined();
  });

  it("cancels a form question when the UI dismisses it", async () => {
    const { a, b } = duplexPair();
    let received: unknown;
    const peer = new JsonRpcPeer(b, {
      requests: {
        initialize: () => ({ protocolVersion: 1, agentCapabilities: {} }),
        "session/new": () => ({ sessionId: "s1" }),
        "session/prompt": async () => {
          received = await peer.request("elicitation/create", {
            sessionId: "s1",
            mode: "form",
            message: "Questions",
            requestedSchema: {
              type: "object",
              properties: { q0: { type: "string", oneOf: [{ const: "yes", title: "Yes" }] } },
            },
          });
          return { stopReason: "end_turn" };
        },
      },
    });
    const client = new AcpClient(a, { onFormRequest: async () => null });
    await client.connect();
    await client.prompt("ask");
    expect(received).toEqual({ action: "cancel" });
    await client.close();
  });

  it("receives notifications and can fetch the ones it missed", async () => {
    const { a, b } = duplexPair();
    const peer = new JsonRpcPeer(b, {
      requests: {
        initialize: () => ({ protocolVersion: 1, agentCapabilities: {} }),
        "session/new": () => ({ sessionId: "s1" }),
        "session/prompt": () => {
          peer.notify("_karm/notification", {
            id: "n1",
            title: "Task done",
            body: "All green",
            at: 123,
            kind: "agent",
            sessionId: "s1",
          });
          peer.notify("_karm/notification_cleared", { notificationId: "n1" });
          return { stopReason: "end_turn" };
        },
        "_karm/notifications/list": () => ({
          notifications: [
            { id: "n0", title: "Older", at: 100, kind: "turn_done" },
            { id: "n1", title: "Task done", body: "All green", at: 123, kind: "agent" },
          ],
        }),
      },
    });
    void peer;
    const got: unknown[] = [];
    const cleared: string[] = [];
    const client = new AcpClient(a, {
      onNotification: (n) => got.push(n),
      onNotificationCleared: (id) => cleared.push(id),
    });
    await client.connect();
    await client.prompt("hi");
    expect(got).toEqual([
      {
        id: "n1",
        title: "Task done",
        body: "All green",
        at: 123,
        kind: "agent",
        sessionId: "s1",
      },
    ]);
    expect(cleared).toEqual(["n1"]);
    expect(await client.listNotifications()).toMatchObject([
      { id: "n0", title: "Older" },
      { id: "n1", title: "Task done", body: "All green" },
    ]);
    await client.close();
  });
});
