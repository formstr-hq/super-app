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
  transport?: "http" | "sse";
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

/**
 * "<YOUR_KEY>", "${KEY}", "your-api-key" and "https://<host>" stand for something
 * to fill in. "my-project" may well be real, unlike "my-api-key".
 */
function fill(value: string): string {
  const bare = value.trim().replace(/\$(HOME\b|\{HOME\})/g, "~");
  return /<[^<>\s]+>|^<[^<>]*>$|\$\{[^}]*\}|^\$\w+$/.test(bare) ||
    /^(your[-_ ].*|my[-_ ].*(key|token|secret|password).*|x{3,}|\.{3}|…)$/i.test(bare)
    ? ""
    : value;
}

const PAIR = /^([A-Za-z_]\w*)=(.*)$/s;
const CONTAINER = /(^|[/\\])(docker|podman)(\.exe)?$/;
/** Their options that take a value, so that isn't mistaken for the image. */
const CONTAINER_VALUES =
  /^(-e|--env|--env-file|-v|--volume|--mount|--name|-p|--publish|--network|--net|-w|--workdir|-u|--user|--entrypoint|--platform|--add-host|-l|--label|-m|--memory)$/;

/**
 * Split a command line as a shell would, without running or expanding anything.
 * Throws if it's more than one command: Karm starts a single program.
 */
export function words(line: string): string[] {
  const found: string[] = [];
  let word = "";
  let inWord = false;
  let quote = "";
  // Lines that go on, and comments, are how READMEs write.
  const text = line
    .replace(/\\\r?\n/g, " ")
    .replace(/^\s*#.*$/gm, "")
    .trim();
  let quoted = false;
  const push = () => {
    if (inWord && !quoted && /^(&&?|\|\|?|;|\d?>>?|<)$|;$/.test(word))
      throw new Error("Karm starts one program. Paste only that command, without the rest.");
    if (inWord) found.push(word);
    word = "";
    inWord = quoted = false;
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === quote) quote = "";
      else if (c === "\\" && quote === '"' && /["\\]/.test(text[i + 1] ?? "")) word += text[++i];
      else word += c;
    } else if (c === '"' || c === "'") {
      quote = c;
      inWord = quoted = true;
    } else if (c === "\\" && /[\s"'\\]/.test(text[i + 1] ?? "")) {
      word += text[++i];
      inWord = true;
    } else if (/\s/.test(c)) {
      push();
      if (c === "\n")
        throw new Error("There’s more than one command in that. Paste the one that starts it.");
    } else {
      word += c;
      inWord = true;
    }
  }
  if (quote) throw new Error("A quote in that command isn’t closed.");
  push();
  return found;
}

/** The other way round, for showing and editing. */
export const line = (command = "", args: string[] = []): string =>
  [command, ...args]
    .map((w) => (w && !/[\s"'\\#&|;<>]/.test(w) ? w : `"${w.replace(/(["\\])/g, "\\$1")}"`))
    .join(" ");

/** "@scope/server-github@latest" → "github" */
function nameFrom(text: string): string {
  const last = text.replace(/\/+$/, "").split(/[/\\]/).pop() ?? "";
  const name = last
    .replace(/(.)[@:].*$/, "$1")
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

function fromUrl(
  address: string,
  name?: string,
  headers = {},
  transport?: Pasted["transport"],
): Pasted {
  const { hostname, href } = new URL(address);
  const parts = hostname.split(".").filter((p) => !/^(www|mcp|api)$/.test(p));
  return {
    name: cleanName(name ?? parts[0] ?? hostname),
    url: href,
    ...(transport && { transport }),
    headers,
  };
}

function fromWords(all: string[], given?: string, env: Record<string, string> = {}): Pasted {
  const rest = [...all];
  const values = { ...env };
  if (rest[0] === "env") rest.shift();
  for (let m; (m = PAIR.exec(rest[0] ?? "")); rest.shift()) values[m[1]] = fill(m[2]);
  const [command, ...args] = rest;
  if (!command) throw new Error("There’s no command in that.");
  if (/^https?:\/\//.test(command)) return fromUrl(command, given);
  const container = CONTAINER.test(command);
  // `docker run -e KEY` passes on Docker's own KEY, so it has to be given one.
  if (container)
    args.forEach((a, i) => {
      if (/^(-e|--env)$/.test(args[i - 1] ?? "") && /^[A-Za-z_]\w*$/.test(a)) values[a] ??= "";
    });
  // What it runs says more than "npx" or "node" does.
  const runner = /^(npx|bunx|uvx|pnpm|npm|yarn|bun|node|deno|python3?|uv|docker|podman)$/;
  const subject = runner.test(nameFrom(command) || command)
    ? args
        .filter((_, i) => !(container && CONTAINER_VALUES.test(args[i - 1] ?? "")))
        .filter((a) => !/^(-|run$|exec$|dlx$|x$|tool$)/.test(a))
        .find((a) => /[a-z]/i.test(a))
    : command;
  // .../social-mcp/dist/index.js is "social", not "index".
  const telling = subject
    ?.replace(/[/\\](index|main|server|cli)\.\w+$/i, "")
    .replace(/[/\\](dist|build|src|bin|out|lib)$/i, "");
  return { name: cleanName(given ?? nameFrom(telling || command)), command, args, env: values };
}

/** Options of `claude mcp add` that take a value, by what they are here. */
const OPTIONS: Record<string, string> = {
  ...{ "-e": "env", "--env": "env", "-H": "header", "--header": "header" },
  ...{ "-t": "transport", "--transport": "transport", "--url": "url" },
  ...{ "-s": "other", "--scope": "other", "--client-id": "other", "--callback-port": "other" },
};

/** `claude mcp add [options] <name> <command or address> [args]`, also with "--"; Codex and Gemini are alike. */
function fromClaude(all: string[]): Pasted {
  const env: Record<string, string> = {};
  const headers: Record<string, string> = {};
  const found: { url?: string; transport?: string } = {};
  const rest: string[] = [];
  const [queue, own] = all.includes("--")
    ? [all.slice(0, all.indexOf("--")), all.slice(all.indexOf("--") + 1)]
    : [[...all], []];
  while (queue.length) {
    const w = queue.shift()!;
    const web = /^https?:\/\//.test(rest[1] ?? "");
    // After the command, everything is the command's own…
    if (rest.length >= 2 && !web) {
      // …but these can only be meant for Claude, if Docker isn't what runs.
      const claudes =
        !CONTAINER.test(rest[1]) &&
        ((/^(-e|--env)$/.test(w) && PAIR.test(queue[0] ?? "")) ||
          (/^(-s|--scope)$/.test(w) && /^(user|local|project)$/.test(queue[0] ?? "")));
      if (!claudes) {
        rest.push(w);
        continue;
      }
    }
    if (!w.startsWith("-")) {
      rest.push(w);
      continue;
    }
    const [, option, joined] = /^(--[\w-]+)=(.*)$/s.exec(w) ?? [, w];
    const what = OPTIONS[option!];
    // Skipping it could turn its value into the name or the command.
    if (!what)
      throw new Error(`Karm doesn’t know the option ${option}. Paste only what comes after it.`);
    const value = joined ?? queue.shift();
    if (value === undefined) throw new Error(`There’s nothing after ${option}.`);
    if (what === "env") {
      const pairs = [value];
      while (PAIR.test(queue[0] ?? "")) pairs.push(queue.shift()!);
      for (const pair of pairs) {
        const [, k, v] = PAIR.exec(pair) ?? [];
        if (!k) throw new Error(`“${pair}” isn’t a setting like NAME=value.`);
        env[k] = fill(v);
      }
    } else if (what === "header") {
      const [, k, v] = /^([^:]+):\s*(.*)$/s.exec(value) ?? [];
      if (!k) throw new Error(`“${value}” isn’t a header like Name: value.`);
      headers[k.trim()] = header(v);
    } else if (what !== "other") found[what as "url"] = value;
  }
  const [name, ...run] = [...rest, ...own];
  const address = found.url ?? run[0];
  if (!name || !address) throw new Error("That command doesn’t say what to add.");
  if (/^https?:\/\//.test(address))
    return fromUrl(address, name, headers, transportOf(found.transport));
  return fromWords(run, name, env);
}

/** Commands that set up an agent. Karm would otherwise run the agent itself as if it were a server. */
function fromAgentCommand(all: string[]): Pasted | undefined {
  const json = (text = "", name?: string) => {
    const read = fromJson(text);
    return name ? { ...read, name: cleanName(name) } : read;
  };
  const vscode = all.findIndex((w) => /^--add-mcp(=|$)/.test(w));
  if (vscode > 0) return json(/=(.*)$/s.exec(all[vscode])?.[1] ?? all[vscode + 1]);
  const mcp = all.indexOf("mcp");
  if (mcp < 1 || mcp > 3) return undefined;
  const agent = all
    .slice(0, mcp)
    .find((w) =>
      /(^|[/\\])(claude|claude-code|codex|gemini|qwen|opencode|goose|amp|droid)(@.*)?$/.test(w),
    );
  // `claude mcp serve` is a server.
  if (!agent || all[mcp + 1] === "serve") return undefined;
  const rest = all.slice(mcp + 2);
  if (all[mcp + 1] === "add") return fromClaude(rest);
  if (all[mcp + 1] === "add-json") {
    const words = rest.filter((w, i) => !(OPTIONS[w] || OPTIONS[rest[i - 1]]));
    if (words.length === 2) return json(words[1], words[0]);
  }
  throw new Error(
    "That command sets up an agent, not a server. Paste the server’s own command, web address or settings.",
  );
}

/** "Bearer <token>" becomes "Bearer ": only the token is left to fill in. */
function header(value: string): string {
  const [, scheme, token] = /^(Bearer|Basic|Token)\s+(.*)$/is.exec(value) ?? [];
  return scheme ? `${scheme} ${fill(token)}` : fill(value);
}

const transportOf = (given: unknown): Pasted["transport"] =>
  given === "sse" ? "sse" : /^(streamable[-_]?)?http$/i.test(String(given)) ? "http" : undefined;

function fromEntry(entry: Json, name?: string): Pasted {
  const address = entry.url ?? entry.serverUrl ?? entry.httpUrl;
  if (typeof address === "string") {
    const headers = isObject(entry.headers)
      ? Object.fromEntries(Object.entries(entry.headers).map(([k, v]) => [k, header(String(v))]))
      : {};
    return fromUrl(address, name, headers, transportOf(entry.type ?? entry.transport));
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
  if (isEntry(json)) return fromEntry(json, typeof json.name === "string" ? json.name : undefined);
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
  return fromAgentCommand(all) ?? fromWords(all);
}
