/**
 * The key agents on this computer sign pages with. Made on first use and kept
 * in its own file, so agents never touch the person's account key or the home
 * node's own.
 *
 * `@formstr/mcp` takes only encrypted keys, so it's stored that way with a
 * random passphrase beside it. The file's mode (600) is what protects it.
 */
import { randomBytes } from "node:crypto";
import { existsSync, linkSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { generateSecretKey, getPublicKey, nip19 } from "nostr-tools";
import { encrypt } from "nostr-tools/nip49";

export interface AgentKey {
  npub: string;
  ncryptsec: string;
  passphrase: string;
}

/** Read the key. An unreadable file is an error: a new key couldn't update the old one's pages. */
export function readAgentKey(file: string): AgentKey {
  let key: Partial<AgentKey> | null = null;
  try {
    key = JSON.parse(readFileSync(file, "utf8")) as Partial<AgentKey>;
  } catch (e) {
    throw new Error(`The agents' key at ${file} can't be read: ${(e as Error).message}`);
  }
  if (!key?.npub || !key.ncryptsec || !key.passphrase)
    throw new Error(`The agents' key at ${file} is damaged.`);
  return key as AgentKey;
}

/** The key, made now if there isn't one. */
export function ensureAgentKey(file: string): AgentKey {
  if (existsSync(file)) return readAgentKey(file);
  const secret = generateSecretKey();
  const passphrase = randomBytes(32).toString("base64url");
  const key: AgentKey = {
    npub: nip19.npubEncode(getPublicKey(secret)),
    // The passphrase can't be guessed, so slow hashing would only slow each start.
    ncryptsec: encrypt(secret, passphrase, 12),
    passphrase,
  };
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(key, null, 2) + "\n", { mode: 0o600 });
  try {
    linkSync(tmp, file); // whole, and never over an existing key
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
  } finally {
    unlinkSync(tmp);
  }
  return readAgentKey(file);
}
