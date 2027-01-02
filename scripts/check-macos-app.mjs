// Check a built macOS disk image: Karm.app's signature is valid (without one,
// macOS calls a downloaded app "damaged" and offers no way to open it), and the
// two bundled programs still run once signed (signing with the hardened runtime
// and no JIT entitlement stops them).
//
//   node scripts/check-macos-app.mjs Karm.dmg
//   node scripts/check-macos-app.mjs <folder with the two programs>   (only runs them)
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// Generous: Intel programs take most of a minute to start on an Apple Silicon
// runner, which translates them first.
const TIMEOUT_MS = 240_000;
const { generateSecretKey, nip19 } = createRequire(
  new URL("../packages/home-node/package.json", import.meta.url),
)("nostr-tools");

/** Run a program until it prints `expected`; fail if it exits or stalls first. */
function runs(file, args, expected, input) {
  return new Promise((done, fail) => {
    const child = spawn(file, args, { stdio: "pipe" });
    let output = "";
    let failure = new Error(`${file} exited before printing ${expected}`);
    const timer = setTimeout(() => {
      failure = new Error(`${file} didn't print ${expected} in ${TIMEOUT_MS / 1000}s`);
      child.kill("SIGKILL");
    }, TIMEOUT_MS);
    const read = (chunk) => {
      output += chunk;
      if (failure && expected.test(output)) {
        failure = null;
        child.kill("SIGKILL");
      }
    };
    child.stdout.on("data", read);
    child.stderr.on("data", read);
    child.stdin.on("error", () => {}); // it died: "close" reports it
    child.on("error", (err) => {
      clearTimeout(timer);
      fail(err);
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (!failure) return done();
      failure.message += ` (code ${code}, signal ${signal})\n${output}`;
      fail(failure);
    });
    if (input) child.stdin.write(input);
  });
}

async function checkPrograms(dir, tmp) {
  const initialize = {
    jsonrpc: "2.0",
    id: 0,
    method: "initialize",
    params: { protocolVersion: 1, clientCapabilities: {} },
  };
  await runs(
    join(dir, "karm-claude"),
    [],
    /"protocolVersion"\s*:/,
    JSON.stringify(initialize) + "\n",
  );
  console.log("ok: karm-claude answers");

  // Codex's adapter is inside the home node's program.
  await runs(join(dir, "karm-home-node"), ["codex-acp", "--version"], /codex-acp \d+\./);
  console.log("ok: karm-home-node has Codex's adapter");

  // Its own config, talking to nobody: no public relays, no fixed ports.
  const config = join(tmp, "home-node.json");
  writeFileSync(
    config,
    JSON.stringify({
      nsec: nip19.nsecEncode(generateSecretKey()),
      relays: ["ws://127.0.0.1:9"],
      relay: { enabled: false },
      whitelist: [],
      cwd: tmp,
      privacy: "nip44",
      admin: { port: 45771, host: "127.0.0.1", token: "check" },
    }),
    { mode: 0o600 },
  );
  await runs(join(dir, "karm-home-node"), [config], /listening — waiting/);
  console.log("ok: karm-home-node starts");
}

const target = resolve(process.argv[2] ?? "");
const tmp = mkdtempSync(join(tmpdir(), "karm-check-"));
const mount = join(tmp, "dmg");
const isImage = target.endsWith(".dmg");
const run = (cmd, ...args) => execFileSync(cmd, args, { stdio: "inherit" });
try {
  if (isImage) {
    run("hdiutil", "attach", target, "-readonly", "-nobrowse", "-mountpoint", mount);
    const app = join(mount, "Karm.app");
    run("codesign", "--verify", "--deep", "--strict", "--verbose=2", app);
    console.log("ok: Karm.app's signature is valid");
    await checkPrograms(join(app, "Contents/MacOS"), tmp);
  } else {
    await checkPrograms(target, tmp);
  }
} finally {
  if (isImage) {
    try {
      run("hdiutil", "detach", mount, "-force");
    } catch {
      // Never mounted: the error above says why.
    }
  }
  // Not recursive into a mount that wouldn't detach: it's read-only.
  rmSync(tmp, { recursive: true, force: true });
}
