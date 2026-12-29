/**
 * Being a connection: an agent starts `karm-home-node connection <file> <id>`,
 * and this starts or calls the real MCP server and passes messages both ways.
 */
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

/** The way to the real server. `heard` gets what a program writes to its log. */
function reach(c: Connection, cwd?: string, heard?: (text: string) => void): Transport {
  if (c.url) {
    const url = new URL(c.url);
    const requestInit = { headers: c.headers };
    return /\/sse\/?$/.test(url.pathname)
      ? new SSEClientTransport(url, { requestInit })
      : new StreamableHTTPClientTransport(url, { requestInit });
  }
  // BUN_BE_BUN is only about our own program.
  const { BUN_BE_BUN: _ours, ...env } = process.env as Record<string, string>;
  const transport = new StdioClientTransport({
    command: c.command!,
    args: c.args,
    env: { ...env, ...c.env },
    cwd,
    stderr: heard ? "pipe" : "inherit",
  });
  if (heard) transport.stderr?.on("data", (d: Buffer) => heard(String(d)));
  return transport;
}

/** Start or call it once and ask which tools it has. Never throws. */
export async function checkConnection(
  c: Connection,
  cwd?: string,
  limitMs = CHECK_MS,
): Promise<Checked> {
  let log = "";
  const client = new Client({ name: "karm", version: "1" });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`It didn't answer within ${Math.round(limitMs / 1000)} seconds.`)),
      limitMs,
    );
  });
  const ask = async () => {
    await client.connect(reach(c, cwd, (t) => (log = (log + t).slice(-4000))));
    const { tools } = await client.listTools();
    return tools.slice(0, MAX_TOOLS).map((t) => ({
      name: t.name,
      ...(t.description && { description: t.description.slice(0, 300) }),
    }));
  };
  try {
    return { tools: await Promise.race([ask(), late]) };
  } catch (e) {
    return { problem: hide(explain(e, c, log), c) };
  } finally {
    clearTimeout(timer);
    await client.close().catch(() => {});
  }
}

function explain(e: unknown, c: Connection, log: string): string {
  const { message = String(e), code } = e as { message?: string; code?: unknown };
  if (code === "ENOENT") return `There's no program called "${c.command}" on this computer.`;
  if (code === 401 || code === 403 || /unauthorized|\b40[13]\b/i.test(message))
    return "It refused the sign-in. Check the token. Servers that need a sign-in page don't work yet.";
  const said = log.trim().split("\n").slice(-6).join("\n");
  return [message, said].filter(Boolean).join("\n").slice(0, 1500);
}

/** Programs like to repeat the token they didn't like. */
function hide(text: string, { env, headers }: Connection): string {
  return Object.values({ ...env, ...headers })
    .flatMap((v) => [v, v.replace(/^(Bearer|Basic) /i, "")])
    .filter((v) => v.length >= 6)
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
  await server.start();
  await agent.start();
  await done;
  await Promise.allSettled([server.close(), agent.close()]);
}
