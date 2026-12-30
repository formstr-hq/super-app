/**
 * Claude Code keeps each conversation as a transcript file:
 * `~/.claude/projects/<folder, dashed>/<session id>.jsonl` (or under
 * $CLAUDE_CONFIG_DIR). Its ACP adapter can list and reopen them but not
 * delete them, so Karm does: the file moves to a trash folder next to the
 * home node's config rather than being erased, in case it was a mistake.
 */
import { existsSync, mkdirSync, readdirSync, renameSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const SESSION_ID = /^[0-9a-f-]{8,64}$/i;

export function claudeProjectsDir(): string {
  return join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude"), "projects");
}

/** Move a Claude Code conversation's transcript to `trashDir`. False if not found. */
export function trashClaudeTranscript(
  sessionId: string,
  trashDir: string,
  projects = claudeProjectsDir(),
): boolean {
  // Only ever a plain id: never a path.
  if (!SESSION_ID.test(sessionId)) return false;
  let moved = false;
  let folders: string[] = [];
  try {
    folders = readdirSync(projects);
  } catch {
    return false;
  }
  for (const folder of folders) {
    const file = join(projects, folder, `${sessionId}.jsonl`);
    if (!existsSync(file)) continue;
    const to = join(trashDir, folder, `${sessionId}.jsonl`);
    mkdirSync(dirname(to), { recursive: true });
    renameSync(file, to);
    moved = true;
  }
  return moved;
}
