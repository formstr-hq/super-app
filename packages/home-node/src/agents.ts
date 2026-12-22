/**
 * Keeping track of the agent processes this node starts, so none outlive it.
 *
 * On macOS and Linux each agent runs in its own process group, so stopping it
 * also stops what it started (Claude Code runs a CLI process underneath). The
 * pids are written next to the config: if the node is killed outright (no
 * chance to clean up), the next start stops the leftovers, after checking
 * each pid still belongs to an agent.
 */
import { execFileSync, type ChildProcess } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const isWindows = process.platform === "win32";
const running = new Map<number, ChildProcess>();
let pidFile: string | null = null;

function save(): void {
  if (!pidFile) return;
  try {
    writeFileSync(pidFile, [...running.keys()].join("\n"));
  } catch {
    /* best effort */
  }
}

function commandOf(pid: number): string | null {
  try {
    if (process.platform === "linux")
      return readFileSync(`/proc/${pid}/cmdline`, "utf8").replace(/\0/g, " ");
    if (process.platform === "darwin")
      return execFileSync("ps", ["-p", String(pid), "-o", "command="], { encoding: "utf8" });
  } catch {
    /* gone */
  }
  return null;
}

/** Stop an agent and everything it started. */
export function stopAgent(child: ChildProcess): void {
  if (child.pid === undefined || child.exitCode !== null) return;
  try {
    if (isWindows) child.kill();
    else process.kill(-child.pid, "SIGTERM"); // the whole process group
  } catch {
    child.kill();
  }
}

/** Options for spawning an agent in its own process group. */
export const agentSpawnOptions = { detached: !isWindows } as const;

export function agentStarted(child: ChildProcess): void {
  if (child.pid === undefined) return;
  running.set(child.pid, child);
  save();
  child.on("exit", () => {
    running.delete(child.pid!);
    save();
  });
}

/**
 * Remember agents in `file`, and stop any left over from a previous run that
 * was killed outright. `looksLikeAgent` guards against pid reuse.
 */
export function trackAgents(file: string, looksLikeAgent: (command: string) => boolean): void {
  pidFile = file;
  let stale: number[] = [];
  try {
    stale = readFileSync(file, "utf8")
      .split("\n")
      .map(Number)
      .filter((n) => n > 0);
  } catch {
    /* first run */
  }
  for (const pid of stale) {
    const cmd = commandOf(pid);
    if (!cmd || !looksLikeAgent(cmd)) continue;
    try {
      process.kill(isWindows ? pid : -pid, "SIGTERM");
      console.log(`stopped a leftover agent (pid ${pid})`);
    } catch {
      /* already gone */
    }
  }
  save();
}

// Whenever the node exits (normally, after an error, or on a signal it
// handles), stop its agents; left alone they'd run with nobody to talk to.
process.on("exit", () => {
  for (const child of running.values()) stopAgent(child);
});
