/** A git repository for tests. */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const git = (folder: string, ...args: string[]) =>
  execFileSync("git", ["-C", folder, ...args], { encoding: "utf8" }).trim();

/** One with a commit, and where its copies go. */
export function repository() {
  const top = realpathSync(mkdtempSync(join(tmpdir(), "karm-git-")));
  const folder = join(top, "repo");
  mkdirSync(join(folder, "app"), { recursive: true });
  git(folder, "init", "-q", "-b", "main");
  git(folder, "config", "user.name", "Test");
  git(folder, "config", "user.email", "test@example.com");
  git(folder, "config", "commit.gpgsign", "false");
  writeFileSync(join(folder, "app/index.js"), "one\n");
  writeFileSync(join(folder, ".gitignore"), "node_modules\n.env\n");
  git(folder, "add", ".");
  git(folder, "commit", "-qm", "First");
  return { folder, copies: join(top, "copies") };
}
