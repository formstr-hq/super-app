import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { getPublicKey, nip19 } from "nostr-tools";
import { decrypt } from "nostr-tools/nip49";
import { describe, expect, it } from "vitest";

import { ensureAgentKey } from "./agentKey";
import { isAllowedPagesTool, pagesServer } from "./pagesTools";

const file = () => join(mkdtempSync(join(tmpdir(), "karm-key-")), "agent-key.json");

describe("the agents' key", () => {
  it("is made once, for this user only, and unlocks", () => {
    const path = file();
    const key = ensureAgentKey(path);
    expect(ensureAgentKey(path)).toEqual(key);
    if (process.platform !== "win32") expect(statSync(path).mode & 0o777).toBe(0o600);
    const secret = decrypt(key.ncryptsec, key.passphrase);
    expect(nip19.npubEncode(getPublicKey(secret))).toBe(key.npub);
    expect(readFileSync(path, "utf8")).not.toContain("nsec1");
  });

  it("is never replaced when it can't be read", () => {
    const path = file();
    writeFileSync(path, "{ half");
    expect(() => ensureAgentKey(path)).toThrow(/can't be read/);
    expect(readFileSync(path, "utf8")).toBe("{ half");
  });
});

describe("the Pages tools", () => {
  it("are given the key's file, never the key", () => {
    const path = file();
    const server = pagesServer(path);
    const key = ensureAgentKey(path);
    expect(server.args.slice(-2)).toEqual(["pages-mcp", path]);
    expect(JSON.stringify(server)).not.toContain(key.passphrase);
    expect(JSON.stringify(server)).not.toContain(key.ncryptsec);
  });

  it("publish and read without a question, and nothing else", () => {
    const allowed = (title: string, kind = "other") => isAllowedPagesTool({ title, kind });
    expect(allowed("mcp__karm-pages__publish_page")).toBe(true);
    expect(allowed("mcp__karm-pages__read_page")).toBe(true);
    expect(allowed("mcp__karm-pages__create_page")).toBe(false);
    expect(allowed("mcp__formstr__publish_page")).toBe(false); // the person's own server
    expect(allowed("mcp__karm-pages__publish_page", "execute")).toBe(false); // a shell command
    expect(isAllowedPagesTool(undefined)).toBe(false);
  });
});
