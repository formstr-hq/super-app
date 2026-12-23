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
import { delimiter, join } from "node:path";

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
 * ACP-capable harnesses we know how to launch. Detection is by presence of the
 * command on PATH, so the user gets zero-config exposure of whatever they have
 * installed. Extend this list as more agents ship ACP support.
 */
export const KNOWN_HARNESSES: KnownHarness[] = [
  { id: "opencode", name: "opencode", command: "opencode", args: ["acp"] },
  // Zed's Claude Code ACP adapter (npm: @zed-industries/claude-agent-acp,
  // formerly claude-code-acp). Bundled as a dependency, so it's always found.
  { id: "claude-code", name: "Claude Code", command: "claude-agent-acp", args: [] },
  {
    id: "claude-code-legacy",
    name: "Claude Code (legacy adapter)",
    command: "claude-code-acp",
    args: [],
  },
  { id: "gemini", name: "Gemini CLI", command: "gemini", args: ["--experimental-acp"] },
];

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
  return {
    id: "claude-code-included",
    name: own ? "Claude Code (yours)" : "Claude Code (included)",
    command: bin,
    args: [],
    path: bin,
    env: {
      CLAUDE_AGENT_ACP_IS_SINGLE_FILE_BUN: "1",
      PATH: [shim, process.env.PATH].filter(Boolean).join(delimiter),
      ...(own ? { CLAUDE_CODE_EXECUTABLE: own } : {}),
    },
  };
}

/** Detect which known harnesses are installed on this machine (the bundled Claude first). */
export function detectHarnesses(): DetectedHarness[] {
  const bundled = bundledClaude();
  const found: DetectedHarness[] = bundled ? [bundled] : [];
  for (const h of KNOWN_HARNESSES) {
    const path = resolveCommand(h.command);
    if (path) found.push({ ...h, path });
  }
  return found;
}
