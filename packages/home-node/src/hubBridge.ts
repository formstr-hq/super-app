import { spawn } from "node:child_process";
import { Readable } from "node:stream";

import type { NostrDuplex } from "@formstr/nostr-transport";
import { nip19 } from "nostr-tools";

import { agentSpawnOptions, agentStarted, stopAgent } from "./agents.js";
import type { HarnessConfig } from "./config.js";
import type { AgentHub, AgentLink, RpcMessage } from "./hub.js";
import type { HomeNodeState } from "./state.js";

/** Split a byte stream into newline-delimited JSON messages. */
async function readMessages(
  stream: ReadableStream<Uint8Array>,
  onMessage: (msg: RpcMessage) => void,
  onBytes?: (n: number) => void,
): Promise<void> {
  const decoder = new TextDecoder();
  const reader = stream.getReader();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    onBytes?.(value.byteLength);
    buffer += decoder.decode(value, { stream: true });
    let nl: number;
    while ((nl = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (!line) continue;
      try {
        onMessage(JSON.parse(line) as RpcMessage);
      } catch {
        /* not JSON: an agent logging to stdout */
      }
    }
  }
}

const encoder = new TextEncoder();
const encode = (msg: RpcMessage) => encoder.encode(JSON.stringify(msg) + "\n");

/** Start an ACP agent process and speak JSON-RPC to it over stdio. */
export function startAgentProcess(harness: HarnessConfig, log: (s: string) => void): AgentLink {
  // Who may use this computer is decided with this token, so agents don't get it.
  const { HOME_NODE_ADMIN_TOKEN: _, ...env } = process.env;
  const child = spawn(harness.command, harness.args ?? [], {
    cwd: harness.cwd,
    env: { ...env, ...harness.env },
    // Not "inherit": an agent holding the node's own output open would hide the
    // node exiting from the desktop app (which restarts it).
    stdio: ["pipe", "pipe", "pipe"],
    ...agentSpawnOptions,
  });
  agentStarted(child);
  child.stderr?.on("data", (d: Buffer) => process.stderr.write(d));
  child.stdin?.on("error", () => {});
  log(`agent "${harness.command}" started (pid ${child.pid})`);

  let onMessage: (msg: RpcMessage) => void = () => {};
  const exitHandlers: Array<() => void> = [];
  let exited = false;
  const exit = () => {
    if (exited) return;
    exited = true;
    for (const h of exitHandlers) h();
  };
  child.on("exit", (code) => {
    log(`agent exited (code ${code})`);
    exit();
  });
  child.on("error", (err) => {
    log(`agent failed to start: ${err.message}`);
    exit();
  });
  void readMessages(Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>, (m) =>
    onMessage(m),
  ).catch(() => {});

  return {
    pid: child.pid ?? null,
    send(msg) {
      if (!exited) child.stdin.write(encode(msg));
    },
    onMessage(h) {
      onMessage = h;
    },
    onExit(h) {
      exitHandlers.push(h);
    },
    stop() {
      stopAgent(child);
    },
  };
}

/** Connect a device's tunnel to the shared agent. */
export function connectDevice(
  duplex: NostrDuplex,
  hub: AgentHub,
  state: HomeNodeState,
  deviceName: string,
): void {
  const id = `${duplex.peer.slice(0, 12)}-${Date.now().toString(36)}`;
  const writer = duplex.writable.getWriter();
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    void duplex.close().catch(() => {});
  };

  const handle = hub.attach({
    id,
    name: deviceName,
    peer: duplex.peer,
    send(msg) {
      if (closed) return;
      const bytes = encode(msg);
      state.countOut(id, bytes.byteLength);
      writer.write(bytes).catch(close);
    },
    close,
  });

  state.register(
    {
      id,
      peerHex: duplex.peer,
      peerNpub: nip19.npubEncode(duplex.peer),
      pid: hub.agentPid,
      startedAt: Date.now(),
      bytesIn: 0,
      bytesOut: 0,
      status: "active",
    },
    close,
  );
  console.log(`[${id}] ${deviceName} connected`);

  void readMessages(duplex.readable, handle.receive, (n) => state.countIn(id, n))
    .catch(() => {})
    .finally(close);
  void duplex.closed.then(() => {
    closed = true;
    console.log(`[${id}] ${deviceName} disconnected`);
    handle.detach();
    state.close(id);
  });
}
