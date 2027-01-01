import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it, vi } from "vitest";

import { checkConnection, pipe, runConnection } from "./connectionPipe";
import { ConnectionStore, readConnections, surroundings, type Connection } from "./connections";
import { AgentHub, type RpcMessage } from "./hub";

const dir = () => mkdtempSync(join(tmpdir(), "karm-connections-"));
const ID = "aaaaaaaa";
const ok = async () => ({ tools: [{ name: "hello" }] });
function store(check: (c: Connection) => ReturnType<typeof ok> = ok) {
  const file = join(dir(), "connections.json");
  const s = new ConnectionStore(file, check);
  const save = (connection: object) =>
    s.request("_karm/connections/save", { connection: { id: ID, ...connection } });
  return { file, s, save };
}

/** A small MCP server: answers with its token, so tests see that it got there. */
const PROGRAM = `
process.stdin.setEncoding("utf8"); let rest = "";
if (process.env.LOUD) { console.error("bad token " + process.env.TOKEN); process.exit(1); }
process.stdin.on("data", (d) => { const lines = (rest + d).split("\\n"); rest = lines.pop();
  for (const line of lines) { const m = JSON.parse(line); if (m.id === undefined) continue;
    const result = m.method === "initialize"
      ? { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "t", version: "1" } }
      : { tools: [{ name: "token_" + process.env.TOKEN + "_" + (process.env.BUN_BE_BUN ?? "none"), inputSchema: { type: "object" } }] };
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }) + "\\n"); } });
`;
function program(env: Record<string, string> = { TOKEN: "sesame-1" }): Connection {
  const path = join(dir(), "server.cjs");
  writeFileSync(path, PROGRAM);
  return { id: ID, name: "t", on: true, command: process.execPath, args: [path], env };
}

/** Runs a connection as the home node does. Before Node 24, tsx has what a file exports under `default`. */
const running = (file: string) =>
  `import("./src/connectionPipe.ts").then((m) => (m.runConnection ?? m.default.runConnection)(${JSON.stringify(file)}, "${ID}")).then(() => process.exit(0))`;

const servers: Server[] = [];
afterEach(() => servers.splice(0).forEach((s) => s.close()));
/** The same over HTTP, wanting a token. */
async function web(seen: Array<string | undefined> = []): Promise<string> {
  const server = createServer(async (req, res) => {
    if (req.headers.authorization !== "Bearer sesame-1") return void res.writeHead(401).end();
    if (req.method !== "POST") return void res.writeHead(405).end();
    let body = "";
    for await (const d of req) body += d;
    const m = JSON.parse(body);
    seen.push(req.headers["mcp-protocol-version"] as string | undefined);
    if (m.id === undefined) return void res.writeHead(202).end();
    const result =
      m.method === "initialize"
        ? {
            protocolVersion: m.params.protocolVersion,
            capabilities: { tools: {} },
            serverInfo: { name: "w", version: "1" },
          }
        : { tools: [{ name: "web_tool", inputSchema: { type: "object" } }] };
    res
      .writeHead(200, { "content-type": "application/json" })
      .end(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }));
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
}

describe("keeping connections", () => {
  it("never tells devices a value, and keeps it when it isn't sent again", async () => {
    const { file, s, save } = store();
    const { connections } = await save({
      name: "mail",
      command: "npx",
      args: ["-y", "m"],
      env: { KEY: "sesame-1" },
    });
    expect(connections[0].env).toEqual(["KEY"]);
    expect(JSON.stringify(connections)).not.toContain("sesame");
    await save({ command: "npx", args: ["-y", "m2"], env: { KEY: null, NEW: "x" } });
    expect(readConnections(file).connections[0]).toMatchObject({
      args: ["-y", "m2"],
      env: { KEY: "sesame-1", NEW: "x" },
    });
    // Turning it off says nothing about the rest.
    await save({ on: false });
    expect(new ConnectionStore(file, ok).list()).toEqual(s.list());
    expect(readConnections(file).connections[0].env).toEqual({ KEY: "sesame-1", NEW: "x" });
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it("refuses what can't work", async () => {
    const { s, save } = store();
    await expect(save({ name: "two words", command: "x" })).rejects.toThrow("short name");
    await expect(save({ name: "karm", command: "x" })).rejects.toThrow("Karm's own");
    await expect(save({ name: "a" })).rejects.toThrow("what to run");
    await expect(save({ name: "a", url: "file:///etc/passwd" })).rejects.toThrow("web address");
    await expect(
      save({ name: "a", url: "http://example.com", headers: { Authorization: "x" } }),
    ).rejects.toThrow("https");
    await expect(save({ name: "a", command: "x", env: { KEY: null } })).rejects.toThrow(
      "Fill in KEY",
    );
    await save({ name: "a", command: "x" });
    await expect(save({ id: "bbbbbbbb", name: "A", command: "x" })).rejects.toThrow("already");
    expect(s.list()).toHaveLength(1);
  });

  it("gives agents only where to find it, in the projects chosen", async () => {
    const { file, s, save } = store();
    await save({ name: "mail", command: "npx", env: { KEY: "sesame-1" }, projects: ["p"] });
    expect(s.servers(undefined)).toEqual([]);
    expect(s.servers("other")).toEqual([]);
    const [given] = s.servers("p");
    expect(given.args.slice(-3)).toEqual(["connection", file, ID]);
    expect(JSON.stringify(given)).not.toContain("sesame");
    await save({ on: false });
    expect(s.servers("p")).toEqual([]);
  });

  it("forgets how a try went once it's reached another way, also during the try", async () => {
    let finish = (_: { tools: Array<{ name: string }> }) => {};
    const { s, save } = store(() => new Promise((r) => (finish = r)));
    await save({ name: "a", command: "x" });
    const first = s.request("_karm/connections/check", { id: ID });
    finish({ tools: [] });
    expect((await first).connections[0].checked).toMatchObject({ tools: [] });
    await save({ name: "b" });
    expect(s.list()[0].checked).toBeDefined();
    const second = s.request("_karm/connections/check", { id: ID });
    await save({ command: "y" });
    finish({ tools: [] });
    expect((await second).connections[0].checked).toBeUndefined();
  });

  it("tries a corrected one at once, not after the old one", async () => {
    const tries: Array<[Connection, (c: { tools: Array<{ name: string }> }) => void]> = [];
    const { s, save } = store((c) => new Promise((r) => tries.push([c, r])));
    await save({ name: "a", command: "wrong" });
    const first = s.request("_karm/connections/check", { id: ID });
    await save({ command: "right" });
    const second = s.request("_karm/connections/check", { id: ID });
    expect(tries.map(([c]) => c.command)).toEqual(["wrong", "right"]);
    tries[1][1]({ tools: [{ name: "new" }] });
    await second;
    tries[0][1]({ tools: [{ name: "old" }] });
    expect((await first).connections[0].checked?.tools).toEqual([{ name: "new" }]);
  });

  it("remembers how a web server is spoken to", async () => {
    const { s, save } = store();
    await save({ name: "a", url: "https://a.dev/events", transport: "sse" });
    await save({ on: false });
    expect(s.list()[0].transport).toBe("sse");
  });

  it("never forgets a teammate's conversation, however many there are", () => {
    const { file, s } = store();
    writeFileSync(file, JSON.stringify({ connections: [program()], without: [] }));
    const mine = new ConnectionStore(file, ok);
    for (let i = 0; i < 1200; i++) mine.withhold(`s${i}`);
    expect(new ConnectionStore(file, ok).servers(undefined, "s0")).toEqual([]);
    expect(s.list()).toEqual([]);
  });

  it("doesn't put a proxy's password on a command line", () => {
    expect(
      surroundings({
        PATH: "/bin",
        HTTPS_PROXY: "http://u:p@proxy",
        HTTP_PROXY: "http://proxy",
        KEY: "x",
      }),
    ).toEqual({ PATH: "/bin", HTTP_PROXY: "http://proxy" });
  });

  it("leaves a file it can't read alone", () => {
    const file = join(dir(), "connections.json");
    writeFileSync(file, "{oops");
    expect(() => new ConnectionStore(file, ok)).toThrow();
    expect(readFileSync(file, "utf8")).toBe("{oops");
  });
});

describe("trying one", () => {
  it("lists a program's tools, with its values and not our own", async () => {
    vi.stubEnv("BUN_BE_BUN", "0");
    expect(await checkConnection(program())).toEqual({ tools: [{ name: "token_sesame-1_none" }] });
    vi.unstubAllEnvs();
  });
  it("lists a web server's tools", async () => {
    const c = { id: ID, name: "w", on: true, url: await web() };
    expect(await checkConnection({ ...c, headers: { Authorization: "Bearer sesame-1" } })).toEqual({
      tools: [{ name: "web_tool" }],
    });
    expect((await checkConnection(c)).problem).toContain("refused the sign-in");
  });
  it("says what went wrong, without the token", async () => {
    expect((await checkConnection({ ...program(), command: "no-such-program" })).problem).toContain(
      'no program called "no-such-program"',
    );
    const { problem } = await checkConnection(program({ TOKEN: "sesame-1", LOUD: "1" }));
    expect(problem).toContain("bad token •••");
    const silent = { ...program(), args: ["-e", "setInterval(() => {}, 1000)"] };
    expect((await checkConnection(silent, {}, 300)).problem).toContain("didn't answer");
  });
});

describe("what a program is given and leaves behind", () => {
  const say = (code: string): Connection => ({ ...program(), args: ["-e", code] });
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };

  it("doesn't get the home node's admin token", async () => {
    vi.stubEnv("HOME_NODE_ADMIN_TOKEN", "admin-1");
    const c = say(
      'console.error("admin:" + process.env.HOME_NODE_ADMIN_TOKEN, "own:" + process.env.TOKEN2)',
    );
    const { problem } = await checkConnection({ ...c, env: { TOKEN2: "own" } });
    vi.unstubAllEnvs();
    expect(problem).toContain("admin:undefined own:own");
  });

  it("is found under the home folder, as a shell would", async () => {
    const c = say("console.error(process.argv.slice(1).join())");
    const { problem } = await checkConnection({
      ...c,
      args: [...c.args!, "~/a", "$HOME/b", "${HOME}/c", "x~", "$HOMER"],
    });
    const h = homedir();
    expect(problem).toContain([`${h}/a`, `${h}/b`, `${h}/c`, "x~", "$HOMER"].join());
  });

  it("hides a token before cutting anything off", async () => {
    const token = "s3cret-".repeat(20);
    const loud = say('console.error("x".repeat(1400) + process.env.TOKEN); process.exit(1)');
    const { problem } = await checkConnection({ ...loud, env: { TOKEN: token } });
    expect(problem).toContain("•••");
    expect(problem).not.toContain("s3cret");
  });

  // Ignores its input closing and being asked to stop; started by another program, as with npx.
  const STUBBORN = `require("fs").writeFileSync(process.argv[1], String(process.pid));
process.on("SIGTERM", () => {}); process.on("SIGINT", () => {}); setInterval(() => {}, 1000);`;
  function stubborn() {
    const pidFile = join(dir(), "pid");
    const outer = `require("child_process").spawn(process.execPath, ["-e", ${JSON.stringify(STUBBORN)}, process.argv[1]], { stdio: "inherit" }); setInterval(() => {}, 1000)`;
    return { pidFile, c: { ...program(), args: ["-e", outer, pidFile] } };
  }
  const pidIn = (file: string) =>
    vi.waitFor(() => {
      const pid = Number(readFileSync(file, "utf8"));
      expect(pid).toBeGreaterThan(0);
      return pid;
    }, 5000);

  it.skipIf(process.platform === "win32").each([false, true])(
    "is stopped with all it started, in a hurry (input closed before: %s)",
    async (closed) => {
      const { pidFile, c } = stubborn();
      const file = join(dir(), "connections.json");
      writeFileSync(file, JSON.stringify({ connections: [c] }));
      const launcher = spawn(process.execPath, ["--import", "tsx", "-e", running(file)]);
      const pid = await pidIn(pidFile);
      const ended = new Promise((r) => launcher.on("exit", r));
      if (closed) {
        launcher.stdin.end();
        await new Promise((r) => setTimeout(r, 300));
      }
      const asked = Date.now();
      launcher.kill("SIGINT");
      launcher.kill("SIGTERM");
      await ended;
      expect(alive(pid)).toBe(false);
      // Claude Code doesn't wait longer than this.
      expect(Date.now() - asked).toBeLessThan(500);
    },
    15_000,
  );

  it.skipIf(process.platform === "win32")(
    "is stopped after a try",
    async () => {
      const { pidFile, c } = stubborn();
      expect((await checkConnection(c, {}, 1000)).problem).toContain("didn't answer");
      const pid = await pidIn(pidFile);
      await vi.waitFor(() => expect(alive(pid)).toBe(false), 1000);
    },
    15_000,
  );
});

describe("being one", () => {
  it("passes messages both ways, and the agreed version over HTTP", async () => {
    const seen: Array<string | undefined> = [];
    const url = new URL(await web(seen));
    const [mine, theirs] = InMemoryTransport.createLinkedPair();
    void pipe(
      theirs,
      new StreamableHTTPClientTransport(url, {
        requestInit: { headers: { Authorization: "Bearer sesame-1" } },
      }),
    );
    const agent = new Client({ name: "agent", version: "1" });
    await agent.connect(mine);
    expect((await agent.listTools()).tools[0].name).toBe("web_tool");
    expect(seen[0]).toBeUndefined();
    expect(seen.at(-1)).toMatch(/^\d{4}-/);
    await agent.close();
  });
  it("answers when the server can't be reached, rather than leaving the agent waiting", async () => {
    const [mine, theirs] = InMemoryTransport.createLinkedPair();
    void pipe(theirs, new StreamableHTTPClientTransport(new URL("http://127.0.0.1:1/mcp")));
    await expect(new Client({ name: "agent", version: "1" }).connect(mine)).rejects.toThrow(
      "Couldn't reach it",
    );
  });
  it("doesn't start one that's off or gone", async () => {
    const { file, save } = store();
    await save({ name: "a", command: "x", on: false });
    await expect(runConnection(file, ID)).rejects.toThrow("turned off");
    await expect(runConnection(file, "gone")).rejects.toThrow("isn't in Karm");
  });
});

describe("in conversations", () => {
  function hub(connections: ConnectionStore) {
    let toHub: (m: RpcMessage) => void = () => {};
    const sent: RpcMessage[] = [];
    const h = new AgentHub({
      connections,
      workFolder: () => "/work",
      agents: () => [
        {
          id: "plain",
          name: "Plain",
          start: () => ({
            pid: 1,
            onMessage: (f) => (toHub = f),
            onExit() {},
            stop() {},
            send(m) {
              sent.push(m);
              // An agent without MCP over HTTP: connections work there too.
              const result = m.method === "session/new" ? { sessionId: "s1" } : {};
              queueMicrotask(() => toHub({ jsonrpc: "2.0", id: m.id, result }));
            },
          }),
        },
      ],
    });
    const given = (method: string) =>
      (
        sent.filter((m) => m.method === method).at(-1)?.params.mcpServers as Array<{ name: string }>
      ).map((s) => s.name);
    return { h, given };
  }
  type Inside = {
    startFor(...a: unknown[]): Promise<unknown>;
    openFor(id: string, agent: string): Promise<void>;
  };

  it("are given to new and reopened ones, but never to a teammate's", async () => {
    const { file, s, save } = store();
    await save({ name: "mail", command: "x" });
    const mine = hub(s);
    await (mine.h as unknown as Inside).startFor("plain", undefined, undefined);
    expect(mine.given("session/new")).toEqual(["mail"]);

    const theirs = hub(s);
    await (theirs.h as unknown as Inside).startFor("plain", undefined, undefined, undefined, true);
    expect(theirs.given("session/new")).toEqual([]);
    // Also after Karm restarts.
    const later = hub(new ConnectionStore(file, ok));
    await (later.h as unknown as Inside).openFor("s1", "plain");
    expect(later.given("session/load")).toEqual([]);
    await (later.h as unknown as Inside).openFor("s2", "plain");
    expect(later.given("session/load")).toEqual(["mail"]);
  });
});

it("works as the program an agent starts, and ends with it", async () => {
  const file = join(dir(), "connections.json");
  writeFileSync(file, JSON.stringify({ connections: [program()] }));
  const child = spawn(process.execPath, ["--import", "tsx", "-e", running(file)]);
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" })}\n`);
  await vi.waitFor(() => expect(out).toContain("token_sesame-1"), 10_000);
  const ended = new Promise((r) => child.on("exit", r));
  child.stdin.end();
  expect(await ended).toBe(0);
}, 15_000);
