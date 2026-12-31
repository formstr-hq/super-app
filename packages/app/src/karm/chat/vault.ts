/**
 * What chat keeps on this device: the keys of your chats, and what your signer
 * opened before. All of it encrypted with a key that only the account can open,
 * so it can't be read while the account is locked, and goes when you sign out.
 */
import { aesGcmDecrypt, aesGcmEncrypt, type NostrSigner } from "@formstr/core";
import { bytesToHex, hexToBytes } from "nostr-tools/utils";

const DB = "karm-chat";
const STORE = "values";
/** Holds the locked key. Being there means that chat is on. */
const lockOf = (account: string) => `karm:chat:${account}`;

export interface Vault {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

/** Chat was turned on for this account on this device. */
export const chatIsOn = (account: string) => localStorage.getItem(lockOf(account)) !== null;

const done = <T>(request: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error("Couldn’t use this device’s storage."));
  });

let opening: Promise<IDBDatabase> | null = null;
function database(): Promise<IDBDatabase> {
  opening ??= (async () => {
    const request = indexedDB.open(DB, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    return done(request);
  })().catch((e) => {
    opening = null;
    throw e;
  });
  return opening;
}
const values = async (mode: IDBTransactionMode) =>
  (await database()).transaction(STORE, mode).objectStore(STORE);

export async function openVault(account: string, signer: NostrSigner): Promise<Vault> {
  if (!signer.nip44Encrypt || !signer.nip44Decrypt)
    throw new Error("This way of signing in can’t open encrypted messages.");
  const locked = localStorage.getItem(lockOf(account));
  let key: Uint8Array;
  if (locked) key = hexToBytes(await signer.nip44Decrypt(account, locked));
  else {
    key = crypto.getRandomValues(new Uint8Array(32));
    localStorage.setItem(lockOf(account), await signer.nip44Encrypt(account, bytesToHex(key)));
  }
  const at = (name: string) => `${account}:${name}`;
  return {
    async getItem(name) {
      const data = (await done((await values("readonly")).get(at(name)))) as string | undefined;
      return data === undefined ? null : aesGcmDecrypt(data, key);
    },
    async setItem(name, value) {
      const data = await aesGcmEncrypt(value, key);
      const store = await values("readwrite");
      // Signed out meanwhile: nothing may come back after it was removed.
      if (chatIsOn(account)) await done(store.put(data, at(name)));
    },
    async removeItem(name) {
      await done((await values("readwrite")).delete(at(name)));
    },
  };
}

/** Signed out: nothing of the account's chats stays here. */
export async function emptyVault(account: string): Promise<void> {
  if (!chatIsOn(account)) return;
  localStorage.removeItem(lockOf(account));
  await done(
    (await values("readwrite")).delete(IDBKeyRange.bound(`${account}:`, `${account}:\uffff`)),
  );
}
