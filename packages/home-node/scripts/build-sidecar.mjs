// Compile the home node into one self-contained binary for the Karm desktop
// app, where Tauri bundles it as the `karm-home-node` sidecar. Tauri looks
// for `binaries/karm-home-node-<rust target triple>[.exe]`, so we name it that.
//
// Target: TAURI_ENV_TARGET_TRIPLE (set by `tauri build`), else KARM_TARGET,
// else this machine (from `rustc -vV`). Run `pnpm build` (tsup) first.
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const pkg = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const triple =
  process.env.TAURI_ENV_TARGET_TRIPLE ||
  process.env.KARM_TARGET ||
  /host: (\S+)/.exec(execFileSync("rustc", ["-vV"], { encoding: "utf8" }))[1];

// Rust target triple -> bun --compile target.
const BUN_TARGETS = {
  "x86_64-unknown-linux-gnu": "bun-linux-x64",
  "aarch64-unknown-linux-gnu": "bun-linux-arm64",
  "x86_64-apple-darwin": "bun-darwin-x64",
  "aarch64-apple-darwin": "bun-darwin-arm64",
  "x86_64-pc-windows-msvc": "bun-windows-x64",
};
const bunTarget = BUN_TARGETS[triple];
if (!bunTarget) throw new Error(`no bun target for ${triple}`);

const ext = triple.includes("windows") ? ".exe" : "";
const out = resolve(pkg, "../app/src-tauri/binaries", `karm-home-node-${triple}${ext}`);
mkdirSync(dirname(out), { recursive: true });
execFileSync("bun", ["build", "--compile", `--target=${bunTarget}`, "dist/index.js", "--outfile", out], {
  cwd: pkg,
  stdio: "inherit",
});
console.log(`sidecar: ${out}`);
