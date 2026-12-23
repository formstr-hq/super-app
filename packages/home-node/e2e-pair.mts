// End-to-end check of the phone flow against a running home node, entirely on
// this machine: an unpaired key is refused by the home relay; a "phone" pairs
// through the pair link, the three pictures and a confirm on the computer; then
// it opens the tunnel and asks the agent something over ACP.
//
//   tsx e2e-pair.mts <home-node-config.json>
//
// Uses only the node's own relay (from the pair link), so public relays don't
// matter. Exit code 0 means every step passed.
import { readFileSync } from "node:fs";

import { LocalSigner, NostrRuntime } from "@formstr/core";
import { connect, parsePairLink, requestPairing } from "@formstr/nostr-transport";
import { finalizeEvent, generateSecretKey, getPublicKey } from "nostr-tools";
import { useWebSocketImplementation } from "nostr-tools/pool";
import WebSocket from "ws";

useWebSocketImplementation(WebSocket);

const cfg = JSON.parse(readFileSync(process.argv[2], "utf8")) as {
  admin: { port?: number; token: string };
  relay?: { port?: number };
};
const admin = `http://127.0.0.1:${cfg.admin.port ?? 4577}`;
const localRelay = `ws://127.0.0.1:${cfg.relay?.port ?? 4578}`;
// The phone's relays: the node's own relay by default, or E2E_PHONE_RELAYS
// (e.g. only a public relay, to test the away-from-home path).
const phoneRelays = process.env.E2E_PHONE_RELAYS?.split(",") ?? [localRelay];
const auth = { authorization: `Bearer ${cfg.admin.token}`, "content-type": "application/json" };
const T0 = Date.now();
const step = (msg: string) => console.log(`+${((Date.now() - T0) / 1000).toFixed(1)}s ${msg}`);
const fail = (msg: string): never => {
  console.log(`❌ ${msg}`);
  process.exit(1);
};

async function api<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(admin + path, {
    method: body === undefined ? "GET" : "POST",
    headers: auth,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) fail(`${path} -> HTTP ${res.status}`);
  return (await res.json()) as T;
}

// 0. The admin API refuses calls without the token.
const noToken = await fetch(`${admin}/api/status`);
if (noToken.status !== 401) fail(`admin API without token answered ${noToken.status}, wanted 401`);
step("admin API refuses calls without the token");

// 1. The home relay refuses tunnel traffic from an unpaired key.
const stranger = generateSecretKey();
const nodeNpubHex = (await api<{ node: { npub: string } }>("/api/status")).node.npub;
const refused = await new Promise<string>((resolve) => {
  const ws = new WebSocket(localRelay);
  ws.on("open", () => {
    const e = finalizeEvent({ kind: 20050, created_at: Math.floor(Date.now() / 1000), tags: [["p", getPublicKey(stranger)]], content: "x" }, stranger);
    ws.send(JSON.stringify(["EVENT", e]));
  });
  ws.on("message", (m) => {
    const [type, , ok, why] = JSON.parse(m.toString()) as [string, string, boolean, string];
    if (type === "OK") {
      ws.close();
      resolve(ok ? "accepted" : why);
    }
  });
  ws.on("error", (e) => resolve(`error: ${e.message}`));
});
if (!refused.startsWith("blocked")) fail(`home relay let an unpaired key through (${refused})`);
step(`home relay refuses an unpaired key (${refused})`);

// 2. The computer makes a pair link (what the QR code shows).
const { link } = await api<{ link: string }>("/api/pair/start", {});
const parsed = parsePairLink(link) ?? fail(`not a pair link: ${link}`);
step(`pair link for ${nodeNpubHex.slice(0, 16)}… via ${parsed.relays.length} relays`);

// 3. The phone asks to pair; the computer sees the same three pictures and confirms.
const phoneSk = generateSecretKey();
const phone = new LocalSigner(phoneSk);
const runtime = new NostrRuntime();
(runtime.pool as unknown as { _WebSocket: unknown })._WebSocket = WebSocket;
const reachable = { ...parsed, relays: phoneRelays };
let phonePictures = "";
const pairing = requestPairing({
  runtime,
  signer: phone,
  link: reachable,
  name: "Test phone",
  platform: "android",
  timeoutMs: 30_000,
  onWaiting: (p) => (phonePictures = p.map((x) => x.emoji).join(" ")),
});
let computerPictures = "";
for (let i = 0; i < 50 && !computerPictures; i++) {
  await new Promise((r) => setTimeout(r, 200));
  const st = await api<{ pending: { pictures: Array<{ emoji: string }> } | null }>("/api/pair/status");
  if (st.pending) computerPictures = st.pending.pictures.map((x) => x.emoji).join(" ");
}
if (!computerPictures) fail("the computer never saw the phone's pair request");
if (computerPictures !== phonePictures) fail(`pictures differ: phone ${phonePictures}, computer ${computerPictures}`);
step(`both screens show ${phonePictures}`);
await api("/api/pair/confirm", { accept: true });
const result = await pairing;
if (!result.ok) fail(`pairing failed: ${result.reason}`);
step(`paired with ${result.nodeName}`);

const devices = (await api<{ devices: Array<{ name?: string }> }>("/api/status")).devices;
if (!devices.some((d) => d.name === "Test phone")) fail("the device list doesn't show the new phone");
step("the computer lists “Test phone” as a device");

// 4. The phone opens the tunnel and asks the agent something.
const duplex = await connect({ runtime, signer: phone, relays: phoneRelays }, { to: parsed.pubkey });
step("tunnel open");
const enc = new TextEncoder();
const dec = new TextDecoder();
const writer = duplex.writable.getWriter();
let id = 0;
let answer = "";
const pending = new Map<number, (m: { result?: { sessionId: string; stopReason: string }; error?: { message: string } }) => void>();
const send = (m: unknown) => writer.write(enc.encode(JSON.stringify(m) + "\n"));
const req = (method: string, params: unknown) => {
  const i = ++id;
  void send({ jsonrpc: "2.0", id: i, method, params });
  return new Promise<{ result?: { sessionId: string; stopReason: string }; error?: { message: string } }>((r) => pending.set(i, r));
};
void (async () => {
  const rd = duplex.readable.getReader();
  let buf = "";
  for (;;) {
    const { value, done } = await rd.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf("\n")) !== -1) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      const m = JSON.parse(line);
      if (m.id && pending.has(m.id) && !m.method) {
        pending.get(m.id)!(m);
        pending.delete(m.id);
      } else if (m.method === "session/update" && m.params.update.sessionUpdate === "agent_message_chunk")
        answer += m.params.update.content?.text ?? "";
      else if (m.method && m.id) void send({ jsonrpc: "2.0", id: m.id, result: { outcome: { outcome: "cancelled" } } });
    }
  }
})();
const init = await req("initialize", { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: "e2e-pair", version: "1" } });
if (init.error) fail(`initialize: ${init.error.message}`);
// "." = whatever folder the computer is set to; the phone doesn't decide.
const sn = await req("session/new", { cwd: ".", mcpServers: [] });
if (sn.error || !sn.result) fail(`session/new: ${sn.error?.message}`);
step("agent session started");
const pr = await req("session/prompt", {
  sessionId: sn.result!.sessionId,
  prompt: [{ type: "text", text: "What is your current working directory? Reply with only the absolute path, nothing else. Do not use tools." }],
});
if (pr.error) fail(`prompt: ${pr.error.message}`);
const expectedCwd = (cfg as { cwd?: string }).cwd;
step(`agent answered: ${JSON.stringify(answer.trim())}`);
if (expectedCwd && !answer.includes(expectedCwd)) fail(`agent is in the wrong folder (wanted ${expectedCwd})`);
await duplex.close();
console.log("✅ all steps passed");
process.exit(0);
