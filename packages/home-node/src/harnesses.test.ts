import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { agentDefaultEnv, bundledClaude } from "./harnesses";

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
