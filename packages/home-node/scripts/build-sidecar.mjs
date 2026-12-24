// Compile the home node into one self-contained binary for the Karm desktop
// app, where Tauri bundles it as the `karm-home-node` sidecar. Tauri looks
// for `binaries/karm-home-node-<rust target triple>[.exe]`, so we name it that.
//
// Target: TAURI_ENV_TARGET_TRIPLE (set by `tauri build`), else KARM_TARGET,
// else this machine (from `rustc -vV`). Run `pnpm build` (tsup) first.
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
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
const binaries = resolve(pkg, "../app/src-tauri/binaries");
mkdirSync(binaries, { recursive: true });
const compile = (entry, name, cwd, flags = []) => {
  const out = resolve(binaries, `${name}-${triple}${ext}`);
  execFileSync(
    "bun",
    ["build", "--compile", `--target=${bunTarget}`, entry, "--outfile", out, ...flags],
    {
      cwd,
      stdio: "inherit",
    },
  );
  console.log(`sidecar: ${out}`);
};

// The home node, with the Pages tools inside (src/pagesTools.ts). They never
// load the native keychain library, so it's left out.
compile("dist/index.js", "karm-home-node", pkg, ["--external", "@napi-rs/keyring"]);

// Claude Code, via Zed's ACP adapter, compiled the way it is designed to be
// (it embeds Claude Code's CLI). The home node runs it as "Claude Code
// (included)"; see bundledClaude() in src/harnesses.ts.
const adapter = dirname(
  createRequire(import.meta.url).resolve("@zed-industries/claude-agent-acp/package.json"),
);
compile("dist/index.js", "karm-claude", adapter);
