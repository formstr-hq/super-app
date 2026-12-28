import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, it } from "vitest";

import { allowedUnasked } from "./taskAccess";

const root = mkdtempSync(join(tmpdir(), "karm-access-"));
const folder = join(root, "work");
mkdirSync(join(folder, "docs"), { recursive: true });
mkdirSync(join(root, "work-other"));
writeFileSync(join(folder, "a.md"), "");
symlinkSync(root, join(folder, "out"));
symlinkSync(join(root, "not-there-yet"), join(folder, "dead"));
const edit = (...paths: unknown[]) => ({
  kind: "edit",
  locations: paths.map((path) => ({ path })),
});

it.each([
  ["a file there", join(folder, "a.md"), true],
  ["a new file in new folders", join(folder, "x/y/new.md"), true],
  ["one named from the folder", "docs/b.md", true],
  ["a name that starts with dots inside", join(folder, "..notes.md"), false],
  ["a neighbour with a similar name", join(root, "work-other/a.md"), false],
  ["one above it", "../b.md", false],
  ["one through a link out of it", join(folder, "out/b.md"), false],
  ["a dead link, which writing would follow", join(folder, "dead"), false],
  ["git's hooks", join(folder, ".git/hooks/pre-commit"), false],
  ["a hidden file", ".bashrc", false],
  ["the folder itself", folder, false],
  ["nothing", undefined, false],
])("editing: %s", (_, path, allowed) => {
  expect(allowedUnasked("edit", folder, edit(path))).toBe(allowed);
});

it("editing covers every file named, and nothing but edits", () => {
  expect(allowedUnasked("edit", folder, edit("a.md", "docs/b.md"))).toBe(true);
  expect(allowedUnasked("edit", folder, edit("a.md", "/etc/passwd"))).toBe(false);
  expect(allowedUnasked("edit", folder, edit())).toBe(false);
  expect(allowedUnasked("edit", folder, { kind: "edit" })).toBe(false);
  expect(allowedUnasked("edit", folder, { ...edit("a.md"), kind: "execute" })).toBe(false);
  expect(allowedUnasked("edit", folder, undefined)).toBe(false);
  expect(allowedUnasked("anything", folder, { kind: "execute" })).toBe(true);
});
