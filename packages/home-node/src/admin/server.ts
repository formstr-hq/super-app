import { timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { hostname } from "node:os";

import type { RelayLinkStatus } from "@formstr/nostr-transport";
import { nip19 } from "nostr-tools";

import { MCP_PATH } from "../boardTools.js";
import {
  rememberDevice,
  setDefaultAgent,
  updateCwd,
  updateModel,
  updateWhitelist,
  type ResolvedConfig,
} from "../config.js";
import type { OutdatedAgent } from "../harnesses.js";
import { resolveAdminHosts, toUrl } from "../net.js";
import type { Owner } from "../owner.js";
import type { HomeNodeState } from "../state.js";

import { DASHBOARD_HTML } from "./dashboard.js";

export interface AdminDeps {
  cfg: ResolvedConfig;
  state: HomeNodeState;
  myPubkey: string;
  /** Each relay in use, by url without a trailing slash (RelayLinks.status()). */
  relayStatus: () => Record<string, RelayLinkStatus>;
  /** An agent is working, or waiting for an answer: not a moment to restart the app. */
  busy?: () => boolean;
  /** The board tools, for agents on this computer. They have tokens of their own. */
  mcp?: (
    token: string,
    msg: object,
    signal?: AbortSignal,
  ) => object | null | undefined | Promise<object>;
  /** The accounts on this computer and any pending add waiting for a yes here. */
  owner?: Owner;
  /** Installed agents that are too old for Karm. */
  outdated?: OutdatedAgent[];
  /** Extra routes (e.g. pairing), tried before the built-in ones. Return true if handled. */
  extraRoutes?: (req: IncomingMessage, res: ServerResponse, url: URL) => boolean;
}

function buildStatus(deps: AdminDeps) {
  const { cfg, state, myPubkey, relayStatus } = deps;
  const owner = deps.owner?.status() ?? {
    owner: [...(cfg.owners ?? [])].map((hex) => nip19.npubEncode(hex)),
    pending: null,
  };
  return {
    node: {
      npub: nip19.npubEncode(myPubkey),
      relays: cfg.relays,
      localRelay: cfg.relay?.url ?? null,
      cwd: cfg.harness.cwd ?? cfg.raw.cwd ?? null,
      name: hostname(),
      privacy: cfg.privacy,
      harnessAuto: cfg.harnessAuto,
      model: cfg.model,
      // Auto-detected + configured ACPs; `default` is the one sessions route to.
      exposed: cfg.exposed.map((h) => ({
        id: h.id,
        name: h.name,
        command: h.command,
        args: h.args,
        default: h.command === cfg.harness.command || h.path === cfg.harness.command,
        /** Choices new conversations start with (the model you last picked…). */
        defaults: {
          ...(h.id === "opencode" && cfg.model ? { model: cfg.model } : {}),
          ...cfg.raw.agentDefaults?.[h.id],
        },
      })),
      /** Installed agents that are too old for Karm. */
      outdated: deps.outdated ?? [],
      /** Where to add your own agents (`agents` in this file). */
      configPath: cfg.path,
    },
    relayStatus: relayStatus(),
    owner: owner.owner,
    ownerPending: owner.pending,
    busy: deps.busy?.() ?? false,
    whitelist: cfg.raw.whitelist,
    devices: cfg.raw.whitelist.map((npub) => ({ npub, ...cfg.raw.devices?.[npub] })),
    sessions: state.snapshot().sessions,
  };
}

export async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as Record<string, unknown>;
  } catch {
    return {};
  }
}

export const json = (res: ServerResponse, code: number, body: unknown) => {
  res.writeHead(code, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};

/**
 * Origins allowed to call the API from a browser: Karm's own windows (Tauri,
 * Capacitor) and local development. Every call still needs the token; this
 * only decides which pages may read the responses.
 */
function allowedOrigin(origin: string | undefined): string | null {
  if (!origin) return null;
  if (
    origin === "tauri://localhost" ||
    origin === "http://tauri.localhost" ||
    origin === "https://tauri.localhost" ||
    origin === "capacitor://localhost" ||
    origin === "https://localhost" ||
    /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)
  )
    return origin;
  return null;
}

function tokenMatches(given: string | null, expected: string): boolean {
  if (!given || !expected) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** The token from `Authorization: Bearer …`, or `?token=` (EventSource can't set headers). */
function requestToken(req: IncomingMessage, url: URL): string | null {
  const auth = req.headers.authorization;
  if (auth?.startsWith("Bearer ")) return auth.slice(7);
  return url.searchParams.get("token");
}

const MAX_TOOL_CALL_BYTES = 1024 * 1024;

/** While a call waits for the person, tell the agent so this often. */
const STILL_WAITING_MS = 10_000;

/**
 * An answer that waits for the person. Agents give up on a silent server within
 * a minute, so it's a stream: started at once, with a sign of life until the answer.
 */
async function answerLater(
  res: ServerResponse,
  answer: Promise<object>,
  progressToken: string | number | undefined,
): Promise<void> {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store" });
  let progress = 0;
  const alive = () =>
    res.write(
      progressToken === undefined
        ? ": waiting\n\n"
        : `event: message\ndata: ${JSON.stringify({
            jsonrpc: "2.0",
            method: "notifications/progress",
            params: { progressToken, progress: ++progress, message: "Waiting for the person" },
          })}\n\n`,
    );
  alive();
  const timer = setInterval(alive, STILL_WAITING_MS);
  try {
    res.end(`event: message\ndata: ${JSON.stringify(await answer)}\n\n`);
  } finally {
    clearInterval(timer);
  }
}

/** One MCP call (streamable HTTP; we never push). */
async function answerTools(
  mcp: NonNullable<AdminDeps["mcp"]>,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  if (req.method !== "POST") return json(res, 405, { error: "POST only" });
  const token = req.headers.authorization?.replace(/^Bearer /, "") ?? "";
  if (mcp(token, {}) === undefined) return json(res, 401, { error: "missing or wrong token" });
  try {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const c of req) {
      size += (c as Buffer).length;
      if (size > MAX_TOOL_CALL_BYTES) return json(res, 413, { error: "too big" });
      chunks.push(c as Buffer);
    }
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as object | object[];
    const gone = new AbortController();
    res.once("close", () => gone.abort());
    const answers = [body].flat().map((m) => mcp(token, m ?? {}, gone.signal));
    if (answers.length === 1 && answers[0] instanceof Promise) {
      const meta = ([body].flat()[0] as { params?: { _meta?: { progressToken?: unknown } } }).params
        ?._meta?.progressToken;
      if (req.headers.accept?.includes("text/event-stream"))
        return await answerLater(
          res,
          answers[0],
          typeof meta === "string" || typeof meta === "number" ? meta : undefined,
        );
    }
    const said = (await Promise.all(answers)).filter((a) => a);
    if (!said.length) {
      res.writeHead(202);
      res.end();
      return;
    }
    json(res, 200, Array.isArray(body) ? said : said[0]);
  } catch {
    if (!res.headersSent) json(res, 400, { error: "send JSON" });
  }
}

const LOCKED_HTML = `<!doctype html><meta charset="utf-8"><title>Karm home node</title>
<body style="font:15px system-ui;max-width:520px;margin:80px auto;color:#222">
<h2>Karm home node</h2><p>Open this page from the Karm app, or use the link with the token that the
home node printed when it started.</p></body>`;

export interface AdminServer {
  /** Browser URLs the dashboard is reachable on (localhost + Yggdrasil, etc.). */
  urls: string[];
  /** The Yggdrasil address it bound to, if any. */
  ygg: string | null;
  close(): void;
}

/**
 * Start the admin dashboard and API, binding localhost and/or the Yggdrasil
 * address. Every API call needs the admin token; requests must name one of the
 * bound hosts (blocks DNS rebinding); POST bodies must be JSON (blocks plain
 * cross-site form posts).
 */
export function startAdminServer(deps: AdminDeps): AdminServer {
  const { cfg, state } = deps;
  const { hosts, ygg } = resolveAdminHosts(cfg.admin.host);
  const okHosts = new Set([
    "localhost",
    "127.0.0.1",
    "[::1]",
    ...hosts.map((h) => (h.includes(":") ? `[${h}]` : h)),
  ]);

  const handler = (req: IncomingMessage, res: ServerResponse) => {
    const hostHeader = (req.headers.host ?? "").replace(/:\d+$/, "");
    if (!okHosts.has(hostHeader)) {
      res.writeHead(403);
      res.end();
      return;
    }

    const origin = allowedOrigin(req.headers.origin);
    if (origin) {
      res.setHeader("access-control-allow-origin", origin);
      res.setHeader("vary", "origin");
      res.setHeader("access-control-allow-headers", "authorization, content-type");
      res.setHeader("access-control-allow-methods", "GET, POST, OPTIONS");
    }
    if (req.method === "OPTIONS") {
      res.writeHead(origin ? 204 : 403);
      res.end();
      return;
    }

    const url = new URL(req.url ?? "/", "http://localhost");
    const authed = tokenMatches(requestToken(req, url), cfg.admin.token);

    if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
      res.writeHead(authed ? 200 : 401, { "content-type": "text/html; charset=utf-8" });
      res.end(authed ? DASHBOARD_HTML.replace("__ADMIN_TOKEN__", cfg.admin.token) : LOCKED_HTML);
      return;
    }

    if (url.pathname === MCP_PATH && deps.mcp) {
      void answerTools(deps.mcp, req, res);
      return;
    }

    if (!url.pathname.startsWith("/api/")) {
      json(res, 404, { error: "not found" });
      return;
    }
    if (!authed) {
      json(res, 401, { error: "missing or wrong admin token" });
      return;
    }
    if (
      req.method === "POST" &&
      !(req.headers["content-type"] ?? "").startsWith("application/json")
    ) {
      json(res, 415, { error: "send JSON" });
      return;
    }

    if (deps.owner?.routes(req, res, url)) return;
    if (deps.extraRoutes?.(req, res, url)) return;

    if (req.method === "GET" && url.pathname === "/api/status") {
      json(res, 200, buildStatus(deps));
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/events") {
      res.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        connection: "keep-alive",
      });
      const send = () => res.write(`data: ${JSON.stringify(buildStatus(deps))}\n\n`);
      send();
      const onChange = () => send();
      state.on("change", onChange);
      const ping = setInterval(send, 5000); // also refresh relay status
      req.on("close", () => {
        state.off("change", onChange);
        clearInterval(ping);
      });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/sessions/kill") {
      void readJson(req).then((body) => {
        const ok = state.kill(String(body.id ?? ""));
        json(res, ok ? 200 : 404, { ok });
      });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/model") {
      void readJson(req).then((body) => {
        updateModel(cfg, String(body.model ?? ""));
        state.emit("change");
        json(res, 200, { ok: true, model: cfg.model });
      });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/cwd") {
      void readJson(req).then((body) => {
        try {
          updateCwd(cfg, String(body.cwd ?? "").trim());
          state.emit("change");
          json(res, 200, { ok: true, cwd: cfg.raw.cwd });
        } catch (e) {
          json(res, 400, { ok: false, error: (e as Error).message });
        }
      });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/default-agent") {
      void readJson(req).then((body) => {
        try {
          setDefaultAgent(cfg, String(body.id ?? ""));
          state.emit("change");
          json(res, 200, { ok: true });
        } catch (e) {
          json(res, 400, { ok: false, error: (e as Error).message });
        }
      });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/whitelist") {
      void readJson(req).then((body) => {
        const npub = String(body.npub ?? "");
        const action = body.action === "remove" ? "remove" : "add";
        try {
          const hex = updateWhitelist(cfg, npub, action);
          if (action === "add" && typeof body.name === "string")
            rememberDevice(cfg, npub, {
              name: body.name.slice(0, 60),
              platform: typeof body.platform === "string" ? body.platform.slice(0, 20) : undefined,
              addedAt: new Date().toISOString(),
            });
          // Cut a removed device off now, not just for its next attempt.
          if (action === "remove") state.killPeer(hex);
          state.emit("change");
          json(res, 200, { ok: true });
        } catch (e) {
          json(res, 400, { ok: false, error: (e as Error).message });
        }
      });
      return;
    }

    json(res, 404, { error: "not found" });
  };

  // A net.Server binds a single address, so run one server per host, all sharing
  // the same handler (localhost + the Yggdrasil address, etc.).
  const servers = hosts.map((host) => {
    const s = createServer(handler);
    s.on("error", (e) =>
      console.error(`admin bind ${host}:${cfg.admin.port} failed: ${e.message}`),
    );
    s.listen(cfg.admin.port, host);
    return s;
  });

  return {
    urls: hosts.map((h) => `${toUrl(h, cfg.admin.port)}/?token=${cfg.admin.token}`),
    ygg,
    close: () => servers.forEach((s) => s.close()),
  };
}
