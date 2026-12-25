/**
 * An account's recovery key: its Nostr secret key (nsec), which is all it takes
 * to get back in, on any device. The password only protects the copy on this one.
 */
import { decryptNcryptsec, encryptSecretKey, hexToBytes } from "@formstr/signer";
import { generateSecretKey, nip19 } from "nostr-tools";

/** Make a new recovery key. Nothing is stored: there's no account until it's used. */
export const newRecoveryKey = (): string => nip19.nsecEncode(generateSecretKey());

/** Whether what they typed shows they have the key: all of it, or its last 6 characters. */
export function hasSaved(recoveryKey: string, typed: string): boolean {
  const text = typed.replace(/\s+/g, "").toLowerCase();
  return text === recoveryKey || text === recoveryKey.slice(-6);
}

/** The older kind of backup, which only opens with the password it was made with. */
export const isLockedKey = (input: string): boolean => /^\s*ncryptsec1/i.test(input);

const NOT_A_KEY = "That isn’t a whole recovery key. Check for a missing or mistyped character.";

function secretOf(input: string): Uint8Array {
  const key = input.replace(/\s+/g, "");
  if (/^[0-9a-f]{64}$/i.test(key)) return hexToBytes(key.toLowerCase());
  if (/^npub1/i.test(key))
    throw new Error("That’s the public half of an account. The recovery key starts with nsec1.");
  try {
    const decoded = nip19.decode(key.toLowerCase());
    if (decoded.type === "nsec") return decoded.data;
  } catch {
    /* said below */
  }
  throw new Error(NOT_A_KEY);
}

/** Lock a recovery key with a password, to keep on this device. */
export function lockKey(input: string, password: string): string {
  if (!isLockedKey(input)) return encryptSecretKey(secretOf(input), password);
  return input.replace(/\s+/g, "").toLowerCase();
}

/** Read the recovery key back from the copy on this device. */
export function unlockKey(locked: string, password: string): string {
  let secret: Uint8Array;
  try {
    secret = decryptNcryptsec(locked, password);
  } catch {
    throw new Error("Wrong password.");
  }
  return nip19.nsecEncode(secret);
}
