import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { bundledClaude } from "./harnesses";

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
