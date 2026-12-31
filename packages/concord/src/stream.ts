/** Events inside a stream: a wrap signed by the shared key, a seal signed by the author, the event itself (CORD-01). */
import {
  finalizeEvent,
  generateSecretKey,
  getEventHash,
  getPublicKey,
  nip44,
  verifyEvent,
  type Event,
  type EventTemplate,
  type Filter,
} from "nostr-tools";

import type { GroupKey } from "./derive.js";

/** Whoever signs: a key on this device, or a bunker. */
export interface Signer {
  getPublicKey(): Promise<string>;
  signEvent(event: EventTemplate): Promise<Event>;
  nip44Encrypt(pubkey: string, text: string): Promise<string>;
  nip44Decrypt(pubkey: string, text: string): Promise<string>;
}

/** Must throw when no relay answered, or when none took an event: silence isn't "nothing there". */
export interface Relays {
  query(filter: Filter): Promise<Event[]>;
  publish(event: Event): Promise<void>;
}

export interface Rumor {
  id: string;
  kind: number;
  pubkey: string;
  content: string;
  tags: string[][];
  created_at: number;
}

export interface Opened {
  rumor: Rumor;
  seal: Event;
}

export const SEAL = 20013;
export const PLAIN_SEAL = 20014;
export const WRAP = 1059;

export const now = () => Math.floor(Date.now() / 1000);
export const tag = (e: { tags: string[][] }, name: string) => e.tags.find((t) => t[0] === name);
/** Seconds and the rest of the time apart, as Concord orders by the millisecond. */
export function timed(): { created_at: number; ms: string[] } {
  const t = Date.now();
  return { created_at: Math.floor(t / 1000), ms: ["ms", String(t % 1000)] };
}
/** null if its time is malformed. */
export function timeOf(r: Rumor): number | null {
  const ms = tag(r, "ms");
  if (!ms) return r.created_at * 1000;
  if (!/^(0|[1-9]\d{0,2})$/.test(ms[1] ?? "")) return null;
  return r.created_at * 1000 + Number(ms[1]);
}

/** Where to send, and what readers open it with. The two differ on the Control Plane. */
export interface Stream {
  signer: Pick<GroupKey, "sk">;
  read: Pick<GroupKey, "conv">;
}
export const streamOf = (key: GroupKey): Stream => ({ signer: key, read: key });

export async function seal(
  signer: Signer,
  rumor: Omit<Rumor, "id" | "pubkey">,
  read: Pick<GroupKey, "conv">,
  plain = false,
): Promise<{ seal: Event; rumor: Rumor }> {
  const pubkey = await signer.getPublicKey();
  const whole = { ...rumor, pubkey };
  const withId: Rumor = { ...whole, id: getEventHash(whole) };
  const text = JSON.stringify(withId);
  const signed = await signer.signEvent({
    kind: plain ? PLAIN_SEAL : SEAL,
    created_at: rumor.created_at,
    tags: [],
    content: plain ? text : nip44.v2.encrypt(text, read.conv),
  });
  return { seal: signed, rumor: withId };
}

/** Dated now, also around something signed long ago: some relays refuse old events. What's inside keeps its date. */
export const wrap = (sealed: Event, to: Stream): Event =>
  finalizeEvent(
    {
      kind: WRAP,
      created_at: now(),
      tags: [["p", getPublicKey(generateSecretKey())]],
      content: nip44.v2.encrypt(JSON.stringify(sealed), to.read.conv),
    },
    to.signer.sk,
  );

/** null for anything that isn't what it claims to be. */
export function open(
  event: Event,
  address: string,
  read: Pick<GroupKey, "conv">,
  form: typeof SEAL | typeof PLAIN_SEAL,
): Opened | null {
  try {
    if (event.kind !== WRAP || event.pubkey !== address || !verifyEvent(event)) return null;
    const sealed = JSON.parse(nip44.v2.decrypt(event.content, read.conv)) as Event;
    if (sealed.kind !== form || !verifyEvent(sealed)) return null;
    const text = form === PLAIN_SEAL ? sealed.content : nip44.v2.decrypt(sealed.content, read.conv);
    const rumor = JSON.parse(text) as Rumor;
    if (rumor.pubkey !== sealed.pubkey) return null;
    const id = getEventHash(rumor);
    if (rumor.id !== undefined && rumor.id !== id) return null;
    return { rumor: { ...rumor, id }, seal: sealed };
  } catch {
    return null;
  }
}

const PAGE = 100;
/**
 * Everything, however little of it a relay gives at once. The next page starts
 * at the 100th newest, not at the oldest: with several relays, the oldest can
 * come from one that has more room while another stopped earlier.
 */
export async function queryAll(relays: Relays, filter: Filter): Promise<Event[]> {
  const all = new Map<string, Event>();
  let until: number | undefined;
  for (;;) {
    const page = await relays.query(until === undefined ? filter : { ...filter, until });
    const before = all.size;
    for (const e of page) all.set(e.id, e);
    if (page.length < PAGE) return [...all.values()];
    const next = page.map((e) => e.created_at).sort((a, b) => b - a)[PAGE - 1];
    if (next === until && all.size === before) until -= 1;
    else until = next;
  }
}
