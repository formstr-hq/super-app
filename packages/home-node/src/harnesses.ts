import { spawnSync } from "node:child_process";
import {
  accessSync,
  chmodSync,
  constants,
  existsSync,
  mkdirSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir, userInfo } from "node:os";
import { basename, delimiter, join } from "node:path";

export interface KnownHarness {
  id: string;
  name: string;
  /** Executable to look for on PATH. */
  command: string;
  /** Args that put it into ACP-over-stdio mode. */
  args: string[];
  /** Extra environment it needs. */
  env?: Record<string, string>;
}

export interface DetectedHarness extends KnownHarness {
  /** Absolute path the command resolved to. */
  path: string;
}

/**
 * ACP-capable agents we know how to launch. Found by their command on PATH;
 * those with a `probe` must also mention ACP in their help output, because
 * older versions of the same program don't speak it. Extend this list as more
 * agents ship ACP support.
 */
export const KNOWN_HARNESSES: Array<
  KnownHarness & {
    /** Check the installed version speaks ACP: run with `--help`, look for this. */
    probe?: RegExp;
    /** Args to use instead, when the help output matches this (newer flags). */
    newer?: { match: RegExp; args: string[] };
  }
> = [
  // Zed's Claude Code ACP adapter (npm: @zed-industries/claude-agent-acp,
  // formerly claude-code-acp). The desktop app bundles its own (bundledClaude).
  { id: "claude-code", name: "Claude Code", command: "claude-agent-acp", args: [] },
  {
    id: "claude-code-legacy",
    name: "Claude Code (legacy adapter)",
    command: "claude-code-acp",
    args: [],
  },
  // Zed's adapter for OpenAI Codex (npm: @zed-industries/codex-acp).
  { id: "codex", name: "Codex", command: "codex-acp", args: [] },
  { id: "opencode", name: "opencode", command: "opencode", args: ["acp"], probe: /\bacp\b/i },
  {
    id: "gemini",
    name: "Gemini CLI",
    command: "gemini",
    args: ["--experimental-acp"],
    probe: /--(experimental-)?acp\b/,
    newer: { match: /--acp\b/, args: ["--acp"] },
  },
  // Google's Antigravity CLI. ACP is a subcommand; older versions don't have it.
  {
    id: "antigravity",
    name: "Antigravity",
    command: "agy",
    args: ["acp"],
    probe: /^\s*acp\b/m,
  },
  { id: "goose", name: "Goose", command: "goose", args: ["acp"], probe: /^\s*acp\b/m },
  {
    id: "qwen",
    name: "Qwen Code",
    command: "qwen",
    args: ["--experimental-acp"],
    probe: /--(experimental-)?acp\b/,
    newer: { match: /--acp\b/, args: ["--acp"] },
  },
  { id: "kimi", name: "Kimi CLI", command: "kimi", args: ["--acp"], probe: /--acp\b/ },
  { id: "auggie", name: "Auggie", command: "auggie", args: ["--acp"], probe: /--acp\b/ },
];

/** The help text of a command (both streams), or "" if it won't run quickly. */
function helpText(path: string): string {
  try {
    const r = spawnSync(path, ["--help"], { encoding: "utf8", timeout: 5000 });
    return `${r.stdout ?? ""}\n${r.stderr ?? ""}`;
  } catch {
    return "";
  }
}

/** Resolve a command against PATH (cross-platform). Returns the path or null. */
export function resolveCommand(command: string): string | null {
  const isWin = process.platform === "win32";
  const exts = isWin ? (process.env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";") : [""];
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const full = join(dir, command + ext);
      try {
        accessSync(full, constants.X_OK);
        return full;
      } catch {
        /* not here */
      }
    }
  }
  return null;
}

/**
 * Apps started from a desktop menu get a minimal PATH, without the places
 * people install CLIs. Add the usual ones so detection and spawned agents
 * behave as they would from a terminal. Call once at startup.
 */
export function extendPath(): void {
  const home = homedir();
  const extra =
    process.platform === "win32"
      ? [
          join(process.env.APPDATA ?? "", "npm"),
          join(home, ".bun", "bin"),
          join(home, ".local", "bin"),
        ]
      : [
          join(home, ".local", "bin"),
          join(home, ".bun", "bin"),
          join(home, ".opencode", "bin"),
          join(home, ".npm-global", "bin"),
          join(home, ".volta", "bin"),
          join(home, ".cargo", "bin"),
          "/usr/local/bin",
          "/opt/homebrew/bin",
          ...newestNvmBin(home),
        ];
  const have = new Set((process.env.PATH ?? "").split(delimiter));
  const add = extra.filter((d) => d && !have.has(d) && existsSync(d));
  if (add.length) process.env.PATH = [process.env.PATH, ...add].filter(Boolean).join(delimiter);
}

function newestNvmBin(home: string): string[] {
  const dir = join(home, ".nvm", "versions", "node");
  try {
    const versions = readdirSync(dir).sort((a, b) =>
      b.localeCompare(a, undefined, { numeric: true }),
    );
    return versions.length ? [join(dir, versions[0], "bin")] : [];
  } catch {
    return [];
  }
}

/**
 * Claude Code shipped inside the desktop app: the ACP adapter compiled into one
 * binary (KARM_CLAUDE_BIN, set by the app). It starts Claude Code as
 * `bun cli.js`, so we give it a `bun` that is the binary itself
 * (BUN_BE_BUN=1): nothing has to be installed.
 */
export function bundledClaude(): DetectedHarness | null {
  const bin = process.env.KARM_CLAUDE_BIN;
  if (!bin || !existsSync(bin)) return null;
  const shim = join(tmpdir(), `karm-bun-shim-${userInfo().username}`);
  mkdirSync(shim, { recursive: true });
  if (process.platform === "win32") {
    writeFileSync(join(shim, "bun.cmd"), `@echo off\r\nset BUN_BE_BUN=1\r\n"${bin}" %*\r\n`);
  } else {
    const file = join(shim, "bun");
    writeFileSync(file, `#!/bin/sh\nBUN_BE_BUN=1 exec "${bin}" "$@"\n`);
    chmodSync(file, 0o755);
  }
  // If Claude Code is installed on this computer, run that one: it updates
  // itself, so its models (and fixes) are current. The copy inside Karm is
  // only as new as the Karm build. KARM_CLAUDE=included forces the bundled one.
  const own = process.env.KARM_CLAUDE === "included" ? null : resolveCommand("claude");
  // Only the bundled copy (or a plain script) is started through `bun`. For
  // anything else the stand-in must stay off the PATH: the agent's own commands
  // inherit it, and a `bun build` there would get this binary, not Bun.
  const needsShim = !own || /\.[cm]?js$/.test(own);
  return {
    id: "claude-code-included",
    name: own ? "Claude Code (yours)" : "Claude Code (included)",
    command: bin,
    args: [],
    path: bin,
    env: {
      CLAUDE_AGENT_ACP_IS_SINGLE_FILE_BUN: "1",
      ...(needsShim ? { PATH: [shim, process.env.PATH].filter(Boolean).join(delimiter) } : {}),
      ...(own ? { CLAUDE_CODE_EXECUTABLE: own } : {}),
    },
  };
}

/**
 * Environment an agent needs however it was found (detected, or set up by hand
 * in the config). Anything the user set themselves wins over this.
 *
 * opencode starts a file watcher with each project it opens. On Linux, when the
 * user's inotify instances are used up (128 by default; a busy desktop gets
 * there), it waits for that watcher forever and never answers session/new.
 */
export function agentDefaultEnv(command: string): Record<string, string> {
  if (!/^opencode(\.(exe|cmd|bat))?$/i.test(basename(command))) return {};
  const set = process.env.OPENCODE_FILEWATCHER_DISABLE ?? process.env.OPENCODE_DISABLE_FILEWATCHER;
  return set === undefined ? { OPENCODE_DISABLE_FILEWATCHER: "1" } : {};
}

/** Detect which known harnesses are installed on this machine (the bundled Claude first). */
export function detectHarnesses(): DetectedHarness[] {
  const bundled = bundledClaude();
  const found: DetectedHarness[] = bundled ? [bundled] : [];
  for (const h of KNOWN_HARNESSES) {
    // The bundled Claude Code is the same agent as the adapter on PATH.
    if (bundled && h.id.startsWith("claude-code")) continue;
    const path = resolveCommand(h.command);
    if (!path) continue;
    let args = h.args;
    if (h.probe) {
      const help = helpText(path);
      if (!h.probe.test(help)) continue; // an older version without ACP
      if (h.newer?.match.test(help)) args = h.newer.args;
    }
    const { probe: _p, newer: _n, ...known } = h;
    found.push({ ...known, args, path });
  }
  return found;
}
