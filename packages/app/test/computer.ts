/**
 * For testing the app's side of a lost connection, with everything between it
 * and the agent real: relay, transport, home node hub. Only the agent is
 * pretend. (Outside src because it reaches into the other packages.)
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { LocalSigner } from "@formstr/core";
import { RelayLinks, listen } from "@formstr/nostr-transport";
import { generateSecretKey, getPublicKey, nip19 } from "nostr-tools";
import { afterEach, beforeEach, vi } from "vitest";

import { AcceptedMessages } from "../../home-node/src/acceptedMessages";
import type { Drive } from "../../home-node/src/driveFiles";
import type { HomeFiles } from "../../home-node/src/homeFiles";
import { AgentHub, type RpcMessage } from "../../home-node/src/hub";
import { connectDevice } from "../../home-node/src/hubBridge";
import { HomeNodeState } from "../../home-node/src/state";
import { LocalRelay, until } from "../../transport/test/localRelay";
import type * as StoreModule from "../src/karm/agentStore";
import type * as OutboxModule from "../src/karm/outbox";

const cleanups: Array<() => unknown> = [];
export let relay: LocalRelay;
let app: typeof StoreModule;
export let outbox: typeof OutboxModule;
let hidden = false;

/** The computer: a home node that can crash and start again, and its agent. */
export class Computer {
  startupError?: string;
  starts = 0;
  private readonly secret = generateSecretKey();
  readonly npub = nip19.npubEncode(getPublicKey(this.secret));
  private readonly file = join(
    (() => {
      const dir = mkdtempSync(join(tmpdir(), "karm-reconnect-"));
      cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
      return dir;
    })(),
    "accepted.json",
  );
  /** What the agent was told, by conversation. On disk, so a restart keeps it. */
  readonly transcripts = new Map<string, string[]>();
  readonly loads: string[] = [];
  /** Don't finish turns. */
  busy = false;
  /** An older Karm, from before messages had ids. */
  old = false;
  /** Everything the computer sends gets lost. */
  mute = false;
  /** Conversations whose running turn was cancelled. */
  readonly cancels: string[] = [];
  private pendingPrompts: Array<{ sessionId: string; answer: (result: unknown) => void }> = [];
  private agentToHub: (m: RpcMessage) => void = () => {};
  private questionSeq = 0;
  private questionAnswers = new Map<string | number, (m: RpcMessage) => void>();
  private stopNow: (() => void) | null = null;
  hub: AgentHub | null = null;
  phone = "";
  /** The person's Drive, as agents here reach it. */
  drive?: Drive;
  /** Its files, as the person's devices see them. */
  files?: HomeFiles;
  private token = "";

  /** The agent asks a question (ACP elicitation/create); resolves with the device's answer. */
  askQuestion(sessionId: string, params: Record<string, unknown> = {}): Promise<RpcMessage> {
    const id = `q${++this.questionSeq}`;
    const answer = new Promise<RpcMessage>((resolve) => this.questionAnswers.set(id, resolve));
    this.agentToHub({
      jsonrpc: "2.0",
      id,
      method: "elicitation/create",
      params: { sessionId, mode: "form", message: "Questions", ...params },
    });
    return answer;
  }

  /** The agent uses one of Karm's tools; what it's told. */
  async useTool(name: string, args: object = {}): Promise<string> {
    const params = { name, arguments: args };
    const msg = { jsonrpc: "2.0", id: 1, method: "tools/call", params };
    const answer = (await this.hub!.mcp(this.token, msg)) as RpcMessage;
    return answer.result.content[0].text as string;
  }

  get prompts(): string[] {
    return [...this.transcripts.values()].flat();
  }

  start(): this {
    const links = new RelayLinks({ timing: { retry: [50, 100, 200] } });
    const signer = new LocalSigner(this.secret);
    const listener = listen({ runtime: links, signer, relays: [relay.url] }, () => true);
    const hub = new AgentHub({
      agents: () => [{ id: "claude", name: "Claude", start: () => this.agent() }],
      workFolder: () => "/w",
      accepted: new AcceptedMessages(this.file),
      mcpUrl: "http://127.0.0.1:1/mcp",
      drive: this.drive,
      files: this.files,
    });
    this.hub = hub;
    listener.onConnection((duplex) => {
      const writer = duplex.writable.getWriter();
      const decode = new TextDecoder();
      const encode = new TextEncoder();
      const filter = new TransformStream<Uint8Array, Uint8Array>({
        transform: (chunk, out) => {
          if (this.mute) return;
          out.enqueue(
            this.old
              ? encode.encode(decode.decode(chunk).replace(/,"messageIds":true/, ""))
              : chunk,
          );
        },
      });
      void filter.readable
        .pipeTo(new WritableStream({ write: (c) => writer.write(c) }))
        .catch(() => {});
      connectDevice(
        { ...duplex, peer: duplex.peer, closed: duplex.closed, writable: filter.writable },
        hub,
        new HomeNodeState(),
        "Pixel 9",
      );
    });
    void listener.announce([this.phone].filter(Boolean));
    this.stopNow = () => links.close();
    return this;
  }

  /** Finish turns left pending because `busy` was set (one conversation, or all). */
  finishTurn(sessionId?: string): void {
    const remaining: typeof this.pendingPrompts = [];
    for (const p of this.pendingPrompts) {
      if (sessionId && p.sessionId !== sessionId) remaining.push(p);
      else p.answer({ stopReason: "end_turn" });
    }
    this.pendingPrompts = remaining;
  }

  /** Gone without a word. */
  crash(): void {
    this.stopNow?.();
    this.stopNow = null;
  }

  private agent() {
    let toHub: (m: RpcMessage) => void = () => {};
    const say = (sessionId: string, kind: string, text: string) =>
      toHub({
        method: "session/update",
        params: { sessionId, update: { sessionUpdate: kind, content: { type: "text", text } } },
      });
    return {
      pid: 1,
      onMessage: (h: typeof toHub) => {
        toHub = h;
        this.agentToHub = h;
      },
      onExit() {},
      stop() {},
      send: (m: RpcMessage) =>
        queueMicrotask(() => {
          if (
            m.method === undefined &&
            m.id !== undefined &&
            m.id !== null &&
            this.questionAnswers.has(m.id)
          ) {
            const done = this.questionAnswers.get(m.id)!;
            this.questionAnswers.delete(m.id);
            done(m);
            return;
          }
          const id = m.params?.sessionId as string;
          const answer = (result: unknown) => toHub({ id: m.id, result });
          if (m.method === "initialize")
            return answer({ agentCapabilities: { mcpCapabilities: { http: true } } });
          const [karm] = m.params?.mcpServers ?? [];
          if (karm) this.token = karm.headers[0].value.replace("Bearer ", "");
          if (m.method === "session/new") {
            this.starts++;
            if (this.startupError)
              return toHub({
                id: m.id,
                error: {
                  code: -32603,
                  message: "Internal error",
                  data: { details: this.startupError },
                },
              });
            const sessionId = `s${this.transcripts.size + 1}`;
            this.transcripts.set(sessionId, []);
            return answer({ sessionId });
          }
          if (m.method === "session/load") {
            const said = this.transcripts.get(id);
            if (!said) return toHub({ id: m.id, error: { code: 1, message: "no such session" } });
            this.loads.push(id);
            for (const text of said) {
              say(id, "user_message_chunk", text);
              say(id, "agent_message_chunk", `re: ${text}`);
            }
            return answer({});
          }
          if (m.method === "session/prompt") {
            const text = m.params.prompt[0].text as string;
            this.transcripts.get(id)!.push(text);
            say(id, "agent_message_chunk", `re: ${text}`);
            if (!this.busy) answer({ stopReason: "end_turn" });
            else this.pendingPrompts.push({ sessionId: id, answer });
          }
          if (m.method === "session/cancel") {
            this.cancels.push(id);
            const remaining: typeof this.pendingPrompts = [];
            for (const p of this.pendingPrompts) {
              if (p.sessionId === id) p.answer({ stopReason: "cancelled" });
              else remaining.push(p);
            }
            this.pendingPrompts = remaining;
          }
        }),
    };
  }
}

/** Open the app, as if for the first time since it was closed. */
export async function openApp() {
  vi.resetModules();
  app = await import("../src/karm/agentStore");
  outbox = await import("../src/karm/outbox");
  const stop = app.watchConnection();
  const { getTransportRuntime } = await import("../src/ai/acp/homeNode");
  const runtime = getTransportRuntime();
  let closed = false;
  /** Android ends the app: no goodbye, and everything in memory is gone. */
  const close = () => {
    if (closed) return;
    closed = true;
    stop();
    runtime.close();
  };
  cleanups.push(close);
  return { close, runtime };
}

async function pairWith(computer: Computer) {
  const { saveHomeNode } = await import("../src/karm/homeNodeLink");
  const { getTransportIdentity } = await import("../src/ai/acp/transportIdentity");
  computer.phone = getTransportIdentity().pubkey;
  saveHomeNode({ npub: computer.npub, relays: [relay.url], name: "studio-pc", cwd: "." });
}

export const state = () => app.useAgentStore.getState();
export const ready = () => until(() => state().status === "ready", 10_000);
export const said = () =>
  state().items.flatMap((it) => (it.kind === "user" ? [{ text: it.text, unsent: it.unsent }] : []));
export const look = (seen: boolean) => {
  hidden = !seen;
  document.dispatchEvent(new Event("visibilitychange"));
};

beforeEach(async () => {
  localStorage.clear();
  hidden = false;
  vi.spyOn(console, "log").mockImplementation(() => {}); // the home node's log
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() =>
    hidden ? "hidden" : "visible",
  );
  relay = await new LocalRelay().start();
  cleanups.push(() => relay.stop());
});
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

/** Another computer this device knows, but isn't connected to. */
export async function another(name: string) {
  const computer = new Computer().start();
  cleanups.push(() => computer.crash());
  const { rememberHomeNode } = await import("../src/karm/homeNodeLink");
  const link = { npub: computer.npub, relays: [relay.url], name, cwd: "." };
  rememberHomeNode(link);
  return { computer, link };
}

export async function connected(drive?: Drive, files?: HomeFiles) {
  const computer = new Computer();
  computer.drive = drive;
  computer.files = files;
  const phone = await openApp();
  await pairWith(computer);
  computer.start();
  cleanups.push(() => computer.crash());
  void state().connect();
  await ready();
  return { computer, phone };
}
