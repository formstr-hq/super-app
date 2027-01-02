import { writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { LocalSigner } from "@formstr/core";
import { SHARED_BOARD_RELAYS } from "@formstr/core";
import type { NostrDuplex } from "@formstr/nostr-transport";
import { listen } from "@formstr/nostr-transport";
import { getDefaultEnvironment } from "@modelcontextprotocol/sdk/client/stdio.js";
import { getPublicKey, nip19 } from "nostr-tools";

import { AcceptedMessages } from "./acceptedMessages.js";
import { startAdminServer } from "./admin/server.js";
import { AgentModels } from "./agentModels.js";
import { trackAgents } from "./agents.js";
import { leaveAppImage } from "./appImage.js";
import { BoardStore } from "./boards.js";
import { MCP_PATH } from "./boardTools.js";
import { loadConfig, rememberAgentDefault, type ResolvedConfig } from "./config.js";
import { checkConnection, runConnection } from "./connectionPipe.js";
import { CONNECTION_COMMAND, ConnectionStore, surroundings } from "./connections.js";
import { FormstrDrive } from "./driveFiles.js";
import { ForOthers } from "./forOthers.js";
import { agentDefaultEnv, CODEX_COMMAND, extendPath, outdatedAgents } from "./harnesses.js";
import { HomeFiles } from "./homeFiles.js";
import { AgentHub, type AgentSpec } from "./hub.js";
import { connectDevice, startAgentProcess } from "./hubBridge.js";
import { resolveAdminHosts, toUrl } from "./net.js";
import { NotificationStore } from "./notifications.js";
import { Owner } from "./owner.js";
import { PAGES_COMMAND, pagesServer, runPagesTools } from "./pagesTools.js";
import { lanAddresses, Pairing } from "./pairing.js";
import { startNodePresence } from "./presence.js";
import { ProjectStore } from "./projects.js";
import { startEmbeddedRelay } from "./relay.js";
import { RunAccess } from "./runAccess.js";
import { createNodeRuntime } from "./runtime.js";
import { ClaudeMessages } from "./search.js";
import { HomeNodeState } from "./state.js";
import { TeamBoards } from "./teamBoards.js";
import { TeamRuns } from "./teamRuns.js";
import { trashClaudeTranscript } from "./transcripts.js";
import { watchWake } from "./wake.js";

/**
 * A relay refusing a connection or dropping one must never take the home node
 * down (it did, on 22 Dec, via an unhandled socket error). Network errors are
 * logged and ignored; anything else still stops the process, so real bugs
 * aren't hidden (the desktop app restarts it).
 */
const NETWORK_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "EPIPE",
  "ECONNABORTED",
  "ERR_SSL_WRONG_VERSION_NUMBER",
]);
function isNetworkError(err: unknown): boolean {
  const e = err as { code?: string; message?: string } | null;
  return (
    !!e &&
    (NETWORK_CODES.has(e.code ?? "") || /websocket|socket hang up|network/i.test(e.message ?? ""))
  );
}
function guard(kind: string) {
  return (err: unknown) => {
    if (isNetworkError(err)) {
      console.warn(`relay connection problem (ignored): ${(err as Error)?.message ?? err}`);
      return;
    }
    console.error(`${kind}:`, err);
    process.exit(1);
  };
}
process.on("uncaughtException", guard("uncaught exception"));
process.on("unhandledRejection", guard("unhandled rejection"));

/** Karm's own files, beside its config: never shown to devices. */
const PRIVATE_FILES = [
  "agent-key.json",
  "connections.json",
  "for-others.json",
  "run-access.json",
  "file-copies.json",
  "projects.json",
  "shared",
];

function main(): void {
  leaveAppImage();
  extendPath();
  const cfg: ResolvedConfig = loadConfig();
  // Stop agents left over from a run that was killed outright.
  trackAgents(
    `${cfg.path}.agents`,
    (cmd) => cfg.exposed.some((h) => cmd.includes(h.command)) || cmd.includes("karm-claude"),
  );
  const signer = new LocalSigner(cfg.secretKey);
  const myPubkey = getPublicKey(cfg.secretKey);
  const runtime = createNodeRuntime({ signer, myPubkey, privacy: cfg.privacy });
  const stopWatching = watchWake((why) => {
    console.log(why === "sleep" ? "woke up: checking relays" : "network changed: checking relays");
    runtime.wake();
  });
  const state = new HomeNodeState();

  let projects: ProjectStore | undefined;
  const files: HomeFiles = new HomeFiles({
    folders: () => [
      ...(cfg.harness.cwd ? [{ name: "Work folder", path: cfg.harness.cwd }] : []),
      ...(projects?.list() ?? []).flatMap((p) =>
        p.folder ? [{ name: p.name, path: p.folder }] : [],
      ),
    ],
    addresses: () => {
      if (!cfg.relay) return [];
      const { host, port } = cfg.relay;
      const everywhere = host === "0.0.0.0" || host === "::";
      return ["127.0.0.1", ...(everywhere ? lanAddresses() : [])].map((ip) => toUrl(ip, port));
    },
    copiesFile: join(dirname(cfg.path), "file-copies.json"),
    private: [
      cfg.path,
      `${cfg.path}.agents`,
      ...PRIVATE_FILES.map((f) => join(dirname(cfg.path), f)),
    ],
    log: (line) => console.log(line),
  });

  // Our own relay first: devices that can reach this machine use it, the rest
  // use the public relays.
  const localRelay = cfg.relay
    ? startEmbeddedRelay({
        port: cfg.relay.port,
        host: cfg.relay.host,
        nodePubkey: myPubkey,
        isDevice: (pk) => cfg.whitelist.has(pk),
        serve: files.serve,
      })
    : null;
  const relays = [...new Set(cfg.relay ? [cfg.relay.url, ...cfg.relays] : cfg.relays)];

  console.log("formstr home node");
  console.log("  npub:   ", nip19.npubEncode(myPubkey));
  console.log("  relays: ", relays.join(", "));
  console.log("  privacy:", cfg.privacy);
  console.log(
    `  exposed: ${cfg.exposed.map((h) => h.command).join(", ")}` +
      (cfg.harnessAuto ? " (auto-detected)" : ""),
  );
  console.log("  default:", cfg.harness.command, (cfg.harness.args ?? []).join(" "));

  const listener = listen({ runtime, signer, relays, privacy: cfg.privacy }, (pubkey: string) =>
    cfg.whitelist.has(pubkey),
  );
  const ocConfigPath = join(tmpdir(), "formstr-home-node-opencode.json");
  // Every agent installed here, the default first. Each starts the first time
  // a conversation needs it, in the work folder set now. (See hub.ts.)
  const agentSpecs = (): AgentSpec[] => {
    const def = cfg.exposed.find(
      (h) => h.command === cfg.harness.command || h.path === cfg.harness.command,
    );
    const ordered = def ? [def, ...cfg.exposed.filter((h) => h !== def)] : cfg.exposed;
    return ordered.map((h) => ({
      id: h.id,
      name: h.name,
      start: () => {
        let env = {
          ...agentDefaultEnv(h.command),
          ...h.env,
          ...(h === def ? cfg.harness.env : {}),
        };
        // opencode ignores OPENCODE_MODEL for ACP sessions — the model must come
        // from its config. We point OPENCODE_CONFIG at a tiny generated file that
        // just sets `model`; opencode merges it over the user's global config.
        if (cfg.model && h.command === "opencode") {
          writeFileSync(
            ocConfigPath,
            JSON.stringify({ $schema: "https://opencode.ai/config.json", model: cfg.model }),
          );
          env = { ...env, OPENCODE_CONFIG: ocConfigPath };
        }
        return startAgentProcess(
          { command: h.path, args: h.args, env, cwd: cfg.harness.cwd ?? homedir() },
          (line) => console.log(line),
        );
      },
    }));
  };
  try {
    projects = new ProjectStore(join(dirname(cfg.path), "projects.json"), () => [
      ...(cfg.owners ?? []),
    ]);
  } catch (e) {
    // Conversations still work; the file is left as it is to be repaired.
    console.error(`projects.json can't be read: ${(e as Error).message}`);
  }
  let connections: ConnectionStore | undefined;
  try {
    connections = new ConnectionStore(resolve(dirname(cfg.path), "connections.json"), (c) =>
      checkConnection(c, {
        env: { ...getDefaultEnvironment(), ...surroundings() },
        cwd: cfg.harness.cwd ?? homedir(),
      }),
    );
  } catch (e) {
    console.error(`connections.json can't be read: ${(e as Error).message}`);
  }
  const forOthers = new ForOthers(
    join(dirname(cfg.path), "for-others.json"),
    connections?.withheld(),
    (line) => console.error(line),
  );
  const adminHost = resolveAdminHosts(cfg.admin.host).hosts[0];
  const boards = new BoardStore(join(dirname(cfg.path), "boards"));
  const hub = new AgentHub({
    projects,
    boards,
    scheduledFile: join(dirname(cfg.path), "scheduled.json"),
    botRequestsFile: join(dirname(cfg.path), "bot-requests.json"),
    ...(projects && {
      team: (
        changed: (projectId: string) => void,
        askApp: (projectId: string, enough: () => boolean) => Promise<void>,
      ) =>
        new TeamBoards({
          dir: join(dirname(cfg.path), "shared"),
          projects,
          boards,
          relays: SHARED_BOARD_RELAYS,
          changed,
          askApp,
          log: (line) => console.log(line),
        }),
    }),
    mcpUrl: `${toUrl(adminHost === "::" ? "127.0.0.1" : adminHost, cfg.admin.port)}${MCP_PATH}`,
    connections,
    forOthers,
    drive: new FormstrDrive(),
    files,
    pages: () => pagesServer(resolve(dirname(cfg.path), "agent-key.json")),
    agents: agentSpecs,
    models: new AgentModels(join(dirname(cfg.path), "agent-models.json")),
    workFolder: () => cfg.harness.cwd ?? homedir(),
    log: (line) => console.log(line),
    accepted: new AcceptedMessages(join(dirname(cfg.path), "accepted-messages.json"), (line) =>
      console.error(line),
    ),
    notifications: new NotificationStore(
      join(dirname(cfg.path), "notifications.json"),
      undefined,
      (line) => console.error(line),
    ),
    // What you last picked for each agent (the older dashboard "model" setting
    // counts as opencode's).
    defaults: (id) => ({
      ...(id === "opencode" && cfg.model ? { model: cfg.model } : {}),
      ...cfg.raw.agentDefaults?.[id],
    }),
    remember: (id, configId, value) => rememberAgentDefault(cfg, id, configId, value),
    // Claude Code's adapter can't delete; its transcripts go to Karm's trash.
    deleteTranscript: async (id, sessionId) =>
      id.startsWith("claude-code") &&
      trashClaudeTranscript(sessionId, join(dirname(cfg.path), "deleted-conversations")),
    messages: new ClaudeMessages(),
  });
  const runAccess = new RunAccess(join(dirname(cfg.path), "run-access.json"), (line) =>
    console.error(line),
  );
  if (projects && hub.team && hub.cards) {
    const runs = new TeamRuns({
      access: runAccess,
      projects,
      team: hub.team,
      cards: hub.cards,
      agents: () => hub.agentChoices(),
      log: (line) => console.log(line),
    });
    hub.team.onRunEvent = (projectId, event) =>
      void runs
        .heard(projectId, event)
        .catch((e: Error) => console.log(`a teammate's request failed: ${e.message}`));
  }
  // Often enough to be on time, and soon after the computer wakes up.
  const schedule = setInterval(
    () =>
      void hub.scheduled
        ?.runDue()
        .catch((e: Error) => console.error(`a scheduled task failed: ${e.message}`)),
    20_000,
  );
  listener.onConnection((duplex: NostrDuplex) => {
    const npub = nip19.npubEncode(duplex.peer);
    const name = cfg.raw.devices?.[npub]?.name ?? "A device";
    connectDevice(duplex, hub, state, name);
  });

  const owner = new Owner({ cfg, nodePubkey: myPubkey, state });
  // Devices still holding a connection from before a restart open a new one now.
  void listener.announce([...cfg.whitelist].filter((pk) => pk !== myPubkey));
  const pairing = new Pairing({ cfg, runtime, signer, myPubkey, relays, state });
  const stopPairing = pairing.start();
  // Tell the account's other devices this computer is running, and stop when
  // it freezes or exits so they can say it isn't.
  const presence = startNodePresence({
    runtime,
    signer,
    relays: cfg.relays,
    log: (line) => console.log(line),
  });
  const admin = startAdminServer({
    cfg,
    state,
    myPubkey,
    relayStatus: () => runtime.status(),
    outdated: outdatedAgents(),
    busy: () => hub.live().some((s) => s.busy || s.waiting),
    owner,
    mcp: (token, msg) => hub.mcp(token, msg),
    extraRoutes: (req, res, url) =>
      runAccess.routes(req, res, url) || pairing.routes(req, res, url),
  });
  console.log("  admin:  ", admin.urls.join("  "));
  if (admin.ygg) console.log("  (also reachable over Yggdrasil; the admin API needs the token)");
  console.log("listening — waiting for whitelisted edge devices…");

  const shutdown = () => {
    console.log("\nshutting down…");
    admin.close();
    stopPairing();
    presence.stop();
    stopWatching();
    clearInterval(schedule);
    files.close();
    localRelay?.close();
    hub.stop();
    void listener.close().finally(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  // Inside the desktop app, stop when the app goes away (its pipe to us closes),
  // even if it was killed without a chance to stop us.
  if (process.env.KARM_DESKTOP) {
    process.stdin.on("end", shutdown);
    process.stdin.on("close", shutdown);
    process.stdin.resume();
  }
}

if (process.argv[2] === PAGES_COMMAND) void runPagesTools(process.argv[3]);
// Starts by being loaded, and talks over stdin and stdout.
else if (process.argv[2] === CODEX_COMMAND) void import("@agentclientprotocol/codex-acp");
else if (process.argv[2] === CONNECTION_COMMAND)
  runConnection(process.argv[3], process.argv[4]).then(
    () => process.exit(0),
    (e: Error) => {
      console.error(e.message);
      process.exit(1);
    },
  );
else main();
