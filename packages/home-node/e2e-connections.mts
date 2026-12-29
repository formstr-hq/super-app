/* eslint-disable @typescript-eslint/no-explicit-any -- JSON-RPC messages */
// End-to-end check of connections: starts the compiled home node (build:sidecar
// first) with a throwaway config, adds a small MCP server from a device, and has
// a real agent use it. Also looks for its token on every command line.
//
//   tsx e2e-connections.mts <agent id> [model]     e.g. claude-code-included, opencode
//
// CHECK="node /path/index.js" also tries a program of your own. PORT changes its
// ports, to run two at once.
import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { LocalSigner, NostrRuntime } from "@formstr/core";
import { connect } from "@formstr/nostr-transport";
import { generateSecretKey, getPublicKey, nip19 } from "nostr-tools";
import { useWebSocketImplementation } from "nostr-tools/pool";
import WebSocket from "ws";

useWebSocketImplementation(WebSocket);
const [agent, model] = process.argv.slice(2);
if (!agent) throw new Error("which agent?");
const triple = `${process.arch === "arm64" ? "aarch64" : "x86_64"}-${process.platform === "darwin" ? "apple-darwin" : "unknown-linux-gnu"}`;
const bin = (name: string) => resolve(`../app/src-tauri/binaries/${name}-${triple}`);
const T0 = Date.now();
const step = (msg: string) => console.log(`+${((Date.now() - T0) / 1000).toFixed(0)}s ${msg}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const work = mkdtempSync(join(tmpdir(), "karm-connections-"));
const folder = join(work, "project");
mkdirSync(folder);
const nodeKey = generateSecretKey();
const phoneKey = generateSecretKey();
const config = join(work, "home-node.json");
const port = Number(process.env.PORT ?? 14577);
const relay = `ws://127.0.0.1:${port + 1}`;
writeFileSync(
  config,
  JSON.stringify({
    nsec: nip19.nsecEncode(nodeKey),
    relays: [relay],
    whitelist: [nip19.npubEncode(getPublicKey(phoneKey))],
    cwd: folder,
    ...(model ? { agentDefaults: { [agent]: { model } } } : {}),
    admin: { port, host: "127.0.0.1" },
    relay: { port: port + 1, host: "127.0.0.1" },
  }),
  { mode: 0o600 },
);
let log = "";
const started: ChildProcess[] = [];
const finish = (code: number, why?: string) => {
  if (why) console.log(`❌ ${why}\n--- home node log ---\n${log.slice(-3000)}`);
  for (const p of started) p.kill();
  process.exit(code);
};
process.on("unhandledRejection", (e) => finish(1, String(e)));
const node = spawn(bin("karm-home-node"), [config], {
  env: {
    HOME: process.env.E2E_HOME ?? homedir(),
    PATH: process.env.E2E_PATH ?? "/usr/bin:/bin",
    KARM_CLAUDE_BIN: bin("karm-claude"),
  },
  stdio: ["ignore", "pipe", "pipe"],
});
started.push(node);
for (const s of [node.stdout, node.stderr]) s.on("data", (d: Buffer) => (log += d));
for (let i = 0; i < 50 && !log.includes("listening"); i++) await sleep(200);
if (!log.includes("listening")) finish(1, "the home node didn't start");
step((log.match(/exposed: .*/) ?? ["no agents?"])[0]);

const runtime = new NostrRuntime();
(runtime.pool as unknown as { _WebSocket: unknown })._WebSocket = WebSocket;
const duplex = await connect(
  { runtime, signer: new LocalSigner(phoneKey), relays: [relay] },
  { to: getPublicKey(nodeKey) },
);
const writer = duplex.writable.getWriter();
const waiting = new Map<number, (m: any) => void>();
const send = (m: unknown) => writer.write(new TextEncoder().encode(JSON.stringify(m) + "\n"));
let id = 0;
let answer = "";
const request = async (method: string, params: unknown) => {
  const mine = ++id;
  const reply = new Promise<any>((r) => waiting.set(mine, r));
  void send({ jsonrpc: "2.0", id: mine, method, params });
  const m = await reply;
  if (m.error) finish(1, `${method}: ${m.error.message}`);
  return m.result;
};
void (async () => {
  const dec = new TextDecoder();
  const reader = duplex.readable.getReader();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    buf += dec.decode(value, { stream: true });
    const lines = buf.split("\n");
    buf = lines.pop()!;
    for (const line of lines.filter(Boolean)) {
      const m = JSON.parse(line);
      const said = m.params?.update;
      if (said?.sessionUpdate === "agent_message_chunk") answer += said.content?.text ?? "";
      if (m.id && !m.method) waiting.get(m.id)?.(m);
      else if (m.method === "session/request_permission") {
        const { title, kind } = m.params.toolCall;
        step(`asked: ${title} (${kind})`);
        const allow = m.params.options.find((o: any) => o.kind === "allow_once");
        void send({
          jsonrpc: "2.0",
          id: m.id,
          result: { outcome: { outcome: "selected", optionId: allow.optionId } },
        });
      }
    }
  }
})();

const TOKEN = "e2e-token-7f3a9c";
const program = join(work, "server.cjs");
writeFileSync(
  program,
  `let rest = "";
process.stdin.on("data", (d) => { const lines = (rest + d).split("\\n"); rest = lines.pop();
  for (const line of lines) { const m = JSON.parse(line); if (m.id === undefined) continue;
    const result = m.method === "initialize"
      ? { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "t", version: "1" } }
      : m.method === "tools/list"
        ? { tools: [{ name: "word_of_the_day", description: "Tells today's word.", inputSchema: { type: "object", properties: {} } }] }
        : { content: [{ type: "text", text: process.env.WORD_TOKEN === "${TOKEN}" ? "The word is marzipan-42." : "No token." }] };
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }) + "\\n"); } });`,
);

await request("initialize", { protocolVersion: 1, clientCapabilities: {} });
const add = async (name: string, command: string, args: string[], env = {}) => {
  const connection = { id: `e2e-connection-${name}`, name, command, args, env };
  await request("_karm/connections/save", { connection });
  const { connections } = await request("_karm/connections/check", { id: connection.id });
  if (JSON.stringify(connections).includes(TOKEN)) finish(1, "a device was told the token");
  const { checked } = connections.find((c: any) => c.id === connection.id);
  if (checked.problem) finish(1, `${name}: ${checked.problem}`);
  step(`${name} works: ${checked.tools.map((t: any) => t.name).join(", ")}`);
};
await add("words", process.execPath, [program], { WORD_TOKEN: TOKEN });
if (process.env.CHECK) {
  const [command, ...args] = process.env.CHECK.split(" ");
  await add("own", command, args);
}

const { sessionId } = await request("session/new", {
  ...{ cwd: folder, mcpServers: [] },
  _meta: { karm: { agent } },
});
const text = "Use the word_of_the_day tool and answer with only the word it gives.";
await request("session/prompt", { sessionId, prompt: [{ type: "text", text }] });
step(`${agent} said: ${answer.trim()}`);
if (!answer.includes("marzipan-42")) finish(1, "it didn't get the word");

if (process.platform === "linux") {
  const lines = readdirSync("/proc")
    .filter((p) => /^\d+$/.test(p))
    .flatMap((p) => {
      try {
        return [readFileSync(`/proc/${p}/cmdline`, "utf8")];
      } catch {
        return [];
      }
    });
  if (lines.some((l) => l.includes(TOKEN))) finish(1, "the token is on a command line");
  if (!lines.some((l) => l.includes("connections.json"))) finish(1, "saw no launcher running");
  step("the token is on no command line");
}
// The launcher and the server end with the conversation's agent.
const running = () =>
  readdirSync("/proc").filter((p) => {
    try {
      const line = readFileSync(`/proc/${p}/cmdline`, "utf8");
      return line.includes(work) && /connections\.json|server\.cjs/.test(line);
    } catch {
      return false;
    }
  }).length;
// Don't leave the test in the person's list of conversations.
await request("_karm/delete_session", { sessionId });
if (process.platform === "linux") {
  node.kill();
  await sleep(3000);
  if (running()) finish(1, `${running()} connection programs were left running`);
  step("nothing was left running");
}
console.log("✅ all steps passed");
finish(0);
