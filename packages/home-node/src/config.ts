import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute } from "node:path";

import { generateSecretKey, nip19 } from "nostr-tools";

import { detectHarnesses, resolveCommand, type DetectedHarness } from "./harnesses.js";

export interface HarnessConfig {
  /** Executable to spawn per session, e.g. "opencode". */
  command: string;
  /** Args, e.g. ["acp"] — whatever puts your harness in ACP-over-stdio mode. */
  args?: string[];
  /** Extra env for the harness process. */
  env?: Record<string, string>;
  /** Working directory for the harness (defaults to the daemon's cwd). */
  cwd?: string;
}

export interface HomeNodeConfig {
  /** Home node's own secret key (nsec). Signs wire events; identifies this node. */
  nsec: string;
  /** Relays to listen/publish on. */
  relays: string[];
  /** Allowed edge devices, as npubs. Only these may open a session. */
  whitelist: string[];
  /**
   * Accounts on this computer, as public keys only (npubs or hex). An account
   * is added through the admin API with a request signed by that account and
   * confirmed on this computer; removing one happens on this computer too.
   * An older single-string value is accepted; bad entries are skipped.
   */
  owner?: string | string[];
  /**
   * The ACP harness to expose. OPTIONAL — if omitted, the daemon auto-detects
   * installed harnesses (opencode, Claude Code, Antigravity, …) on PATH (zero-click).
   */
  harness?: HarnessConfig;
  /** Default working directory for auto-detected harnesses. */
  cwd?: string;
  /**
   * Model the harness should use, e.g. "ollama-cloud/glm-5.3-flash". For
   * opencode this is passed as OPENCODE_MODEL. Editable live from the dashboard.
   */
  model?: string;
  /** Wire privacy mode. Default "nip44". */
  privacy?: "nip44" | "nip59";
  /**
   * Local admin dashboard. `host` may be "yggdrasil" to bind the mesh address.
   * `token` is required on every API call; generated on first run.
   */
  admin?: { port?: number; host?: string; token?: string };
  /**
   * The home node's own small relay, so devices that can reach this machine
   * don't depend on public relays. Set `enabled: false` to turn it off.
   */
  relay?: { enabled?: boolean; port?: number; host?: string };
  /** Names for paired devices, by npub (the whitelist stays the source of truth). */
  devices?: Record<string, DeviceInfo>;
  /**
   * Your own agents, or changes to the ones Karm finds by itself: any program
   * that speaks ACP over stdio. An entry with the id of a found one (e.g.
   * "opencode") replaces how it's started.
   */
  agents?: CustomAgent[];
  /** Which agent new conversations use unless you pick another (an agent id). */
  defaultAgent?: string;
  /**
   * Choices applied to every new conversation, per agent id, e.g.
   * `{ "opencode": { "model": "ollama-cloud/deepseek-v4.1-flash:1214" } }`.
   * Kept up to date from the app: the model you last picked becomes the default.
   */
  agentDefaults?: Record<string, Record<string, string>>;
}

export interface CustomAgent {
  id: string;
  name?: string;
  command: string;
  args?: string[];
  env?: Record<string, string>;
}

export interface DeviceInfo {
  name: string;
  platform?: string;
  /** ISO date. */
  addedAt: string;
}

/** Resolved config with keys decoded to hex. Keeps `raw`+`path` for persistence. */
export interface ResolvedConfig {
  secretKey: Uint8Array;
  relays: string[];
  whitelist: Set<string>; // hex pubkeys
  /** Accounts on this computer, as hex public keys. */
  owners?: Set<string>;
  /** The harness actually spawned per session (the default). */
  harness: HarnessConfig;
  /** All ACPs this node exposes (auto-detected + configured), for the dashboard. */
  exposed: DetectedHarness[];
  /** Whether the harness was auto-detected (vs. explicitly configured). */
  harnessAuto: boolean;
  /** Model to run (OPENCODE_MODEL for opencode), or null for the harness default. */
  model: string | null;
  privacy: "nip44" | "nip59";
  admin: { port: number; host: string; token: string };
  /** The embedded relay, or null if disabled. */
  relay: { port: number; host: string; url: string } | null;
  path: string;
  raw: HomeNodeConfig;
}

export const DEFAULT_ADMIN_PORT = 4577;
export const DEFAULT_RELAY_PORT = 4578;
/**
 * Chosen 24 Dec 2026 by measuring delivery of our kinds. relay.formstr.app and
 * relay.nostr.net also accept messages from a device whose clock is a minute
 * behind; relay.primal.net is the fastest.
 */
export const DEFAULT_RELAYS = [
  "wss://relay.formstr.app",
  "wss://relay.primal.net",
  "wss://relay.nostr.net",
];
/** Earlier defaults, moved to the new ones unless someone edited the list. */
const OLD_DEFAULT_RELAYS = [
  ["wss://relay.formstr.app", "wss://relay.damus.io"],
  ["wss://relay.formstr.app", "wss://relay.damus.io", "wss://nos.lol"],
];

function decodeNsec(nsec: string): Uint8Array {
  const { type, data } = nip19.decode(nsec);
  if (type !== "nsec") throw new Error(`expected an nsec, got ${type}`);
  return data as Uint8Array;
}

function decodeNpub(npub: string): string {
  const { type, data } = nip19.decode(npub);
  if (type !== "npub") throw new Error(`whitelist entry is not an npub: ${npub}`);
  return data as string;
}

/** Accept a public key as npub or 64-char hex; returns lowercase hex. */
export function decodePublicKey(value: string): string {
  const trimmed = value.trim();
  if (/^[0-9a-f]{64}$/i.test(trimmed)) return trimmed.toLowerCase();
  const { type, data } = nip19.decode(trimmed);
  if (type !== "npub") throw new Error("expected a public key (npub or hex)");
  return data as string;
}

/**
 * The accounts list gives no access, so a bad entry (or an older single-string
 * value) must never stop the home node from starting. Skip and log bad ones.
 */
function resolveOwners(value: HomeNodeConfig["owner"]): Set<string> {
  const raw: unknown = value;
  const entries: unknown[] =
    typeof raw === "string" ? [raw] : Array.isArray(raw) ? raw : raw == null ? [] : [raw];
  const owners = new Set<string>();
  for (const entry of entries) {
    if (typeof entry !== "string") {
      console.warn(`home-node: ignoring owner entry (not a public key): ${JSON.stringify(entry)}`);
      continue;
    }
    try {
      owners.add(decodePublicKey(entry));
    } catch (e) {
      console.warn(
        `home-node: ignoring owner entry ${JSON.stringify(entry)}: ${(e as Error).message}`,
      );
    }
  }
  return owners;
}

export function resolveConfig(raw: HomeNodeConfig, path: string): ResolvedConfig {
  if (!raw.nsec) throw new Error("config.nsec is required");
  if (!raw.relays?.length) throw new Error("config.relays must be non-empty");
  // An empty whitelist is valid: a fresh desktop install has no paired devices yet.

  const detected = detectHarnesses();
  let harness: HarnessConfig;
  let exposed: DetectedHarness[];
  let harnessAuto: boolean;

  if (raw.harness?.command) {
    // Explicit override wins as the default; still surface detected ones.
    // It works in its own folder if it names one, else the node's.
    harness = { ...raw.harness, cwd: raw.harness.cwd ?? raw.cwd };
    harnessAuto = false;
    exposed = [
      {
        id: "configured",
        name: raw.harness.command,
        command: raw.harness.command,
        args: raw.harness.args ?? [],
        path: resolveCommand(raw.harness.command) ?? raw.harness.command,
      },
      ...detected.filter((d) => d.command !== raw.harness!.command),
    ];
  } else {
    harnessAuto = true;
    exposed = detected;
    if (detected.length === 0) {
      // Not fatal: the node still runs and pairs devices; sessions fail until
      // an agent is installed (the desktop app's setup screen handles that).
      console.warn(
        "home-node: no ACP agent found on PATH (claude-agent-acp, opencode, agy, gemini); " +
          "sessions will fail until one is installed or config.harness is set",
      );
      harness = { command: "claude-agent-acp", args: [], cwd: raw.cwd };
    } else {
      harness = {
        command: detected[0].command,
        args: detected[0].args,
        env: detected[0].env,
        cwd: raw.cwd,
      };
    }
  }

  // Your own agents: add them, or replace how a found one is started.
  for (const a of raw.agents ?? []) {
    if (!a?.id || !a.command) continue;
    const entry: DetectedHarness = {
      id: a.id,
      name: a.name ?? a.id,
      command: a.command,
      args: a.args ?? [],
      env: a.env,
      path: resolveCommand(a.command) ?? a.command,
    };
    const i = exposed.findIndex((h) => h.id === a.id);
    if (i >= 0) exposed[i] = entry;
    else exposed.push(entry);
  }
  // The default agent you chose goes first.
  const preferred = raw.defaultAgent && exposed.find((h) => h.id === raw.defaultAgent);
  if (preferred) {
    exposed = [preferred, ...exposed.filter((h) => h !== preferred)];
    harness = { command: preferred.path, args: preferred.args, env: preferred.env, cwd: raw.cwd };
  }

  return {
    secretKey: decodeNsec(raw.nsec),
    relays: raw.relays,
    whitelist: new Set((raw.whitelist ?? []).map(decodeNpub)),
    owners: resolveOwners(raw.owner),
    harness,
    exposed,
    harnessAuto,
    model: raw.model ?? null,
    privacy: raw.privacy ?? "nip44",
    admin: {
      port: raw.admin?.port ?? DEFAULT_ADMIN_PORT,
      host: raw.admin?.host ?? "127.0.0.1",
      // The desktop app passes its own token so it can call the API.
      token: process.env.HOME_NODE_ADMIN_TOKEN || raw.admin?.token || "",
    },
    relay:
      raw.relay?.enabled === false
        ? null
        : (() => {
            const port = raw.relay?.port ?? DEFAULT_RELAY_PORT;
            // All interfaces by default, so a phone on the same network can use it.
            // It only carries paired-device traffic (see relay.ts).
            const host = raw.relay?.host ?? "0.0.0.0";
            const shown = host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host;
            return { port, host, url: `ws://${shown}:${port}` };
          })(),
    path,
    raw,
  };
}

/** A fresh config: new node key, default relays, no paired devices yet. */
export function defaultConfig(): HomeNodeConfig {
  return {
    nsec: nip19.nsecEncode(generateSecretKey()),
    relays: [...DEFAULT_RELAYS],
    whitelist: [],
    cwd: homedir(),
    privacy: "nip44",
    admin: { port: DEFAULT_ADMIN_PORT, host: "127.0.0.1", token: newToken() },
  };
}

function newToken(): string {
  return randomBytes(24).toString("base64url");
}

/**
 * Load config from a JSON file path (argv[2] or $HOME_NODE_CONFIG). If the
 * file doesn't exist, create it with defaultConfig() (owner-only, it holds the
 * node's secret key). This is the desktop app's first run.
 */
export function loadConfig(): ResolvedConfig {
  const path = process.argv[2] ?? process.env.HOME_NODE_CONFIG ?? "home-node.config.json";
  if (!existsSync(path)) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(defaultConfig(), null, 2) + "\n", { mode: 0o600 });
    console.log(`home-node: created a new config at ${path}`);
  }
  let raw: HomeNodeConfig;
  try {
    raw = JSON.parse(readFileSync(path, "utf8")) as HomeNodeConfig;
  } catch (err) {
    throw new Error(`could not read config at ${path}: ${(err as Error).message}`);
  }
  // relay.damus.io and nos.lol refuse or drop our connections.
  if (OLD_DEFAULT_RELAYS.some((old) => JSON.stringify(old) === JSON.stringify(raw.relays))) {
    raw.relays = [...DEFAULT_RELAYS];
    writeFileSync(path, JSON.stringify(raw, null, 2) + "\n", { mode: 0o600 });
  }
  if (!raw.admin?.token) {
    raw.admin = { ...raw.admin, token: newToken() };
    writeFileSync(path, JSON.stringify(raw, null, 2) + "\n", { mode: 0o600 });
  }
  return resolveConfig(raw, path);
}

/**
 * Add/remove an npub from the live whitelist AND persist it back to the config
 * file, so dashboard edits survive a restart. Returns the hex pubkey affected.
 */
export function updateWhitelist(
  cfg: ResolvedConfig,
  npub: string,
  action: "add" | "remove",
): string {
  const hex = decodeNpub(npub);
  const npubs = new Set(cfg.raw.whitelist);
  if (action === "add") {
    cfg.whitelist.add(hex);
    npubs.add(npub);
  } else {
    cfg.whitelist.delete(hex);
    npubs.delete(npub);
    if (cfg.raw.devices?.[npub]) {
      const { [npub]: _gone, ...rest } = cfg.raw.devices;
      cfg.raw.devices = rest;
    }
  }
  cfg.raw.whitelist = [...npubs];
  writeFileSync(cfg.path, JSON.stringify(cfg.raw, null, 2));
  return hex;
}

function persistOwners(cfg: ResolvedConfig): void {
  cfg.raw.owner = [...(cfg.owners ?? [])].map((hex) => nip19.npubEncode(hex));
  writeFileSync(cfg.path, JSON.stringify(cfg.raw, null, 2));
}

/**
 * Add an account to this computer, public key only, and persist it. Does not
 * touch the device allowlist: already-paired devices keep working.
 */
export function addOwner(cfg: ResolvedConfig, pubkey: string): string {
  const hex = decodePublicKey(pubkey);
  cfg.owners ??= new Set();
  cfg.owners.add(hex);
  persistOwners(cfg);
  return hex;
}

/** Remove an account from this computer and persist it. */
export function removeOwner(cfg: ResolvedConfig, pubkey: string): string {
  const hex = decodePublicKey(pubkey);
  cfg.owners ??= new Set();
  cfg.owners.delete(hex);
  persistOwners(cfg);
  return hex;
}

/** Remember a paired device's name, and persist it. */
export function rememberDevice(cfg: ResolvedConfig, npub: string, info: DeviceInfo): void {
  // Renaming keeps the date it was first connected.
  const addedAt = cfg.raw.devices?.[npub]?.addedAt ?? info.addedAt;
  cfg.raw.devices = { ...cfg.raw.devices, [npub]: { ...info, addedAt } };
  writeFileSync(cfg.path, JSON.stringify(cfg.raw, null, 2));
}

/**
 * Set the work folder (where the agent works), for sessions started from now
 * on, and persist it. Must be an existing folder, given as an absolute path.
 */
export function updateCwd(cfg: ResolvedConfig, cwd: string): void {
  if (!isAbsolute(cwd)) throw new Error("use a full path, like /home/you/projects");
  if (!existsSync(cwd) || !statSync(cwd).isDirectory()) throw new Error(`no such folder: ${cwd}`);
  cfg.raw.cwd = cwd;
  cfg.harness = { ...cfg.harness, cwd };
  writeFileSync(cfg.path, JSON.stringify(cfg.raw, null, 2));
}

/** Set the model live (affects newly spawned sessions) and persist it. */
/** Make an agent the default for new conversations. */
export function setDefaultAgent(cfg: ResolvedConfig, id: string): void {
  const agent = cfg.exposed.find((h) => h.id === id);
  if (!agent) throw new Error(`no agent "${id}" on this computer`);
  cfg.exposed = [agent, ...cfg.exposed.filter((h) => h !== agent)];
  cfg.harness = { command: agent.path, args: agent.args, env: agent.env, cwd: cfg.harness.cwd };
  cfg.raw.defaultAgent = id;
  writeFileSync(cfg.path, JSON.stringify(cfg.raw, null, 2));
}

/** Remember a choice (e.g. the model) as an agent's default for new conversations. */
export function rememberAgentDefault(
  cfg: ResolvedConfig,
  agent: string,
  configId: string,
  value: string,
): void {
  const all = cfg.raw.agentDefaults ?? {};
  if (all[agent]?.[configId] === value) return;
  cfg.raw.agentDefaults = { ...all, [agent]: { ...all[agent], [configId]: value } };
  writeFileSync(cfg.path, JSON.stringify(cfg.raw, null, 2));
}

export function updateModel(cfg: ResolvedConfig, model: string): void {
  const trimmed = model.trim();
  cfg.model = trimmed || null;
  cfg.raw.model = trimmed || undefined;
  writeFileSync(cfg.path, JSON.stringify(cfg.raw, null, 2));
}
