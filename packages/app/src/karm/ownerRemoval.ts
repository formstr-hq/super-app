/**
 * Accounts removed from this computer under Devices. Signing in on the desktop
 * adds the account automatically, so remember a removal so reopening Karm
 * doesn't add it back. Adding it by hand clears the mark.
 */
import { npubToHex } from "../lib/npub";

const KEY = "karm:owner-removed";

function idOf(nodeNpub: string, account: string): string | null {
  const node = npubToHex(nodeNpub);
  const acct = npubToHex(account);
  return node && acct ? `${node}:${acct}` : null;
}

function read(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "[]") as unknown;
    return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function write(ids: string[]): void {
  try {
    localStorage.setItem(KEY, JSON.stringify([...new Set(ids)]));
  } catch {
    /* storage unavailable: removing again next time is harmless */
  }
}

export function markOwnerRemoved(nodeNpub: string, account: string): void {
  const id = idOf(nodeNpub, account);
  if (id) write([...read(), id]);
}

export function clearOwnerRemoved(nodeNpub: string, account: string): void {
  const id = idOf(nodeNpub, account);
  if (id) write(read().filter((x) => x !== id));
}

export function wasOwnerRemoved(nodeNpub: string, account: string): boolean {
  const id = idOf(nodeNpub, account);
  return !!id && read().includes(id);
}
