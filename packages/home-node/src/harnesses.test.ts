import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { agentDefaultEnv, bundledClaude, detectHarnesses, outdatedAgents } from "./harnesses";

describe("bundledClaude", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "karm-harness-"));
    for (const name of ["karm-claude", "claude"]) {
      writeFileSync(join(dir, name), "#!/bin/sh\n");
      chmodSync(join(dir, name), 0o755);
    }
    vi.stubEnv("KARM_CLAUDE_BIN", join(dir, "karm-claude"));
    vi.stubEnv("KARM_CLAUDE", "");
    vi.stubEnv("PATH", dir);
  });
  afterEach(() => vi.unstubAllEnvs());

  it("leaves the PATH alone when it runs your own Claude Code", () => {
    const env = bundledClaude()!.env!;
    expect(env.CLAUDE_CODE_EXECUTABLE).toBe(join(dir, "claude"));
    expect(env.PATH).toBeUndefined();
  });

  it("puts its stand-in for bun first only for the included copy", () => {
    vi.stubEnv("KARM_CLAUDE", "included");
    const env = bundledClaude()!.env!;
    expect(env.CLAUDE_CODE_EXECUTABLE).toBeUndefined();
    expect(env.PATH!.split(delimiter)[0]).toMatch(/karm-bun-shim/);
  });
});

describe("Codex", () => {
  let dir: string;
  const program = (name: string, says = "") => {
    writeFileSync(join(dir, name), `#!/bin/sh\necho "${says}"\n`);
    chmodSync(join(dir, name), 0o755);
  };
  const codex = () => detectHarnesses().filter((h) => h.id === "codex");
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "karm-codex-"));
    vi.stubEnv("KARM_CLAUDE_BIN", "");
    vi.stubEnv("PATH", dir);
  });
  afterEach(() => vi.unstubAllEnvs());

  it("needs nothing but Codex itself: this program is its adapter", () => {
    program("codex", "codex-cli 0.180.0");
    const [found] = codex();
    expect(found.name).toBe("Codex");
    expect(found.path).toBe(process.execPath);
    expect(found.args.at(-1)).toBe("codex-acp");
    expect(found.env).toEqual({ CODEX_PATH: join(dir, "codex") });
    expect(outdatedAgents()).toEqual([]);
  });

  it("is listed once when its adapter is installed too", () => {
    program("codex", "codex-cli 0.180.0");
    program("codex-acp");
    expect(codex()).toHaveLength(1);
    expect(codex()[0].path).toBe(process.execPath);
  });

  it("still runs an adapter that was installed without Codex", () => {
    program("codex-acp");
    expect(codex()[0].path).toBe(join(dir, "codex-acp"));
  });

  it("isn't offered when it's too old, and says so", () => {
    program("codex", "codex-cli 0.99.3");
    expect(codex()).toEqual([]);
    expect(outdatedAgents()).toEqual([{ name: "Codex", version: "0.99.3", needs: "0.166.0" }]);
  });

  it("is tried when its version can't be read", () => {
    program("codex", "hello");
    expect(codex()).toHaveLength(1);
  });

  it("isn't there without Codex", () => {
    expect(codex()).toEqual([]);
    expect(outdatedAgents()).toEqual([]);
  });
});

describe("agentDefaultEnv", () => {
  beforeEach(() => {
    vi.stubEnv("OPENCODE_DISABLE_FILEWATCHER", undefined);
    vi.stubEnv("OPENCODE_FILEWATCHER_DISABLE", undefined);
  });
  afterEach(() => vi.unstubAllEnvs());

  it("turns off opencode's file watcher, however opencode was set up", () => {
    for (const command of ["opencode", "/home/me/.opencode/bin/opencode", "opencode.cmd"])
      expect(agentDefaultEnv(command)).toEqual({ OPENCODE_DISABLE_FILEWATCHER: "1" });
  });

  it("leaves other agents alone", () => {
    expect(agentDefaultEnv("claude-agent-acp")).toEqual({});
  });

  it("keeps the user's own setting", () => {
    vi.stubEnv("OPENCODE_DISABLE_FILEWATCHER", "0");
    expect(agentDefaultEnv("opencode")).toEqual({});
  });
});
