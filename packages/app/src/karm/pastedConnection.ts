/**
 * Reads what a README says to do to add an MCP server, in whichever form:
 * a web address, a command, `claude mcp add …`, or JSON for some agent's settings.
 */
export interface Pasted {
  name: string;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
}

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => !!v && typeof v === "object" && !Array.isArray(v);
const texts = (v: unknown): Record<string, string> =>
  isObject(v)
    ? Object.fromEntries(
        Object.entries(v)
          .filter(([, x]) => ["string", "number", "boolean"].includes(typeof x))
          .map(([k, x]) => [k, fill(String(x))]),
      )
    : {};

/** "<YOUR_KEY>", "${KEY}" and "your-api-key" stand for something to fill in. */
function fill(value: string): string {
  const bare = value.trim();
  return /^(<[^>]*>|\$\{?\w+\}?|\$\{input:[^}]*\}|(your|my)[-_ ].*|x{3,}|\.{3}|…)$/i.test(bare)
    ? ""
    : value;
}

/** Split a command line as a shell would, without running or expanding anything. */
export function words(line: string): string[] {
  const found: string[] = [];
  let word = "";
  let inWord = false;
  let quote = "";
  const text = line.replace(/\\\r?\n/g, " ");
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === quote) quote = "";
      else if (c === "\\" && quote === '"' && /["\\]/.test(text[i + 1] ?? "")) word += text[++i];
      else word += c;
    } else if (c === '"' || c === "'") {
      quote = c;
      inWord = true;
    } else if (c === "\\" && /[\s"'\\]/.test(text[i + 1] ?? "")) {
      word += text[++i];
      inWord = true;
    } else if (/\s/.test(c)) {
      if (inWord) found.push(word);
      word = "";
      inWord = false;
    } else {
      word += c;
      inWord = true;
    }
  }
  if (quote) throw new Error("A quote in that command isn’t closed.");
  if (inWord) found.push(word);
  return found;
}

/** The other way round, for showing and editing. */
export const line = (command = "", args: string[] = []): string =>
  [command, ...args]
    .map((w) => (w && !/[\s"'\\]/.test(w) ? w : `"${w.replace(/(["\\])/g, "\\$1")}"`))
    .join(" ");

/** "@scope/server-github@latest" → "github" */
function nameFrom(text: string): string {
  const last = text.replace(/\/+$/, "").split(/[/\\]/).pop() ?? "";
  const name = last
    .replace(/(.)@.*$/, "$1")
    .replace(/\.(c|m)?(js|ts)$|\.py$|\.exe$/i, "")
    .replace(/^@/, "")
    .replace(/^(mcp-server-|server-|mcp-)|(-mcp-server|-mcp|-server)$/gi, "");
  return cleanName(name);
}
export const cleanName = (name: string): string =>
  name
    .trim()
    .replace(/[^a-z0-9_-]+/gi, "-")
    .replace(/^[-_]+|[-_]+$/g, "")
    .slice(0, 32);

function fromUrl(address: string, name?: string, headers = {}): Pasted {
  const { hostname, href } = new URL(address);
  const parts = hostname.split(".").filter((p) => !/^(www|mcp|api)$/.test(p));
  return { name: cleanName(name ?? parts[0] ?? hostname), url: href, headers };
}

function fromWords(all: string[], given?: string, env: Record<string, string> = {}): Pasted {
  const rest = [...all];
  const values = { ...env };
  if (rest[0] === "env") rest.shift();
  for (let m; (m = /^([A-Za-z_]\w*)=(.*)$/s.exec(rest[0] ?? "")); rest.shift())
    values[m[1]] = fill(m[2]);
  const [command, ...args] = rest;
  if (!command) throw new Error("There’s no command in that.");
  if (/^https?:\/\//.test(command)) return fromUrl(command, given);
  // What it runs says more than "npx" or "node" does.
  const runner = /^(npx|bunx|uvx|pnpm|npm|yarn|bun|node|deno|python3?|uv|docker|podman)$/;
  const subject = runner.test(nameFrom(command) || command)
    ? args.filter((a) => !/^(-|run$|exec$|dlx$|x$|tool$)/.test(a)).find((a) => /[a-z]/i.test(a))
    : command;
  // .../social-mcp/dist/index.js is "social", not "index".
  const telling = subject
    ?.replace(/[/\\](index|main|server|cli)\.\w+$/i, "")
    .replace(/[/\\](dist|build|src|bin|out|lib)$/i, "");
  return { name: cleanName(given ?? nameFrom(telling || command)), command, args, env: values };
}

/** claude mcp add [options] <name> <command or address> [args], also with "--" */
function fromClaude(all: string[]): Pasted {
  const env: Record<string, string> = {};
  const headers: Record<string, string> = {};
  const rest: string[] = [];
  for (let i = 0; i < all.length; i++) {
    const w = all[i];
    if (w === "--") {
      rest.push(...all.slice(i + 1));
      break;
    }
    if (/^(-e|--env)$/.test(w)) {
      while (/^[A-Za-z_]\w*=/.test(all[i + 1] ?? "")) {
        const [, k, v] = /^(\w+)=(.*)$/s.exec(all[++i])!;
        env[k] = fill(v);
      }
    } else if (/^(-H|--header)$/.test(w)) {
      const [, k, v] = /^([^:]+):\s*(.*)$/s.exec(all[++i] ?? "") ?? [];
      if (k) headers[k.trim()] = header(v);
    } else if (/^(-s|--scope|-t|--transport)$/.test(w)) i++;
    // After the name and the command, options are the command's own.
    else if (rest.length >= 2 || !w.startsWith("-")) rest.push(w);
  }
  const [name, ...run] = rest;
  if (!name || !run.length) throw new Error("That command doesn’t say what to add.");
  if (/^https?:\/\//.test(run[0])) return fromUrl(run[0], name, headers);
  return fromWords(run, name, env);
}

/** "Bearer <token>" keeps its first word, so only the token is left to fill in. */
function header(value: string): string {
  const [, scheme, token] = /^(Bearer|Basic|Token)\s+(.*)$/i.exec(value) ?? [];
  return scheme ? (fill(token) ? value : "") : fill(value);
}

function fromEntry(entry: Json, name?: string): Pasted {
  const address = entry.url ?? entry.serverUrl ?? entry.httpUrl;
  if (typeof address === "string") {
    const headers = isObject(entry.headers)
      ? Object.fromEntries(Object.entries(entry.headers).map(([k, v]) => [k, header(String(v))]))
      : {};
    return fromUrl(address, name, headers);
  }
  const env = texts(entry.env ?? entry.environment);
  // opencode has the whole command in one list.
  const run = Array.isArray(entry.command)
    ? entry.command.map(String)
    : typeof entry.command === "string"
      ? [entry.command, ...(Array.isArray(entry.args) ? entry.args.map(String) : [])]
      : [];
  if (!run.length) throw new Error("That doesn’t say what to run, or a web address.");
  return fromWords(run, name, env);
}

function fromJson(text: string): Pasted {
  let json: unknown;
  // READMEs often show only the part to put in, or leave a comma at the end.
  const body = text.replace(/,\s*$/, "");
  for (const attempt of [body, `{${body}}`, body.replace(/,(\s*[}\]])/g, "$1")])
    try {
      json = JSON.parse(attempt);
      break;
    } catch {
      /* the next one */
    }
  if (!isObject(json)) throw new Error("That looks like settings, but part of it is missing.");
  const isEntry = (v: unknown): boolean =>
    isObject(v) && ["command", "url", "serverUrl", "httpUrl"].some((k) => k in v);
  if (isEntry(json)) return fromEntry(json);
  const inner = [json.mcpServers, json.servers, json.mcp, json.context_servers].find(isObject);
  const list = isObject(inner?.servers) ? inner.servers : (inner ?? json);
  const entries = Object.entries(list).filter(([, v]) => isEntry(v));
  if (entries.length > 1)
    throw new Error(
      `There are ${entries.length} in there (${entries.map(([n]) => n).join(", ")}). Add them one at a time.`,
    );
  if (!entries.length) throw new Error("There’s no MCP server in those settings.");
  return fromEntry(entries[0][1] as Json, entries[0][0]);
}

/** Throws in plain words if it can't be understood. */
export function readPasted(pasted: string): Pasted {
  const text = pasted
    .trim()
    .replace(/^```\w*\s*|\s*```$/g, "")
    .replace(/^\$ /, "");
  if (!text) throw new Error("Paste something first.");
  if (/^[{"]/.test(text) && /[:{]/.test(text) && text.includes("{")) return fromJson(text);
  const all = words(text);
  if (/^https?:\/\/\S+$/.test(text)) {
    if (!URL.canParse(text)) throw new Error("That isn’t a web address.");
    return fromUrl(text);
  }
  const add = all.findIndex((w, i) => w === "mcp" && all[i + 1] === "add");
  if (add >= 0 && add <= 2) return fromClaude(all.slice(add + 2));
  return fromWords(all);
}
