/**
 * Private messages (NIP-17): a message is sealed by its sender and wrapped with
 * a throwaway key, so relays see neither who wrote it nor when, only for whom.
 *
 * Not core's `wrapEvent`: chat needs the sender checked, and times that relays
 * accept (never in the future).
 */
import type { NostrSigner } from "@formstr/core";
import {
  finalizeEvent,
  generateSecretKey,
  getEventHash,
  verifyEvent,
  type Event,
} from "nostr-tools";
import * as nip44 from "nostr-tools/nip44";

export const WRAP_KIND = 1059;
const SEAL_KIND = 13;
const TEXT_KIND = 14;
const FILE_KIND = 15;
/** How far back a wrap's time may be moved. */
export const BACKDATED_SECONDS = 2 * 24 * 60 * 60;

export interface PlainMessage {
  id: string;
  from: string;
  /** Everyone it was sent to, without its sender. */
  to: string[];
  /** Seconds. */
  at: number;
  text: string;
  /** The group's name, if this message gave it one. */
  subject?: string;
}

const now = () => Math.floor(Date.now() / 1000);
const sometimeBefore = () => now() - Math.floor(Math.random() * BACKDATED_SECONDS);

const rumorOf = ({ from, to, at, text, subject }: Omit<PlainMessage, "id">) => ({
  ...{ kind: TEXT_KIND, pubkey: from, created_at: at, content: text },
  tags: [...to.map((p) => ["p", p]), ...(subject ? [["subject", subject]] : [])],
});

export function newMessage(
  from: string,
  to: string[],
  text: string,
  subject?: string,
): PlainMessage {
  const message = { from, to, at: now(), text, ...(subject && { subject }) };
  return { id: getEventHash(rumorOf(message)), ...message };
}

/** The message, for one of its readers. Making it again gives the same message id. */
export async function wrapFor(
  message: PlainMessage,
  reader: string,
  signer: NostrSigner,
): Promise<Event> {
  if (!signer.nip44Encrypt) throw new Error("This way of signing in can't send private messages.");
  const rumor = { ...rumorOf(message), id: message.id };
  const seal = await signer.signEvent({
    ...{ kind: SEAL_KIND, created_at: sometimeBefore(), tags: [] },
    content: await signer.nip44Encrypt(reader, JSON.stringify(rumor)),
  });
  const key = generateSecretKey();
  const shared = nip44.v2.utils.getConversationKey(key, reader);
  return finalizeEvent(
    {
      ...{ kind: WRAP_KIND, created_at: sometimeBefore(), tags: [["p", reader]] },
      content: nip44.v2.encrypt(JSON.stringify(seal), shared),
    },
    key,
  );
}

const isKey = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{64}$/.test(v);

/**
 * What's in a wrap: null if it isn't a chat message (other apps use wraps too),
 * or isn't really from who it says. Throws if it can't be opened.
 */
export async function unwrap(
  wrap: Event,
  me: string,
  signer: NostrSigner,
): Promise<PlainMessage | null> {
  if (!signer.nip44Decrypt) throw new Error("This way of signing in can't read private messages.");
  const seal = JSON.parse(await signer.nip44Decrypt(wrap.pubkey, wrap.content)) as Event;
  if (seal?.kind !== SEAL_KIND || !verifyEvent(seal)) return null;
  const rumor = JSON.parse(await signer.nip44Decrypt(seal.pubkey, seal.content)) as Event;
  // Anyone can write any name inside; only the seal is signed.
  if (rumor?.pubkey !== seal.pubkey) return null;
  if (rumor.kind !== TEXT_KIND && rumor.kind !== FILE_KIND) return null;
  if (typeof rumor.content !== "string" || !Array.isArray(rumor.tags)) return null;
  if (!Number.isSafeInteger(rumor.created_at)) return null;
  const to = [
    ...new Set(rumor.tags.filter((t) => t?.[0] === "p" && isKey(t[1])).map((t) => t[1])),
  ].filter((p) => p !== rumor.pubkey);
  if (rumor.pubkey !== me && !to.includes(me)) return null;
  const subject = rumor.tags.find((t) => t?.[0] === "subject")?.[1];
  return {
    ...(typeof subject === "string" && subject.trim() && { subject: subject.trim().slice(0, 80) }),
    id: getEventHash(rumor),
    from: rumor.pubkey,
    to,
    at: Math.min(rumor.created_at, now()),
    text: rumor.kind === FILE_KIND ? "Sent a file. Karm can't open these yet." : rumor.content,
  };
}
