import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { BoardStore } from "./boards";
import { createDoc, listDocs, makeProjectFolder, readDoc, writeDoc } from "./docs";

const scratch = () => mkdtempSync(join(tmpdir(), "karm-boards-"));

describe("BoardStore", () => {
  it("keeps cards across restarts, in the order they were put", () => {
    const dir = scratch();
    const b = new BoardStore(dir);
    const [one, two, three] = ["one", "two", "three"].map((title) => b.add("p", { title }));
    b.move("p", three.id, "todo", 0);
    b.move("p", one.id, "doing");
    b.move("p", two.id, "doing", 0);
    const titles = (s: BoardStore, col: string) =>
      s
        .get("p")
        .cards.filter((c) => c.column === col)
        .map((c) => c.title);
    const again = new BoardStore(dir);
    expect(titles(again, "todo")).toEqual(["three"]);
    expect(titles(again, "doing")).toEqual(["two", "one"]);
    expect(again.counts("p")).toEqual({ todo: 1, doing: 2, review: 0, done: 0 });
  });

  it("adds a card once, however often a device tries", () => {
    const b = new BoardStore(scratch());
    const id = "0b8f7a52-3a44-4c7c-9a35-0d2f3f1d7c11";
    b.add("p", { id, title: "x" });
    expect(b.add("p", { id, title: "x" }).id).toBe(id);
    expect(b.get("p").cards).toHaveLength(1);
    expect(b.add("p", { id: "../x", title: "y" }).id).not.toBe("../x");
  });

  it("checks what it's given", () => {
    const b = new BoardStore(scratch());
    expect(() => b.add("p", { title: " " })).toThrow(/title/);
    const card = b.add("p", { title: "x" });
    expect(() => b.move("p", card.id, "elsewhere")).toThrow(/column/);
    expect(() => b.move("p", "nope", "done")).toThrow(/no longer exists/);
    expect(() => b.get("../p")).toThrow();
  });

  it("opens boards from before authors were recorded", () => {
    const dir = scratch();
    const comment = { id: "m", by: "person", name: "You", text: "Hi", at: "" };
    const old = { id: "c", title: "Old", description: "", column: "todo", links: [] };
    writeFileSync(
      join(dir, "p.json"),
      JSON.stringify({ cards: [{ ...old, comments: [comment] }], sessions: [] }),
    );
    const b = new BoardStore(dir);
    expect(b.card("p", "c").comments).toEqual([comment]);
    const account = { pubkey: "a".repeat(64), name: "Alice" };
    b.update("p", "c", { title: "Old" }, { account }); // changes nothing
    expect(b.card("p", "c").editors).toBeUndefined();
    b.update("p", "c", { title: "New" }, { account });
    b.update("p", "c", { title: "Newer" }, { account });
    expect(new BoardStore(dir).card("p", "c")).toMatchObject({ editors: [{ account }] });
    expect(b.card("p", "c").author).toBeUndefined();
  });

  it("makes a text a person's when they save it, but not when their agent does", () => {
    const b = new BoardStore(scratch());
    const [alice, bob] = ["a", "b"].map((c) => ({ account: { pubkey: c.repeat(64) } }));
    const agent = { ...alice, agent: "Claude" };
    const { id } = b.add("p", { title: "Plan", description: "One" }, bob);
    b.update("p", id, { description: "One, two" }, agent);
    expect(b.card("p", id)).toMatchObject({ titleBy: [bob], descriptionBy: [bob, agent] });
    b.update("p", id, { description: "Two" }, alice);
    expect(b.card("p", id)).toMatchObject({ titleBy: [bob], descriptionBy: [alice] });
    b.update("p", id, { title: "Mine" }); // a person, no account
    expect(b.card("p", id).titleBy).toBeUndefined();
  });

  it("doesn't write over a damaged board", () => {
    const dir = scratch();
    writeFileSync(join(dir, "p.json"), "{oops");
    const b = new BoardStore(dir);
    expect(() => b.add("p", { title: "x" })).toThrow(/can't be read/);
    expect(readFileSync(join(dir, "p.json"), "utf8")).toBe("{oops");
  });
});

describe("docs", () => {
  it("lists the folder's markdown, not what's hidden, installed or linked in", () => {
    const outside = scratch();
    writeFileSync(join(outside, "secret.md"), "no");
    const dir = scratch();
    for (const d of ["notes", "node_modules", ".git"]) {
      mkdirSync(join(dir, d));
      writeFileSync(join(dir, d, "a.md"), "x");
    }
    writeFileSync(join(dir, "launch-plan.md"), "x");
    writeFileSync(join(dir, "code.ts"), "x");
    symlinkSync(join(outside, "secret.md"), join(dir, "link.md"));
    expect(
      listDocs(dir)
        .map((d) => d.path)
        .sort(),
    ).toEqual(["launch-plan.md", "notes/a.md"]);
    expect(listDocs(dir).find((d) => d.path === "launch-plan.md")?.title).toBe("launch plan");
    expect(() => readDoc(dir, "link.md")).toThrow(/inside/);
    expect(() => readDoc(dir, join(outside, "secret.md"))).toThrow(/inside/);
    expect(() => readDoc(dir, "code.ts")).toThrow(/markdown/);
  });

  it("creates and saves, but not over a change made meanwhile", () => {
    const dir = scratch();
    const doc = createDoc(dir, "Launch / plan: कर्म");
    expect(doc.path).toBe("Launch-plan-कर्म.md");
    expect(() => createDoc(dir, "Launch / plan: कर्म")).toThrow(/already/);
    const saved = writeDoc(dir, doc.path, "mine", doc.version);
    writeFileSync(join(dir, doc.path), "the agent's longer text");
    expect(() => writeDoc(dir, doc.path, "mine again", saved.version)).toThrow(/changed/);
    expect(readDoc(dir, doc.path).text).toBe("the agent's longer text");
  });

  it("keeps new docs out of git, and still lists them", () => {
    const repo = scratch();
    const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args]).toString();
    git("init", "-q");
    const sub = join(repo, "app");
    mkdirSync(sub);
    const doc = createDoc(sub, "Research");
    expect(doc.path).toBe(".karm/Research.md");
    expect(listDocs(sub).map((d) => d.path)).toEqual([".karm/Research.md"]);
    expect(writeDoc(sub, doc.path, "found it", doc.version).text).toBe("found it");
    git("add", "-A");
    expect(git("status", "--porcelain")).toBe("");
  });

  it("never reuses a folder that's already there", () => {
    const home = scratch();
    expect(makeProjectFolder("../Taxes", home)).toBe(join(home, "Karm", "Taxes"));
    expect(makeProjectFolder("Taxes", home)).toBe(join(home, "Karm", "Taxes-2"));
  });
});
