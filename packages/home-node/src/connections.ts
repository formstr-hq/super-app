/**
 * Connections: MCP servers the person added to Karm, for every agent here.
 *
 * Karm keeps them itself, in `connections.json` on this computer. An agent is
 * only told to start `karm-home-node connection <file> <id>`, which reads the
 * rest from there and passes messages on (connectionPipe.ts). So they work the
 * same in every agent, and tokens stay off command lines, which others on this
 * computer can see, and off the devices.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import type { Checked } from "./connectionPipe.js";
import { selfCommand, type StdioServer } from "./pagesTools.js";

/** The first argument that makes this program a connection instead of the home node. */
export const CONNECTION_COMMAND = "connection";

export interface Connection {
  id: string;
  /** What agents call it. */
  name: string;
  on: boolean;
  /** A program on this computer… */
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  /** …or a server on the web. */
  url?: string;
  /** How it's spoken to, if its instructions say. Otherwise the address tells. */
  transport?: "http" | "sse";
  headers?: Record<string, string>;
  /** Only in conversations about these projects. Everywhere if not given. */
  projects?: string[];
  /** How it went when Karm last tried it. */
  checked?: Checked & { at: string };
}

/** As devices see it: which values are set, never what they are. */
export type ShownConnection = Omit<Connection, "env" | "headers"> & {
  env?: string[];
  headers?: string[];
};

interface Saved {
  connections: Connection[];
  /** Conversations that must not get any, because they were started for someone else. */
  without: string[];
}

type Params = Record<string, unknown>;

const NAME = /^[a-z0-9][a-z0-9_-]{0,31}$/i;
const VARIABLE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const HEADER = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/;
const LOOPBACK = /^(localhost|127(\.\d+){3}|\[::1\])$/;
const MAX = { connections: 50, args: 50, values: 30, text: 8000 } as const;
/** What programs may need and agents often don't pass on: where things are, the screen, the proxy. */
const NEEDED = [
  "PATH",
  "DISPLAY",
  "WAYLAND_DISPLAY",
  "XAUTHORITY",
  "XDG_RUNTIME_DIR",
  "DBUS_SESSION_BUS_ADDRESS",
  ...["HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "no_proxy"],
  "NODE_EXTRA_CA_CERTS",
];

/** What a connection is sure to have in any agent. Trying one with only this tells the truth. */
export function surroundings(from: NodeJS.ProcessEnv = process.env): Record<string, string> {
  return Object.fromEntries(
    NEEDED.flatMap((name) => {
      const value = from[name];
      // A proxy's password would end up on a command line.
      return value && !(/proxy$/i.test(name) && value.includes("@")) ? [[name, value]] : [];
    }),
  );
}

export class ConnectionStore {
  private saved: Saved = { connections: [], without: [] };
  private readonly checking = new Map<string, Promise<unknown>>();

  constructor(
    private readonly file: string,
    private readonly check: (connection: Connection) => Promise<Checked>,
  ) {
    // An unreadable file stops here rather than being overwritten by the next save.
    if (existsSync(file)) this.saved = readConnections(file);
  }

  list(): ShownConnection[] {
    return this.saved.connections.map(({ env, headers, ...c }) => ({
      ...c,
      ...(env && { env: Object.keys(env) }),
      ...(headers && { headers: Object.keys(headers) }),
    }));
  }

  /** What an agent is given for a conversation, about a project or not. */
  servers(projectId: string | undefined, sessionId?: string): StdioServer[] {
    if (sessionId && this.saved.without.includes(sessionId)) return [];
    return this.saved.connections
      .filter((c) => c.on && (!c.projects || (projectId && c.projects.includes(projectId))))
      .map((c) => ({
        name: c.name,
        ...selfCommand(CONNECTION_COMMAND, this.file, c.id),
        env: [
          { name: "BUN_BE_BUN", value: "0" },
          ...Object.entries(surroundings()).map(([name, value]) => ({ name, value })),
        ],
      }));
  }

  /** This conversation is someone else's: it never gets the person's connections. */
  withhold(sessionId: string): void {
    if (this.saved.without.includes(sessionId)) return;
    // However many: forgetting one would give it the person's accounts.
    this.write({ ...this.saved, without: [...this.saved.without, sessionId] });
  }

  withheld = (sessionId: string): boolean => this.saved.without.includes(sessionId);

  /** `_karm/connections/*`, from a device. */
  async request(method: string, params: Params): Promise<{ connections: ShownConnection[] }> {
    switch (method) {
      case "_karm/connections/list":
        break;
      case "_karm/connections/save":
        this.save((params.connection ?? {}) as Params);
        break;
      case "_karm/connections/delete":
        this.write({
          ...this.saved,
          connections: this.saved.connections.filter((c) => c !== this.find(params.id)),
        });
        break;
      case "_karm/connections/check":
        await this.tryOut(this.find(params.id));
        break;
      default:
        throw new Error("Method not found");
    }
    return { connections: this.list() };
  }

  private find(id: unknown): Connection {
    const found = this.saved.connections.find((c) => c.id === id);
    if (!found) throw new Error("That connection isn't there any more.");
    return found;
  }

  /** Make one (with a new id), or change the fields given. */
  private save(input: Params): void {
    const id = text(input.id, "id");
    if (!/^[\w-]{8,64}$/.test(id)) throw new Error("That connection has no usable id.");
    const before = this.saved.connections.find((c) => c.id === id);
    if (!before && this.saved.connections.length >= MAX.connections)
      throw new Error("That's too many connections. Remove one first.");

    const name = "name" in input ? text(input.name, "name").trim() : (before?.name ?? "");
    if (!NAME.test(name))
      throw new Error("Use a short name with letters, numbers, - and _ (no spaces).");
    if (/^karm(-pages)?$/i.test(name)) throw new Error(`"${name}" is one of Karm's own.`);
    if (
      this.saved.connections.some((c) => c.id !== id && c.name.toLowerCase() === name.toLowerCase())
    )
      throw new Error(`There's already a connection called "${name}".`);

    const on = typeof input.on === "boolean" ? input.on : (before?.on ?? true);
    const next: Connection = { id, name, on, ...this.place(input, before) };
    const projects = "projects" in input ? input.projects : before?.projects;
    if (Array.isArray(projects)) next.projects = projects.filter((p) => typeof p === "string");
    // What was found out still holds if it's reached the same way.
    if (before?.checked && sameWay(before, next)) next.checked = before.checked;

    this.write({
      ...this.saved,
      connections: before
        ? this.saved.connections.map((c) => (c === before ? next : c))
        : [...this.saved.connections, next],
    });
  }

  /** The program or address, with its values. A value of null stays as it was. */
  private place(input: Params, before?: Connection): Partial<Connection> {
    if (!("command" in input) && !("url" in input)) {
      if (!before) throw new Error("Say what to run, or a web address.");
      const { command, args, env, url, transport, headers } = before;
      return url ? { url, ...(transport && { transport }), headers } : { command, args, env };
    }
    if (input.url) {
      const headers = values(input.headers, before?.headers, HEADER, "header");
      const url = address(text(input.url, "address"));
      if (Object.keys(headers).length && url.protocol === "http:" && !LOOPBACK.test(url.hostname))
        throw new Error("Use an https address: others on the network could read your token.");
      const { transport } = input;
      const known = transport === "sse" || transport === "http";
      return { url: url.href, ...(known && { transport }), headers };
    }
    const command = text(input.command, "command").trim();
    if (!command) throw new Error("Say what to run, or a web address.");
    const args = Array.isArray(input.args) ? input.args.map((a) => text(a, "command")) : [];
    if (args.length > MAX.args) throw new Error("That command is too long.");
    return { command, args, env: values(input.env, before?.env, VARIABLE, "variable") };
  }

  /** Start it and ask for its tools. How that went is kept with it. */
  private async tryOut(connection: Connection): Promise<void> {
    const { id } = connection;
    // One that has changed since is a different try, and needn't wait for the old one.
    const which = `${id} ${way(connection)}`;
    let trying = this.checking.get(which);
    if (!trying) {
      trying = this.check(connection)
        .then((checked) => {
          const now = this.saved.connections.find((c) => c.id === id);
          // Changed or removed meanwhile: this says nothing about it any more.
          if (!now || !sameWay(now, connection)) return;
          const next = { ...now, checked: { ...checked, at: new Date().toISOString() } };
          this.write({
            ...this.saved,
            connections: this.saved.connections.map((c) => (c === now ? next : c)),
          });
        })
        .finally(() => this.checking.delete(which));
      this.checking.set(which, trying);
    }
    await trying;
  }

  private write(saved: Saved): void {
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(saved, null, 2) + "\n", { mode: 0o600 });
    renameSync(tmp, this.file);
    this.saved = saved;
  }
}

export function readConnections(file: string): Saved {
  const { connections, without } = JSON.parse(readFileSync(file, "utf8")) as Partial<Saved>;
  if (!Array.isArray(connections)) throw new Error(`${file} isn't a list of connections.`);
  return { connections, without: Array.isArray(without) ? without : [] };
}

function text(value: unknown, what: string): string {
  if (typeof value !== "string" || value.length > MAX.text || value.includes("\0"))
    throw new Error(`That ${what} can't be used.`);
  return value;
}

function address(given: string): URL {
  let url: URL | undefined;
  try {
    url = new URL(given.trim());
  } catch {
    /* said below */
  }
  if (!url || !/^https?:$/.test(url.protocol)) throw new Error("That isn't a web address.");
  return url;
}

function values(
  given: unknown,
  before: Record<string, string> | undefined,
  valid: RegExp,
  what: string,
): Record<string, string> {
  const entries = Object.entries((given ?? {}) as Params);
  if (entries.length > MAX.values) throw new Error(`That's too many ${what}s.`);
  return Object.fromEntries(
    entries.map(([name, value]) => {
      if (!valid.test(name)) throw new Error(`"${name}" isn't a ${what} name.`);
      const kept = value === null ? before?.[name] : text(value, what);
      if (kept === undefined) throw new Error(`Fill in ${name}.`);
      if (/[\r\n]/.test(kept) && what === "header") throw new Error(`${name} has a line break.`);
      return [name, kept];
    }),
  );
}

const way = ({ command, args, env, url, transport, headers }: Connection) =>
  JSON.stringify([command, args, env, url, transport, headers]);
const sameWay = (a: Connection, b: Connection) => way(a) === way(b);
