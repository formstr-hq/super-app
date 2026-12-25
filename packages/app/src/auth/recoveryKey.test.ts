import { getPublicKey, nip19 } from "nostr-tools";
import { describe, expect, it } from "vitest";

import { hasSaved, isLockedKey, lockKey, newRecoveryKey, unlockKey } from "./recoveryKey";

describe("recovery key", () => {
  it("comes back the same from the locked copy, and only with the password", () => {
    const key = newRecoveryKey();
    const locked = lockKey(` ${key.slice(0, 20)}\n${key.slice(20)} `, "long password");
    expect(isLockedKey(locked)).toBe(true);
    expect(unlockKey(locked, "long password")).toBe(key);
    expect(() => unlockKey(locked, "another password")).toThrow("Wrong password.");
  });

  it("takes a hex key, and keeps an already locked key as it is", () => {
    const hex = "1".repeat(64);
    const locked = lockKey(hex, "long password");
    expect(unlockKey(locked, "long password")).toMatch(/^nsec1/);
    expect(lockKey(locked, "long password")).toBe(locked);
  });

  it("says what is wrong with a key that can't work", () => {
    const key = newRecoveryKey();
    const npub = nip19.npubEncode(getPublicKey(new Uint8Array(32).fill(1)));
    expect(() => lockKey(key.slice(0, -1), "pw")).toThrow(/whole recovery key/);
    expect(() => lockKey("hello", "pw")).toThrow(/whole recovery key/);
    expect(() => lockKey(npub, "pw")).toThrow(/public half/);
  });

  it("accepts the last 6 characters or the whole key as proof it was saved", () => {
    const key = newRecoveryKey();
    expect(hasSaved(key, key)).toBe(true);
    expect(hasSaved(key, ` ${key.slice(-6).toUpperCase()} `)).toBe(true);
    expect(hasSaved(key, key.slice(-5))).toBe(false);
    expect(hasSaved(key, "")).toBe(false);
  });
});
