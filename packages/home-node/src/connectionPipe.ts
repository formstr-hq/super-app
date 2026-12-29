/**
 * Being a connection: an agent starts `karm-home-node connection <file> <id>`,
 * and this starts or calls the real MCP server and passes messages both ways.
 */
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";

import { readConnections, type Connection } from "./connections.js";

export interface Checked {
  tools?: Array<{ name: string; description?: string }>;
  /** Why it couldn't be used. */
  problem?: string;
}

/** The first `npx` of a package downloads it. */
const CHECK_MS = 90_000;
const MAX_TOOLS = 200;
const MAX_LOG = 64_000;
/** Claude Code kills a server 400 ms after asking it to stop. */
const HURRY_MS = 250;

/** A README's "~/x" and "$HOME/x", which only a shell would fill in. */
const atHome = (text: string) =>
  text.replace(/^~(?=$|[/\\])/, () => homedir()).replace(/\$(HOME\b|\{HOME\})/g, () => homedir());

/** The way to the real server. `heard` gets what a program writes to its log. */
function reach(
  c: Connection,
  { env = process.env, cwd, heard }: Surroundings & { heard?: (text: string) => void } = {},
): Transport {
  if (c.url) {
    const url = new URL(c.url);
    const requestInit = { headers: c.headers };
    const sse = c.transport ? c.transport === "sse" : /\/sse\/?$/.test(url.pathname);
    return sse
      ? new SSEClientTransport(url, { requestInit })
      : new StreamableHTTPClientTransport(url, { requestInit });
  }
  // The first is only about our own program; with the second, a program could
  // decide who may use this computer.
  const { BUN_BE_BUN: _ours, HOME_NODE_ADMIN_TOKEN: _admin, ...rest } = env;
  const own = Object.entries(c.env ?? {}).map(([name, value]) => [name, atHome(value)]);
  const transport = new StdioClientTransport({
    command: atHome(c.command!),
    args: c.args?.map(atHome),
    env: { ...(rest as Record<string, string>), ...Object.fromEntries(own) },
    cwd,
    stderr: heard ? "pipe" : "inherit",
  });
  if (heard) transport.stderr?.on("data", (d: Buffer) => heard(String(d)));
  return transport;
}

interface Surroundings {
  env?: NodeJS.ProcessEnv;
  cwd?: string;
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A program and all it started: `npx` runs the real server two steps down. */
function family(pid: number): number[] {
  const { stdout } = spawnSync("ps", ["-A", "-o", "pid=,ppid="], { encoding: "utf8" });
  const all = (stdout ?? "").split("\n").map((l) => l.trim().split(/\s+/).map(Number));
  const found = [pid];
  // Grows while it's gone through.
  for (const parent of found)
    for (const [child, of] of all) if (of === parent && !found.includes(child)) found.push(child);
  return found;
}

function signal(pids: number[], what: "SIGTERM" | "SIGKILL"): void {
  for (const pid of pids)
    try {
      process.kill(pid, what);
    } catch {
      /* gone already */
    }
}

/**
 * Stop a server, and whatever it started. It first gets to stop by itself,
 * until there's no time: an agent that has asked us to stop kills us soon after.
 */
async function stop(
  server: Transport,
  hurry: Promise<void> = new Promise(() => {}),
): Promise<void> {
  const pid = server instanceof StdioClientTransport ? server.pid : null;
  if (!pid) return void (await server.close().catch(() => {}));
  if (process.platform === "win32") {
    await Promise.race([server.close().catch(() => {}), hurry]);
    spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true });
    return;
  }
  const pids = family(pid);
  const closing = server.close().catch(() => {});
  const rushed = await Promise.race([hurry.then(() => true), closing.then(() => false)]);
  if (rushed) {
    signal(pids, "SIGTERM");
    await wait(HURRY_MS);
  }
  signal(pids, "SIGKILL");
}

/** Start or call it once and ask which tools it has. Never throws. */
export async function checkConnection(
  c: Connection,
  around: Surroundings = {},
  limitMs = CHECK_MS,
): Promise<Checked> {
  let log = "";
  const client = new Client({ name: "karm", version: "1" });
  const server = reach(c, { ...around, heard: (t) => (log = recent(log + t)) });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`It didn't answer within ${Math.round(limitMs / 1000)} seconds.`)),
      limitMs,
    );
  });
  const ask = async () => {
    // Otherwise the SDK gives up by itself after a minute.
    const options = { timeout: limitMs + 1000 };
    await client.connect(server, options);
    const { tools } = await client.listTools(undefined, options);
    return tools.slice(0, MAX_TOOLS).map((t) => ({
      name: t.name,
      ...(t.description && { description: t.description.slice(0, 300) }),
    }));
  };
  const asking = ask();
  asking.catch(() => {});
  try {
    return { tools: await Promise.race([asking, late]) };
  } catch (e) {
    return { problem: explain(e, c, log) };
  } finally {
    clearTimeout(timer);
    await stop(server);
  }
}

/** Only whole lines are left out, so a token is never cut into something we wouldn't recognise. */
function recent(log: string): string {
  if (log.length <= MAX_LOG) return log;
  const from = log.indexOf("\n", log.length - MAX_LOG);
  return from < 0 ? "" : log.slice(from + 1);
}

function explain(e: unknown, c: Connection, log: string): string {
  const { message = String(e), code } = e as { message?: string; code?: unknown };
  if (code === "ENOENT") return `There's no program called "${c.command}" on this computer.`;
  if (code === 401 || code === 403 || /unauthorized|\b40[13]\b/i.test(message))
    return "It refused the sign-in. Check the token. Servers that need a sign-in page don't work yet.";
  // Hidden before anything is cut off: part of a token is still a secret.
  const said = hide(log, c).trim().split("\n").slice(-6).join("\n");
  return [hide(message, c), said].filter(Boolean).join("\n").slice(0, 1500);
}

/** Programs like to repeat the token they didn't like. */
function hide(text: string, { env, headers }: Connection): string {
  return Object.values({ ...env, ...headers })
    .flatMap((v) => [v, v.replace(/^\w+ /, "")])
    .filter((v) => v.length >= 6)
    .sort((a, b) => b.length - a.length)
    .reduce((t, v) => t.replaceAll(v, "•••"), text);
}

/** Be the connection, on stdin and stdout, until the agent closes it. */
export async function runConnection(file?: string, id?: string): Promise<void> {
  const connection = file && readConnections(file).connections.find((c) => c.id === id);
  if (!connection) throw new Error("That connection isn't in Karm any more.");
  if (!connection.on) throw new Error("That connection is turned off in Karm.");
  const server = reach(connection);
  await pipe(new StdioServerTransport(), server);
}

/** Pass messages between an agent and a server until either is gone. */
export async function pipe(agent: Transport, server: Transport): Promise<void> {
  let over: () => void;
  const done = new Promise<void>((r) => (over = r));
  let rush: () => void;
  const hurry = new Promise<void>((r) => (rush = r));
  const told = () => {
    rush();
    over();
  };
  // Without these we'd be gone at once, and the server might not notice.
  const signals = ["SIGTERM", "SIGINT", "SIGHUP"] as const;
  for (const s of signals) process.on(s, told);
  let starting: unknown;
  agent.onmessage = (m: JSONRPCMessage) => {
    if ("method" in m && m.method === "initialize" && "id" in m) starting = m.id;
    server.send(m).catch((e: Error) => {
      // Otherwise the agent would wait for an answer that never comes.
      if ("method" in m && "id" in m)
        void agent.send({
          jsonrpc: "2.0",
          id: m.id,
          error: { code: -32000, message: `Couldn't reach it: ${e.message}` },
        });
    });
  };
  server.onmessage = (m: JSONRPCMessage) => {
    // Over HTTP the version agreed on goes with every later request.
    if ("result" in m && m.id === starting)
      server.setProtocolVersion?.(String(m.result.protocolVersion));
    void agent.send(m).catch(() => {});
  };
  agent.onerror = server.onerror = (e) => console.error(e.message);
  agent.onclose = server.onclose = () => over();
  // The SDK's stdin side doesn't notice that the agent has gone.
  process.stdin.once("end", () => over());
  process.stdin.once("close", () => over());
  try {
    // Reaching a web server can take long; the agent may be gone before that.
    await Promise.race([server.start().then(() => agent.start()), done]);
    await done;
  } finally {
    await stop(server, hurry);
    await agent.close().catch(() => {});
    for (const s of signals) process.off(s, told);
  }
}
