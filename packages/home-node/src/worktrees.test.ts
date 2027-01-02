import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

import { describe, expect, it } from "vitest";

import { git, repository } from "./testRepository";
import { CopyProblem, hasCommit, makeCopy, readyCopy, removeCopy } from "./worktrees";

const card = (title = "Fix the login", id = "418839ad-d88c-4570") => ({ id, title });

describe("a card's own copy of the code", () => {
  it("is a folder on a branch of its own, beside the project's", async () => {
    const { folder, copies } = repository();
    const { copy } = await makeCopy(folder, copies, card());
    expect(copy.branch).toBe("karm/fix-the-login-418839ad");
    expect(git(copy.folder, "branch", "--show-current")).toBe(copy.branch);
    expect(copy.base).toBe(git(folder, "rev-parse", "HEAD"));
    writeFileSync(join(copy.folder, "app/index.js"), "two\n");
    expect(readFileSync(join(folder, "app/index.js"), "utf8")).toBe("one\n");
    expect(git(folder, "status", "--porcelain")).toBe("");
    expect(git(folder, "branch", "--show-current")).toBe("main");
  });

  it("can be made for several cards at once, also with the same title", async () => {
    const { folder, copies } = repository();
    const made = await Promise.all(
      [1, 2, 3, 4, 5, 6].map((n) => makeCopy(folder, copies, card("Same", `same-id-${n}`))),
    );
    expect(new Set(made.map((m) => m.copy.folder)).size).toBe(6);
    expect(new Set(made.map((m) => m.copy.branch)).size).toBe(6);
  });

  it("works in the same place, if the project is a folder inside the repository", async () => {
    const { folder, copies } = repository();
    const { copy } = await makeCopy(join(folder, "app"), copies, card());
    expect(copy.cwd).toBe(join(copy.folder, "app"));
    mkdirSync(join(folder, "new"));
    await expect(makeCopy(join(folder, "new"), copies, card("New"))).rejects.toThrow(/committed/);
    expect(git(folder, "worktree", "list").split("\n")).toHaveLength(2);
    expect(git(folder, "branch", "--list", "karm/new*")).toBe("");
  });

  it("says when the project's folder has changes that aren't in it", async () => {
    const { folder, copies } = repository();
    expect((await makeCopy(folder, copies, card())).without).toBe(false);
    writeFileSync(join(folder, "draft.txt"), "x");
    expect((await makeCopy(folder, copies, card("Another"))).without).toBe(true);
  });

  it("has a name git and every file system accept, whatever the card is called", async () => {
    const { folder, copies } = repository();
    for (const title of ["--force ../../x; rm", "लॉगिन ठीक करो", "..", "a".repeat(200)]) {
      const { copy } = await makeCopy(folder, copies, card(title, "../../evil"));
      expect(copy.branch).toMatch(/^karm\/[a-z0-9]+(-[a-z0-9]+)*$/);
      expect(copy.folder.startsWith(copies)).toBe(true);
    }
  });

  it("needs a repository with a commit", async () => {
    const empty = mkdtempSync(join(tmpdir(), "karm-git-"));
    expect(await hasCommit(empty)).toBe(false);
    await expect(makeCopy(empty, join(empty, "copies"), card())).rejects.toThrow(/git repository/);
    git(empty, "init", "-q");
    expect(await hasCommit(empty)).toBe(false);
    expect(await hasCommit(repository().folder)).toBe(true);
  });

  it("leaves nothing behind when git can't make it", async () => {
    const { folder, copies } = repository();
    writeFileSync(join(folder, ".gitattributes"), "*.js filter=broken\n");
    git(folder, "add", ".");
    git(folder, "commit", "-qm", "Filter");
    git(folder, "config", "filter.broken.clean", "cat");
    git(folder, "config", "filter.broken.smudge", "false");
    git(folder, "config", "filter.broken.required", "true");
    await expect(makeCopy(folder, copies, card())).rejects.toThrow(/Couldn't make a copy/);
    expect(git(folder, "branch", "--list", "karm/*")).toBe("");
    expect(git(folder, "worktree", "list").split("\n")).toHaveLength(1);
  });

  it("says what went wrong without paths, for people on a shared board", async () => {
    const { folder, copies } = repository();
    const { copy } = await makeCopy(folder, copies, card());
    await removeCopy(copy);
    git(folder, "checkout", "-q", copy.branch);
    const e = await readyCopy(copy).catch((e: unknown) => e);
    expect(e).toBeInstanceOf(CopyProblem);
    expect((e as CopyProblem).message).toContain(folder);
    expect((e as CopyProblem).forOthers).not.toContain(folder);
    expect((e as CopyProblem).forOthers).not.toContain(copy.branch);
  });
});

describe("removing a copy", () => {
  it("keeps the branch with its commits, and can be undone", async () => {
    const { folder, copies } = repository();
    const { copy } = await makeCopy(folder, copies, card());
    writeFileSync(join(copy.folder, "done.txt"), "done");
    git(copy.folder, "add", ".");
    git(copy.folder, "commit", "-qm", "Done");
    mkdirSync(join(copy.folder, "node_modules"));
    await removeCopy(copy);
    expect(existsSync(copy.folder)).toBe(false);
    expect(git(folder, "show", `${copy.branch}:done.txt`)).toBe("done");

    await readyCopy(copy);
    expect(readFileSync(join(copy.folder, "done.txt"), "utf8")).toBe("done");
    expect(git(copy.folder, "branch", "--show-current")).toBe(copy.branch);
  });

  it("works when git keeps relative paths", async () => {
    const { folder, copies } = repository();
    const { copy } = await makeCopy(folder, copies, card());
    const dir = git(copy.folder, "rev-parse", "--absolute-git-dir");
    writeFileSync(join(dir, "gitdir"), `${relative(dir, join(copy.folder, ".git"))}\n`);
    writeFileSync(join(copy.folder, "draft.txt"), "x");
    await expect(removeCopy(copy)).rejects.toThrow(/aren't committed/);
  });

  it("is refused while it has work that isn't committed, or an agent's notes", async () => {
    const { folder, copies } = repository();
    const { copy } = await makeCopy(folder, copies, card());
    writeFileSync(join(copy.folder, "draft.txt"), "x");
    await expect(removeCopy(copy)).rejects.toThrow(/aren't committed/);
    rmSync(join(copy.folder, "draft.txt"));
    mkdirSync(join(copy.folder, ".karm"));
    writeFileSync(join(copy.folder, ".karm/.gitignore"), "*\n");
    writeFileSync(join(copy.folder, ".karm/notes.md"), "x");
    await expect(removeCopy(copy)).rejects.toThrow(/notes/);
    expect(existsSync(join(copy.folder, ".karm/notes.md"))).toBe(true);
    rmSync(join(copy.folder, ".karm/notes.md"));
    // What the person attached in a chat is still where they took it from.
    mkdirSync(join(copy.folder, ".karm/attachments/m1"), { recursive: true });
    writeFileSync(join(copy.folder, ".karm/attachments/m1/photo.png"), "x");
    await removeCopy(copy);
    expect(existsSync(copy.folder)).toBe(false);
  });

  it("is refused while it has commits that are on no branch", async () => {
    const { folder, copies } = repository();
    const { copy } = await makeCopy(folder, copies, card());
    git(copy.folder, "checkout", "-q", "--detach");
    git(copy.folder, "commit", "-q", "--allow-empty", "-m", "Lost");
    await expect(removeCopy(copy)).rejects.toThrow(/aren't on a branch/);
    git(copy.folder, "branch", "found");
    await removeCopy(copy);
  });

  it("is fine if someone deleted the folder or the branch themselves", async () => {
    const { folder, copies } = repository();
    const { copy } = await makeCopy(folder, copies, card());
    rmSync(copy.folder, { recursive: true });
    await readyCopy(copy);
    expect(existsSync(join(copy.folder, "app/index.js"))).toBe(true);

    rmSync(copy.folder, { recursive: true });
    await removeCopy(copy);
    git(folder, "branch", "-D", copy.branch);
    await readyCopy(copy);
    expect(git(copy.folder, "branch", "--show-current")).toBe(copy.branch);
  });

  it("never deletes work because the project's folder in it was moved", async () => {
    const { folder, copies } = repository();
    const { copy } = await makeCopy(join(folder, "app"), copies, card());
    renameSync(copy.cwd, join(copy.folder, "web"));
    writeFileSync(join(copy.folder, "draft.txt"), "not committed");
    await expect(readyCopy(copy)).rejects.toThrow(/isn't in this card's copy any more/);
    expect(readFileSync(join(copy.folder, "draft.txt"), "utf8")).toBe("not committed");
    expect(existsSync(join(copy.folder, "web/index.js"))).toBe(true);
  });

  it("runs nothing an agent left in it", async () => {
    const { folder, copies } = repository();
    const { copy } = await makeCopy(folder, copies, card());
    const ran = join(copies, "ran");
    const script = join(copies, "script.sh");
    writeFileSync(script, `#!/bin/sh\necho x >> "${ran}"\n`, { mode: 0o755 });
    // Settings of the repository, which an agent can change from its copy.
    git(copy.folder, "config", "core.fsmonitor", script);
    // Hooks kept with the code, as husky does.
    git(copy.folder, "config", "core.hooksPath", ".hooks");
    mkdirSync(join(copy.folder, ".hooks"));
    writeFileSync(join(copy.folder, ".hooks/post-checkout"), `#!/bin/sh\n"${script}"\n`, {
      mode: 0o755,
    });
    git(copy.folder, "add", ".");
    git(copy.folder, "commit", "-qm", "Hooks");
    rmSync(ran, { force: true });
    await removeCopy(copy);
    await readyCopy(copy);
    await makeCopy(folder, copies, card("Another"));
    expect(existsSync(ran)).toBe(false);

    // A repository of its own in place of ours.
    const own = mkdtempSync(join(tmpdir(), "karm-own-"));
    git(own, "init", "-q");
    writeFileSync(join(copy.folder, "draft.txt"), "x");
    writeFileSync(join(copy.folder, ".git"), `gitdir: ${join(own, ".git")}\n`);
    await expect(removeCopy(copy)).rejects.toThrow();
    expect(existsSync(join(copy.folder, "draft.txt"))).toBe(true);
    expect(existsSync(ran)).toBe(false);
  });

  it("isn't made again on a branch that's open somewhere else", async () => {
    const { folder, copies } = repository();
    const { copy } = await makeCopy(folder, copies, card());
    await removeCopy(copy);
    git(folder, "checkout", "-q", copy.branch);
    await expect(readyCopy(copy)).rejects.toThrow(/already/);
  });
});
