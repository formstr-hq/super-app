import { afterEach, describe, expect, it, vi } from "vitest";

import { AcpClient } from "../ai/acp/acpClient";
import { usableRelays } from "../ai/acp/homeNode";
import { JsonRpcPeer, type RpcParams } from "../ai/acp/jsonrpc";

import { isBookkeeping, toolTitle } from "./agentStore";
import { routeKind } from "./connectionStats";
import { projectIntro } from "./projects";

function duplexPair() {
  const a2b = new TransformStream<Uint8Array, Uint8Array>();
  const b2a = new TransformStream<Uint8Array, Uint8Array>();
  return {
    a: { readable: b2a.readable, writable: a2b.writable },
    b: { readable: a2b.readable, writable: b2a.writable },
  };
}

const MODEL = {
  id: "model",
  name: "Model",
  category: "model",
  type: "select",
  currentValue: "opus",
  options: [
    { value: "opus", name: "Opus" },
    { value: "sonnet", name: "Sonnet" },
  ],
};

/** An agent behind a Karm home node: lists, loads (with replay) and live notes. */
function hubLikeAgent(duplex: ReturnType<typeof duplexPair>["b"]) {
  const peer: JsonRpcPeer = new JsonRpcPeer(duplex, {
    requests: {
      initialize: () => ({
        protocolVersion: 1,
        agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} } },
      }),
      "session/list": () => ({
        sessions: [
          { sessionId: "old", cwd: "/w", title: "Old", updatedAt: "2026-12-01T00:00:00Z" },
          {
            sessionId: "new",
            cwd: "/w",
            title: "New",
            updatedAt: "2026-12-23T00:00:00Z",
            _meta: { karm: { sessionId: "new", busy: true, devices: ["Pixel"], waiting: false } },
          },
        ],
      }),
      "session/load": (params: RpcParams) => {
        const u = (update: RpcParams, extra: RpcParams = {}) =>
          peer.notify("session/update", { sessionId: params.sessionId, update, ...extra });
        u({ sessionUpdate: "user_message_chunk", content: { type: "text", text: "hi" } });
        u({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "hello" } });
        // Another conversation's output must not leak into this one.
        peer.notify("session/update", {
          sessionId: "other",
          update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "x" } },
        });
        return { configOptions: [MODEL] };
      },
      "session/set_config_option": (params: RpcParams) => ({
        configOptions: [{ ...MODEL, currentValue: params.value }],
      }),
    },
  });
  return peer;
}

describe("conversations over ACP", () => {
  it("lists newest first with live info, opens with replay, changes the model", async () => {
    const { a, b } = duplexPair();
    hubLikeAgent(b);
    const said: string[] = [];
    const live: unknown[] = [];
    const client = new AcpClient(a, {
      onUserChunk: (t) => said.push(`you: ${t}`),
      onMessageChunk: (t) => said.push(`agent: ${t}`),
      onLive: (l) => live.push(l),
    });
    await client.initialize();
    expect(client.capabilities).toEqual({ loadSession: true, list: true });

    const list = await client.listSessions();
    expect(list.map((s) => s.sessionId)).toEqual(["new", "old"]);
    expect(list[0].live).toMatchObject({ busy: true, devices: ["Pixel"] });

    const opened = await client.loadSession("new", "/w");
    expect(said).toEqual(["you: hi", "agent: hello"]);
    expect(opened.configOptions[0].currentValue).toBe("opus");
    expect(client.currentSession).toBe("new");

    const options = await client.setConfigOption("model", "sonnet");
    expect(options[0].currentValue).toBe("sonnet");
  });
});

describe("relays a page can use", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("drops unencrypted relays on a secure web page, except this machine's", () => {
    vi.stubGlobal("location", { protocol: "https:" });
    expect(
      usableRelays(["ws://192.168.0.15:4578", "ws://127.0.0.1:4578", "wss://relay.formstr.app"]),
    ).toEqual(["ws://127.0.0.1:4578", "wss://relay.formstr.app"]);
  });

  it("keeps them all on plain http (and in the apps)", () => {
    vi.stubGlobal("location", { protocol: "http:" });
    expect(usableRelays(["ws://192.168.0.15:4578"])).toEqual(["ws://192.168.0.15:4578"]);
  });
});

describe("routes", () => {
  it("names where a relay is", () => {
    expect(routeKind("ws://127.0.0.1:4578")).toBe("this-computer");
    expect(routeKind("ws://192.168.0.15:4578")).toBe("home-network");
    expect(routeKind("ws://10.0.0.3:4578")).toBe("home-network");
    expect(routeKind("ws://drogon.local:4578")).toBe("home-network");
    expect(routeKind("wss://relay.formstr.app")).toBe("public");
  });
});

describe("transcript bookkeeping", () => {
  it("hides Claude Code's own notes but keeps what you said", () => {
    expect(isBookkeeping("<command-name>/clear</command-name>")).toBe(true);
    expect(isBookkeeping("<system-reminder>x</system-reminder>")).toBe(true);
    expect(isBookkeeping("Fix the <Button> in the header")).toBe(false);
    expect(toolTitle("mcp__karm__move_card")).toBe("Board: move card");
    expect(toolTitle("mcp__other__move_card")).toBe("mcp__other__move_card");
  });
});

describe("projectIntro", () => {
  const base = { id: "p", conversations: [], createdAt: "", updatedAt: "" };

  it("tells the agent about the project, and never shows as something you said", () => {
    const intro = projectIntro({
      ...base,
      name: "Karm",
      goal: "Ship it",
      folder: "/w",
      context: "CONTEXT.md",
    });
    expect(intro).toContain('"Karm"');
    expect(intro).toContain("Ship it");
    expect(intro).toContain("read CONTEXT.md");
    expect(isBookkeeping(intro)).toBe(true);
    expect(projectIntro({ ...base, name: "Taxes" })).not.toMatch(/undefined|read/);
  });
});
