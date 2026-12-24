/* eslint-disable @typescript-eslint/no-explicit-any -- JSON-RPC messages */
// End-to-end check that agents publish Formstr Pages: starts the compiled home
// node (build:sidecar first) with a throwaway config, makes a project that keeps
// its docs on Pages, gives an agent a card, and opens the page it linked under
// another key. Publishes a small test page to public relays.
//
//   tsx e2e-pages.mts <agent id> [model]     e.g. claude-code-included, opencode
//
// HOME and PATH for the home node come from E2E_HOME and E2E_PATH, to test a
// computer without Node. PORT changes its ports, to run two at once.
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { LocalSigner, NostrRuntime } from "@formstr/core";
import { connect } from "@formstr/nostr-transport";
import { generateSecretKey, getPublicKey, nip19 } from "nostr-tools";
import { useWebSocketImplementation } from "nostr-tools/pool";
import WebSocket from "ws";

import { ensureAgentKey } from "./src/agentKey";
import { PAGES_COMMAND } from "./src/pagesTools";

useWebSocketImplementation(WebSocket);
const [agent, model] = process.argv.slice(2);
if (!agent) throw new Error("which agent?");
const triple = `${process.arch === "arm64" ? "aarch64" : "x86_64"}-${process.platform === "darwin" ? "apple-darwin" : "unknown-linux-gnu"}`;
const bin = (name: string) => resolve(`../app/src-tauri/binaries/${name}-${triple}`);
const T0 = Date.now();
const step = (msg: string) => console.log(`+${((Date.now() - T0) / 1000).toFixed(0)}s ${msg}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const work = mkdtempSync(join(tmpdir(), "karm-pages-"));
const folder = join(work, "project");
mkdirSync(folder);
// ASK=1: opencode asks before every tool, instead of allowing them all.
if (process.env.ASK)
  writeFileSync(join(folder, "opencode.json"), JSON.stringify({ permission: { "*": "ask" } }));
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
const request = async (method: string, params: unknown) => {
  const mine = ++id;
  const answer = new Promise<any>((r) => waiting.set(mine, r));
  void send({ jsonrpc: "2.0", id: mine, method, params });
  const m = await answer;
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
      if (m.id && !m.method) waiting.get(m.id)?.(m);
      else if (m.method === "session/request_permission") {
        // The person allows whatever else it asks; publishing must not be asked.
        const { title, kind } = m.params.toolCall;
        step(`asked: ${title} (${kind})`);
        if (/publish_page|read_page/.test(title)) finish(1, "publishing needed a permission");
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

await request("initialize", { protocolVersion: 1, clientCapabilities: {} });
const { project } = await request("_karm/projects/save", {
  project: { name: "Pages test", folder, docs: "pages" },
});
const p = { projectId: project.id };
const { card } = await request("_karm/board/add", {
  ...p,
  title: "Write a short note on why the sky is blue",
  description: "Three sentences in a markdown file, from what you already know. This is a test.",
});
await request("_karm/board/give", { ...p, cardId: card.id, agent });
step(`card given to ${agent}`);
// Open the conversation, so its other questions reach us.
const read = async () =>
  (await request("_karm/board/get", p)).cards.find((c: any) => c.id === card.id);
const { sessionId } = await read();
await request("session/load", { sessionId, cwd: folder, mcpServers: [] });
let now = await read();
for (let i = 0; i < 90 && now.column !== "review"; i++) {
  await sleep(2000);
  now = await read();
}
step(`card is in ${now.column}`);
for (const c of now.comments) step(`${c.name}: ${c.text}`);
const url = now.links.find((l: any) =>
  /^https:\/\/pages\.formstr\.app\/doc\//.test(l.target),
)?.target;
if (!url) finish(1, `no Pages link on the card: ${JSON.stringify(now.links)}`);
step(`linked: ${url}`);

// Someone else opens it.
const key = join(work, "other-key.json");
const other = ensureAgentKey(key).npub;
if (!existsSync(join(work, "agent-key.json"))) finish(1, "the home node made no agent key");
if (JSON.parse(readFileSync(join(work, "agent-key.json"), "utf8")).npub === other)
  finish(1, "same key");
const mcp = spawn(bin("karm-home-node"), [PAGES_COMMAND, key], {
  stdio: ["pipe", "pipe", "ignore"],
});
let out = "";
mcp.stdout.on("data", (d: Buffer) => (out += d));
const say = (m: object) => mcp.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n");
say({
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "e2e", version: "1" },
  },
});
say({ method: "notifications/initialized" });
say({ id: 2, method: "tools/call", params: { name: "read_page", arguments: { url } } });
for (let i = 0; i < 60 && !out.includes('"id":2'); i++) await sleep(500);
const page = JSON.parse(out.split("\n").find((l) => l.includes('"id":2')) ?? "{}").result;
mcp.kill();
if (!page || page.isError) finish(1, `the page doesn't open: ${out.slice(-500)}`);
step(`another key reads: ${page.content[0].text.slice(0, 200)}`);
// Don't leave the test in the person's list of conversations.
await request("_karm/delete_session", { sessionId });
console.log("✅ all steps passed");
finish(0);
