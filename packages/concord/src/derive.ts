/** Concord's key derivations (CORD-02 Appendix A). Frozen: changing a byte moves everything to another address. */
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, concatBytes, hexToBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import { getPublicKey, nip44 } from "nostr-tools";

export { bytesToHex, hexToBytes, sha256, utf8ToBytes };

export const ZERO = new Uint8Array(32);
export const random32 = (): Uint8Array => crypto.getRandomValues(new Uint8Array(32));

export function u64(n: number): Uint8Array {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, BigInt(n));
  return out;
}

const derive = (secret: Uint8Array, info: Uint8Array) => hkdf(sha256, secret, undefined, info, 32);
const infoOf = (label: string, id: Uint8Array, epoch?: number) =>
  concatBytes(
    utf8ToBytes(label),
    new Uint8Array(1),
    id,
    epoch === undefined ? new Uint8Array() : u64(epoch),
  );

/** A coordinate or a raw key. */
export const rawKey = (label: string, secret: Uint8Array, id: Uint8Array, epoch?: number) =>
  derive(secret, infoOf(label, id, epoch));

/** A stream's address, the key that signs at it, and the key that opens it. */
export interface GroupKey {
  sk: Uint8Array;
  pk: string;
  conv: Uint8Array;
}

export function groupFromSecret(sk: Uint8Array): GroupKey {
  const pk = getPublicKey(sk);
  return { sk, pk, conv: nip44.v2.utils.getConversationKey(sk, pk) };
}

export function groupKey(
  label: string,
  secret: Uint8Array,
  id: Uint8Array,
  epoch: number,
): GroupKey {
  const info = infoOf(label, id, epoch);
  try {
    return groupFromSecret(derive(secret, info));
  } catch {
    // Not a valid key: one time in 2^128.
    for (let i = 0; ; i++) {
      try {
        return groupFromSecret(derive(secret, concatBytes(info, Uint8Array.of(i))));
      } catch {
        if (i === 255) throw new Error("No valid key");
      }
    }
  }
}

export const communityId = (owner: string, salt: Uint8Array) =>
  sha256(concatBytes(utf8ToBytes("concord/community"), hexToBytes(owner), salt));

export const epochCommitment = (epoch: number, key: Uint8Array) =>
  bytesToHex(sha256(concatBytes(utf8ToBytes("concord/epoch-key-commitment"), u64(epoch), key)));

const locator =
  (label: string) =>
  (cid: Uint8Array, id: Uint8Array = ZERO) =>
    bytesToHex(rawKey(label, cid, id));
export const banlistAt = locator("concord/banlist");
export const everyoneAt = locator("concord/everyone");
export const bindingOf = locator("concord/edition-binding");
export const grantAt = (cid: Uint8Array, member: string) =>
  locator("concord/grant")(cid, hexToBytes(member));

export const recipientLocator = (
  rotator: string,
  recipient: string,
  scope: Uint8Array,
  epoch: number,
) =>
  bytesToHex(
    rawKey(
      "concord/recipient-pseudonym",
      concatBytes(hexToBytes(rotator), hexToBytes(recipient)),
      scope,
      epoch,
    ),
  );
