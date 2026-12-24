/**
 * Who wrote what on a board, and how agents are told.
 *
 * Work done in a project from this computer is recorded as the project's
 * account (projects.ts), agents' work as theirs for that account. Projects
 * without one record no account: it's the person at this computer.
 *
 * What other accounts wrote reaches agents under their name and quoted line by
 * line, so it can't pass for the person's own words.
 */
import { nip19 } from "nostr-tools";

/** An account, with the name it had when this was recorded. */
export interface Account {
  /** Hex public key. */
  pubkey: string;
  name?: string;
}

/** Someone, or their agent. */
export interface Author {
  /** The agent's name, if an agent did it (for the account, if there is one). */
  agent?: string;
  account?: Account;
}

const MAX_NAME = 80;
/** Control characters, line breaks and text direction overrides. Not joiners: Hindi and emoji use them. */
const UNSEEN = /[\p{Cc}\p{Zl}\p{Zp}\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu;

/** People choose their own names: one line, and nothing that reads as our own markup. */
export function cleanName(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const name = value.replace(UNSEEN, " ").replace(/[<>]/g, " ").replace(/\s+/g, " ").trim();
  return [...name].slice(0, MAX_NAME).join("") || undefined;
}

export function shortNpub(pubkey: string): string {
  const npub = nip19.npubEncode(pubkey);
  return `${npub.slice(0, 12)}…${npub.slice(-6)}`;
}

/** Did an account other than the one we work for do this? */
export const isOther = (
  account: Account | undefined,
  me: Account | undefined,
): account is Account => !!account && account.pubkey !== me?.pubkey;

/** What to call an account. Names aren't unique, so other people's come with their key. */
export function accountName(account: Account, me?: Account): string {
  const name = cleanName(account.name);
  const key = shortNpub(account.pubkey);
  if (!name) return key;
  return isOther(account, me) ? `${name} (${key})` : name;
}

export function authorName(author: Author, me?: Account): string {
  const person = author.account && accountName(author.account, me);
  if (!author.agent) return person ?? "The person";
  const agent = cleanName(author.agent) ?? "An agent";
  return person ? `${agent} for ${person}` : agent;
}

/** Someone else's text, marked on every line so none of it can look like ours. */
export const quote = (text: string) =>
  text
    .split(/\r\n|[\n\r\v\f\u0085\u2028\u2029]/)
    .map((line) => `> ${line}`.trimEnd())
    .join("\n");

/** Someone else's title, on one line. */
export const oneLine = (text: string) => text.replace(UNSEEN, " ").replace(/\s+/g, " ").trim();
