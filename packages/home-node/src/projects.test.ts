import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

import { beforeEach, describe, expect, it } from "vitest";

import { listFolders, ProjectStore } from "./projects";

let dir: string;
let file: string;
let store: ProjectStore;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "karm-projects-"));
  mkdirSync(join(dir, "work", "docs"), { recursive: true });
  writeFileSync(join(dir, "work", "docs", "CONTEXT.md"), "# Hello\n");
  writeFileSync(join(dir, "secret.txt"), "secret");
  file = join(dir, "projects.json");
  store = new ProjectStore(file);
});

describe("ProjectStore", () => {
  it("needs only a name, and keeps projects across restarts", () => {
    const p = store.save({ name: "  Taxes 2026 " });
    expect(p).toMatchObject({ name: "Taxes 2026", conversations: [] });
    expect(new ProjectStore(file).list()).toEqual([p]);
    expect(statSync(file).mode & 0o077).toBe(0);
    expect(() => store.save({ name: " " })).toThrow(/name/);
  });

  it("changes only the fields given, and clears emptied ones", () => {
    const p = store.save({ name: "Karm", goal: "Ship", status: "Going" });
    store.save({ id: p.id, status: "" });
    expect(store.list()[0]).toMatchObject({ name: "Karm", goal: "Ship" });
    expect(store.list()[0].status).toBeUndefined();
    expect(() => store.save({ id: "nope", name: "x" })).toThrow(/no longer exists/);
  });

  it("shows a folder in your home as ~, and accepts it that way", () => {
    const p = store.save({ name: "Home", folder: "~" });
    expect(p).toMatchObject({ folder: homedir(), folderLabel: "~" });
    expect(store.save({ id: p.id, folder: dir }).folderLabel).toBe(dir);
    expect(store.save({ id: p.id, folder: "" }).folderLabel).toBeUndefined();
  });

  it("lists only the folders that exist for the folder picker", () => {
    mkdirSync(join(dir, "work", "Beta"), { recursive: true });
    mkdirSync(join(dir, "work", "alpha"), { recursive: true });
    mkdirSync(join(dir, "work", "empty"), { recursive: true });
    writeFileSync(join(dir, "work", "notes.md"), "x");
    const listing = listFolders(join(dir, "work"), { cwd: join(dir, "work") });
    expect(listing.label).toBe(join(dir, "work"));
    expect(listing.folders.map((f) => f.name)).toEqual(["alpha", "Beta", "docs", "empty"]);
    expect(listing.folders[0].path).toBe(join(dir, "work", "alpha"));
    expect(listing.parent).toBe(join(dir));
    expect(listing.shortcuts.map((s) => s.name)).toEqual(["Home", "Work folder"]);
    expect(() => listFolders(join(dir, "missing"))).toThrow(/no folder/);
    expect(() => listFolders("work")).toThrow(/full path/);
    // A folder with no child folders is still a valid place to choose.
    expect(listFolders(join(dir, "work", "empty")).folders).toEqual([]);
    // With no path, starts at the work folder when it exists, else the home folder.
    expect(listFolders("", { cwd: join(dir, "work") }).label).toBe(join(dir, "work"));
    expect(listFolders("", { cwd: join(dir, "missing") }).path).toBe(homedir());
  });

  it("says plainly when a folder can't be opened", () => {
    if (process.getuid?.() === 0) return;
    const locked = join(dir, "locked");
    mkdirSync(locked);
    chmodSync(locked, 0o000);
    try {
      expect(() => listFolders(locked)).toThrow("You don't have permission to open this folder.");
    } finally {
      chmodSync(locked, 0o755);
    }
  });

  it("caps a huge folder alphabetically, not in filesystem order", () => {
    const big = join(dir, "big");
    mkdirSync(big);
    for (let i = 0; i < 505; i++) mkdirSync(join(big, `d${String(i).padStart(3, "0")}`));
    const listing = listFolders(big);
    expect(listing.truncated).toBe(true);
    expect(listing.folders).toHaveLength(500);
    expect(listing.folders[0].name).toBe("d000");
    expect(listing.folders.at(-1)?.name).toBe("d499");
  });

  it("keeps the context file inside the project's folder", () => {
    const folder = join(dir, "work");
    expect(() => store.save({ name: "x", folder: join(dir, "missing") })).toThrow(/no folder/);
    expect(() => store.save({ name: "x", folder: "work" })).toThrow(/full path/);
    expect(() => store.save({ name: "x", folder, context: "../secret.txt" })).toThrow(/inside/);
    symlinkSync(join(dir, "secret.txt"), join(folder, "link.md"));
    expect(() => store.save({ name: "x", folder, context: "link.md" })).toThrow(/inside/);
    expect(() => store.save({ name: "x", context: "docs/CONTEXT.md" })).toThrow(/folder first/);
    expect(store.list()).toEqual([]);
    expect(store.save({ name: "x", folder, context: "docs/CONTEXT.md" }).context).toBe(
      join("docs", "CONTEXT.md"),
    );
  });

  it("saves the context, but not over someone else's edit", () => {
    const path = join(dir, "work", "docs", "CONTEXT.md");
    const p = store.save({ name: "x", folder: join(dir, "work"), context: "docs/CONTEXT.md" });
    const open = store.readContext(p.id);
    expect(open.text).toBe("# Hello\n");
    const saved = store.writeContext(p.id, "# Mine\n", open.version);
    expect(readFileSync(path, "utf8")).toBe("# Mine\n");
    writeFileSync(path, "# The agent's longer edit\n");
    expect(() => store.writeContext(p.id, "# Late\n", saved.version)).toThrow(/changed/);
    expect(readFileSync(path, "utf8")).toBe("# The agent's longer edit\n");
  });

  it("holds only conversations someone added, once each", () => {
    const p = store.save({ name: "Karm" });
    store.keep(p.id, { sessionId: "s1", title: "Icons", agent: "claude-code" });
    store.keep(p.id, { sessionId: "s1", title: "Icons" });
    store.keep(p.id, { sessionId: "s2" });
    expect(store.list()[0].conversations.map((c) => c.sessionId)).toEqual(["s2", "s1"]);
    store.unkeep(p.id, "s2");
    expect(store.forgetConversation("s1")).toBe(true);
    expect(store.forgetConversation("s1")).toBe(false);
    expect(store.list()[0].conversations).toEqual([]);
    store.remove(p.id);
    expect(store.list()).toEqual([]);
  });

  it("links a shared board to one project even when asked twice at once", () => {
    const shared = { coordinate: `32301:${"a".repeat(64)}:board-1`, key: "nsec1test" };
    const first = store.linkShared({ name: "Karm" }, shared);
    const second = store.linkShared({ name: "Karm again" }, shared);
    expect(first.created).toBe(true);
    expect(first.project).toMatchObject({ name: "Karm", shared });
    expect(second.created).toBe(false);
    expect(second.project.id).toBe(first.project.id);
    expect(store.list()).toHaveLength(1);
    expect(() => store.linkShared({ name: "Bad" }, { ...shared, coordinate: "nope" })).toThrow(
      /shared project/,
    );
  });

  it("keeps the local folder chosen for a shared project on this computer", () => {
    const shared = { coordinate: `32301:${"a".repeat(64)}:board-2`, key: "nsec1test" };
    const work = join(dir, "work");
    const linked = store.linkShared({ name: "Karm", folder: work }, shared);
    expect(linked.project).toMatchObject({ folder: work, folderLabel: work });

    // A later link from a device that knows no folder keeps the one already set.
    expect(store.linkShared({ name: "Karm" }, shared).project.folder).toBe(work);
    // A newly chosen folder is checked on this computer and replaces it.
    expect(store.linkShared({ name: "Karm", folder: "~" }, shared).project.folderLabel).toBe("~");
    expect(() => store.linkShared({ name: "Karm", folder: "/no/such/folder" }, shared)).toThrow(
      /no folder/,
    );
    expect(store.list()[0].folder).toBe(homedir());
  });

  it("refuses to start on a damaged file instead of overwriting it", () => {
    writeFileSync(file, "{ not json");
    expect(() => new ProjectStore(file)).toThrow();
    expect(readFileSync(file, "utf8")).toBe("{ not json");
  });

  it("only gives cards their own copy of the code if that's chosen", () => {
    const store = new ProjectStore(join(mkdtempSync(join(tmpdir(), "karm-copies-")), "p.json"));
    const { id, copies } = store.save({ name: "Launch" });
    expect(copies).toBeUndefined();
    expect(store.save({ id, copies: true }).copies).toBe(true);
    expect(store.save({ id, goal: "Ship" }).copies).toBe(true);
    expect("copies" in store.save({ id, copies: false })).toBe(false);
  });

  it("keeps docs on this computer until someone chooses Pages", () => {
    const store = new ProjectStore(join(mkdtempSync(join(tmpdir(), "karm-docs-")), "p.json"));
    const { id, docs } = store.save({ name: "Launch" });
    expect(docs).toBeUndefined();
    expect(store.save({ id, docs: "pages" }).docs).toBe("pages");
    expect(store.save({ id, name: "Launch 2" }).docs).toBe("pages");
    expect(() => store.save({ id, docs: "elsewhere" })).toThrow();
    expect(store.save({ id, docs: "computer" }).docs).toBeUndefined();
  });

  it("records work as one of this computer's accounts, or none", () => {
    const [mine, other] = ["a".repeat(64), "b".repeat(64)];
    let here = [mine];
    const store = new ProjectStore(file, () => here);
    const { id } = store.save({ name: "Launch" });
    expect(store.accountOf(id)).toBeUndefined();
    expect(() => store.save({ id, account: { pubkey: other } })).toThrow(/isn't on this computer/);
    expect(() => store.save({ id, account: { pubkey: "nsec1x" } })).toThrow(/isn't an account/);
    store.save({ id, account: { pubkey: mine, name: "Al\nice" } });
    expect(store.save({ id, status: "Going" }).account).toEqual({ pubkey: mine, name: "Al ice" });
    // Removed from the computer: not used, but the project can still be changed.
    here = [];
    expect(store.accountOf(id)).toBeUndefined();
    expect(store.save({ id, name: "L", account: { pubkey: mine } }).account?.name).toBe("Al ice");
    expect(store.save({ id, account: null }).account).toBeUndefined();
  });
});
