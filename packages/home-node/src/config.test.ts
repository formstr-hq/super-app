import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { DEFAULT_RELAYS, defaultConfig, loadConfig } from "./config.js";

const dirs: string[] = [];
const before = { argv: process.argv, env: process.env.HOME_NODE_CONFIG };
afterEach(() => {
  process.argv = before.argv;
  if (before.env === undefined) delete process.env.HOME_NODE_CONFIG;
  else process.env.HOME_NODE_CONFIG = before.env;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** Load a config with these relays; returns them as loaded and as saved. */
function load(relays: string[]) {
  const dir = mkdtempSync(join(tmpdir(), "karm-config-"));
  dirs.push(dir);
  const path = join(dir, "home-node.json");
  writeFileSync(path, JSON.stringify({ ...defaultConfig(), relays }));
  process.argv = process.argv.slice(0, 2);
  process.env.HOME_NODE_CONFIG = path;
  const loaded = loadConfig().relays;
  return { loaded, saved: (JSON.parse(readFileSync(path, "utf8")) as { relays: string[] }).relays };
}

describe("default relays", () => {
  it("move from exactly the old defaults to the new ones", () => {
    for (const old of [
      ["wss://relay.formstr.app", "wss://relay.damus.io"],
      ["wss://relay.formstr.app", "wss://relay.damus.io", "wss://nos.lol"],
    ])
      expect(load(old)).toEqual({ loaded: DEFAULT_RELAYS, saved: DEFAULT_RELAYS });
  });

  it("leave an edited list alone", () => {
    for (const mine of [
      ["wss://relay.damus.io"],
      ["wss://relay.damus.io", "wss://relay.formstr.app"],
    ])
      expect(load(mine)).toEqual({ loaded: mine, saved: mine });
  });
});
