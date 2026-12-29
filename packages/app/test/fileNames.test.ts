import { readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, it } from "vitest";

const packages = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

/**
 * Windows and macOS don't tell `CardMedia` from `cardMedia`, so with both a
 * `CardMedia.tsx` and a `cardMedia.ts`, importing one opens the other. Linux,
 * where the tests run, doesn't mind; only the app builds failed.
 */
it("no two files differ only in capitals", () => {
  const seen = new Map<string, string>();
  const clashes: string[][] = [];
  for (const name of readdirSync(packages))
    for (const inside of ["src", "test"]) {
      let files: string[] = [];
      try {
        files = readdirSync(join(packages, name, inside), { recursive: true }) as string[];
      } catch {
        /* this package has none */
      }
      for (const file of files) {
        const path = join(name, inside, file).replace(/\.[cm]?[jt]sx?$/, "");
        const other = seen.get(path.toLowerCase());
        if (other !== undefined && other !== path) clashes.push([other, path]);
        seen.set(path.toLowerCase(), path);
      }
    }
  expect(seen.size).toBeGreaterThan(100);
  expect(clashes).toEqual([]);
});
