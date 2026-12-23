import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { trashClaudeTranscript } from "./transcripts";

describe("trashClaudeTranscript", () => {
  it("moves the transcript to the trash, keeping its folder", () => {
    const root = mkdtempSync(join(tmpdir(), "karm-tr-"));
    const projects = join(root, "projects");
    mkdirSync(join(projects, "-home-me-app"), { recursive: true });
    const id = "185ff9a3-118a-4d8f-b053-14fe5f462c3e";
    writeFileSync(join(projects, "-home-me-app", `${id}.jsonl`), "{}\n");
    expect(trashClaudeTranscript(id, join(root, "trash"), projects)).toBe(true);
    expect(existsSync(join(projects, "-home-me-app", `${id}.jsonl`))).toBe(false);
    expect(existsSync(join(root, "trash", "-home-me-app", `${id}.jsonl`))).toBe(true);
  });

  it("refuses anything that isn't a plain session id", () => {
    const root = mkdtempSync(join(tmpdir(), "karm-tr-"));
    expect(trashClaudeTranscript("../../etc/passwd", join(root, "t"), root)).toBe(false);
    expect(trashClaudeTranscript("abc/def", join(root, "t"), root)).toBe(false);
  });
});
