/**
 * A card's own copy of the code, so agents on several cards don't change the
 * same files: a git worktree, on a branch of its own.
 *
 * The branch is in the project's own repository, so the work is there to look
 * at, merge or push like any other. Karm never merges or pushes it, and never
 * deletes a branch that an agent has worked on.
 */
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { join, relative, resolve } from "node:path";

export interface CardCopy {
  /** The worktree. */
  folder: string;
  /** Where in it agents work: the same place as the project's folder in its repository. */
  cwd: string;
  branch: string;
  /** The commit it started from. */
  base: string;
  /** The project's repository. */
  repo: string;
}

/** A copy couldn't be made or opened. What git says about it names folders on this computer. */
export class CopyProblem extends Error {
  /** For the others on a shared board. */
  readonly forOthers = "The card's copy of the code couldn't be opened on that computer.";
}

/**
 * Agents can change a repository's settings and the files in their copy, and Karm
 * runs git there without asking anyone. So not what those could have it run.
 */
const RUN_NOTHING = ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null"];

/** Checking out a large repository takes a while. */
const LIMIT_MS = 5 * 60_000;

function git(folder: string, ...args: string[]): Promise<string> {
  // Git run from a hook or another git command would be told to use that repository.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !/^GIT_(DIR|WORK_TREE|INDEX_FILE)$/.test(name)),
  );
  return new Promise((done, fail) =>
    execFile(
      "git",
      ["-C", folder, ...RUN_NOTHING, ...args],
      { env, timeout: LIMIT_MS, maxBuffer: 64 * 1024 * 1024 },
      (e, out, err) => {
        if (!e) return done(out.trim());
        const why = err.trim().split("\n").at(-1) || e.message;
        fail(new Error(why.replace(/^(fatal|error): /, "").slice(0, 500)));
      },
    ),
  );
}

const works = (what: Promise<unknown>) =>
  what.then(
    () => true,
    () => false,
  );

/** Can cards have copies of this folder? Only of what's committed in a git repository. */
export const hasCommit = (folder: string): Promise<boolean> =>
  works(git(folder, "rev-parse", "--verify", "--quiet", "HEAD^{commit}"));

/** A name for the branch and the folder: plain letters, whatever the card is called. */
function nameOf(card: { id: string; title: string }): string {
  const plain = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  const title = plain(card.title)
    .slice(0, 40)
    .replace(/^-+|-+$/g, "");
  const id = plain(card.id).replace(/-/g, "").slice(0, 8);
  return [title || "card", id].filter(Boolean).join("-");
}

interface MadeCopy {
  copy: CardCopy;
  /** The project's folder has changes that aren't committed, so they aren't in the copy. */
  without: boolean;
}

/** Make a card's copy, from the last commit in the project's folder. */
export async function makeCopy(
  folder: string,
  copies: string,
  card: { id: string; title: string },
): Promise<MadeCopy> {
  try {
    return await make(folder, copies, card);
  } catch (e) {
    throw new CopyProblem(
      `Couldn't make a copy of the code for this card: ${(e as Error).message}`,
    );
  }
}

async function make(
  folder: string,
  copies: string,
  card: { id: string; title: string },
): Promise<MadeCopy> {
  if (!(await hasCommit(folder)))
    throw new Error("The project's folder isn't a git repository with a commit.");
  const repo = realpathSync(await git(folder, "rev-parse", "--show-toplevel"));
  const base = await git(folder, "rev-parse", "HEAD");
  const without = !!(await git(folder, "status", "--porcelain"));
  mkdirSync(copies, { recursive: true });
  const name = nameOf(card);
  for (let n = 1; ; n++) {
    const own = n === 1 ? name : `${name}-${n}`;
    const at = join(realpathSync(copies), own);
    const branch = `karm/${own}`;
    if (existsSync(at) || (await works(git(repo, "rev-parse", "--verify", `refs/heads/${branch}`))))
      continue;
    // First the branch, which git makes only once: from there on it's this card's.
    await git(repo, "branch", "--no-track", branch, base);
    const copy = {
      folder: at,
      cwd: join(at, relative(repo, realpathSync(folder))),
      branch,
      base,
      repo,
    };
    try {
      await git(repo, "worktree", "add", "--quiet", at, branch);
      if (!existsSync(copy.cwd))
        throw new Error("The project's folder has to be committed before cards can have a copy.");
    } catch (e) {
      await discardCopy(copy);
      throw e;
    }
    return { copy, without };
  }
}

/** Undo a copy that no agent has worked in, with its branch. */
export async function discardCopy(copy: CardCopy): Promise<void> {
  await works(git(copy.repo, "worktree", "remove", "--force", copy.folder));
  await works(git(copy.repo, "branch", "-D", copy.branch));
}

/** Make sure a copy is there: it may have been removed since, here or by hand. */
export async function readyCopy(copy: CardCopy): Promise<void> {
  if (existsSync(copy.cwd)) return;
  // Somebody moved it. What else is in the copy may be work, so it isn't made again over that.
  if (existsSync(copy.folder))
    throw new CopyProblem(
      `The project's folder isn't in this card's copy any more. Put it back at ${copy.cwd} to go on.`,
    );
  try {
    // Git may still have it down as being there.
    await works(git(copy.repo, "worktree", "remove", "--force", copy.folder));
    if (!(await works(git(copy.repo, "rev-parse", "--verify", `refs/heads/${copy.branch}`))))
      await git(copy.repo, "branch", "--no-track", copy.branch, copy.base);
    await git(copy.repo, "worktree", "add", "--quiet", copy.folder, copy.branch);
  } catch (e) {
    throw new CopyProblem(`Couldn't open this card's copy of the code: ${(e as Error).message}`);
  }
}

/**
 * Git's own folder for a copy, as the repository has it: the `.git` in the copy
 * is a file there like any other, and could lead somewhere else by now.
 */
async function gitDirOf(copy: CardCopy): Promise<string> {
  const all = join(
    resolve(copy.repo, await git(copy.repo, "rev-parse", "--git-common-dir")),
    "worktrees",
  );
  const ours = existsSync(all)
    ? readdirSync(all).find((name) => {
        try {
          // Relative to there, if git was told to use relative paths.
          const at = readFileSync(join(all, name, "gitdir"), "utf8").trim();
          return resolve(all, name, at) === join(copy.folder, ".git");
        } catch {
          return false;
        }
      })
    : undefined;
  if (!ours) throw new Error("The project's repository doesn't know this card's copy any more.");
  return join(all, ours);
}

/** In `.karm/` but nobody's notes: its .gitignore, and files the person attached (attachments.ts). */
const NOT_NOTES = [".gitignore", "attachments"];

/** Is there anything in this folder's `.karm/` (docs.ts) that would be missed? */
function hasNotes(folder: string): boolean {
  try {
    return readdirSync(join(folder, ".karm")).some((name) => !NOT_NOTES.includes(name));
  } catch {
    return false;
  }
}

/**
 * Delete a copy's folder. Its branch stays, so it can be made again. Refused
 * while anything in it would be lost, except what git ignores, such as
 * installed packages.
 */
export async function removeCopy(copy: CardCopy): Promise<void> {
  if (existsSync(copy.folder)) {
    const there = [`--git-dir=${await gitDirOf(copy)}`, `--work-tree=${copy.folder}`];
    if (await git(copy.folder, ...there, "status", "--porcelain", "--untracked-files=all"))
      throw new Error("This card's copy has changes that aren't committed. Commit them first.");
    const kept = ["refs/heads", "refs/remotes", "refs/tags"];
    if (
      !(await git(
        copy.folder,
        ...there,
        "for-each-ref",
        "--count=1",
        "--contains",
        "HEAD",
        ...kept,
      ))
    )
      throw new Error(
        "This card's copy has commits that aren't on a branch. Put them on one first.",
      );
    if (hasNotes(copy.folder) || hasNotes(copy.cwd))
      throw new Error("This card's copy has notes in its .karm folder. Move them out first.");
  }
  await git(copy.repo, "worktree", "remove", copy.folder);
}
