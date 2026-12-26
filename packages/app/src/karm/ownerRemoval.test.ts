import { generateSecretKey, getPublicKey, nip19 } from "nostr-tools";
import { beforeEach, describe, expect, it } from "vitest";

import { clearOwnerRemoved, markOwnerRemoved, wasOwnerRemoved } from "./ownerRemoval";

const npub = (hex: string) => nip19.npubEncode(hex);
const node = npub(getPublicKey(generateSecretKey()));
const accountHex = getPublicKey(generateSecretKey());
const account = npub(accountHex);

beforeEach(() => localStorage.clear());

describe("removed accounts on this computer", () => {
  it("remembers a removal across reopens until the account is added again", () => {
    expect(wasOwnerRemoved(node, accountHex)).toBe(false);
    markOwnerRemoved(node, account);
    expect(wasOwnerRemoved(node, accountHex)).toBe(true);
    // Stored by hex, so either form matches.
    expect(wasOwnerRemoved(node, accountHex)).toBe(true);
    expect(wasOwnerRemoved(node, account)).toBe(true);
    clearOwnerRemoved(node, accountHex);
    expect(wasOwnerRemoved(node, account)).toBe(false);
  });

  it("keeps accounts and computers separate", () => {
    const otherNode = npub(getPublicKey(generateSecretKey()));
    const otherAccount = getPublicKey(generateSecretKey());
    markOwnerRemoved(node, account);
    expect(wasOwnerRemoved(otherNode, account)).toBe(false);
    expect(wasOwnerRemoved(node, otherAccount)).toBe(false);
  });
});
