/**
 * The organizations an account is in, on all its devices (CORD-02 §8): events
 * only the account can read, holding the keys of each. Several, so it can grow.
 *
 * Other apps may keep things here that we don't know. Those are written back as
 * they were: this can be the only place somebody has their keys.
 */
import { base64urlnopad } from "@scure/base";
import type { Event } from "nostr-tools";

import { bytesToHex, communityId, hexToBytes } from "./derive.js";
import type { Membership } from "./org.js";
import { now, tag, type Relays, type Signer } from "./stream.js";

const LIST = 33302;
/** Comfortably under what relays take. */
const FULL = 56 * 1024;

/** Ours: other Concord apps skip it. */
const LAST_EPOCH = "karm_last_epoch";
/** When we stopped being in one, in milliseconds, and with which keys. */
export interface Left {
  at: number;
  epoch: number;
}

type Json = Record<string, unknown>;
interface Entry extends Json {
  community_id: string;
  current: Json;
  seed?: Json;
  added_at: number;
}
interface Doc extends Json {
  frags: number;
  entries: Entry[];
  tombstones: ({ community_id: string; removed_at: number } & Json)[];
}
interface Part {
  index: number;
  doc: Doc;
  created_at: number;
}

const b64 = (hex: string) => base64urlnopad.encode(hexToBytes(hex));
const hexOf = (v: unknown): string => {
  if (typeof v !== "string") throw new Error("Malformed");
  if (/^[0-9a-f]{64}$/.test(v)) return v;
  const bytes = base64urlnopad.decode(v);
  if (bytes.length !== 32) throw new Error("Malformed");
  return bytesToHex(bytes);
};
const idOf = (e: { community_id: string }): string => {
  try {
    return hexOf(e.community_id);
  } catch {
    return "";
  }
};

const written = (m: Membership): Json => ({
  owner: b64(m.owner),
  owner_salt: b64(m.salt),
  community_root: b64(m.root),
  root_epoch: m.epoch,
  control_pk: b64(m.controlPk),
  ...(m.controlRoot ? { control_root: b64(m.controlRoot) } : {}),
  relays: m.relays,
  name: m.name,
});
function membershipOf(e: Entry): Membership | null {
  const c = e.current;
  try {
    const m: Membership = {
      owner: hexOf(c.owner),
      salt: hexOf(c.owner_salt),
      root: hexOf(c.community_root),
      epoch: Number(c.root_epoch),
      controlPk: hexOf(c.control_pk),
      ...(c.control_root ? { controlRoot: hexOf(c.control_root) } : {}),
      relays: Array.isArray(c.relays) ? c.relays.filter((r) => typeof r === "string") : [],
      name: String(c.name ?? ""),
    };
    const real = bytesToHex(communityId(m.owner, hexToBytes(m.salt))) === idOf(e);
    return real && Number.isSafeInteger(m.epoch) && m.epoch >= 0 ? m : null;
  } catch {
    return null;
  }
}
const revOf = (c: Json) => (Number.isSafeInteger(c.rev) ? (c.rev as number) : 0);
const epochOf = (c: Json) => Number(c.root_epoch) || 0;
const newer = (a: Json, b: Json) =>
  epochOf(a) - epochOf(b) ||
  revOf(a) - revOf(b) ||
  (JSON.stringify(a) < JSON.stringify(b) ? 1 : -1);

export class OrgList {
  private writing: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly signer: Signer,
    private readonly relays: Relays,
  ) {}

  private async read(): Promise<Part[]> {
    const me = await this.signer.getPublicKey();
    const newest = new Map<number, Event>();
    for (const e of await this.relays.query({ kinds: [LIST], authors: [me] })) {
      const index = Number(tag(e, "d")?.[1]);
      const old = newest.get(index);
      if (e.pubkey !== me || !Number.isSafeInteger(index)) continue;
      if (
        !old ||
        e.created_at > old.created_at ||
        (e.created_at === old.created_at && e.id < old.id)
      )
        newest.set(index, e);
    }
    const parts = await Promise.all(
      // One we can't read stops here, rather than being written over.
      [...newest].map(async ([index, e]): Promise<Part> => {
        const doc = JSON.parse(await this.signer.nip44Decrypt(me, e.content)) as Partial<Doc>;
        return {
          index,
          created_at: e.created_at,
          doc: {
            ...doc,
            frags: Number(doc.frags) || 1,
            entries: doc.entries ?? [],
            tombstones: doc.tombstones ?? [],
          },
        };
      }),
    );
    const last = [...parts].sort(
      (a, b) => b.created_at - a.created_at || b.doc.frags - a.doc.frags,
    )[0];
    return parts.filter((p) => p.index < last.doc.frags).sort((a, b) => a.index - b.index);
  }

  /** The organizations this account is in, with the newest keys known for each, and those it was in. */
  async load(): Promise<{ orgs: Membership[]; left: Map<string, Left> }> {
    const parts = await this.read();
    const left = leftAt(parts);
    const best = new Map<string, Entry>();
    for (const e of parts.flatMap((p) => p.doc.entries)) {
      const old = best.get(idOf(e));
      if (e.added_at > (left.get(idOf(e))?.at ?? 0) && (!old || newer(e.current, old.current) > 0))
        best.set(idOf(e), e);
    }
    return {
      orgs: [...best.values()].flatMap((e) => membershipOf(e) ?? []),
      left: new Map([...left].filter(([id]) => !best.has(id))),
    };
  }

  /** Joined, or its keys or name changed. Doesn't bring back one that was left, unless `joined`. */
  save = (m: Membership, joined = false): Promise<void> =>
    this.change((parts) => {
      const id = bytesToHex(communityId(m.owner, hexToBytes(m.salt)));
      const removedAt = leftAt(parts).get(id)?.at ?? 0;
      const at = parts.find((p) => p.doc.entries.some((e) => idOf(e) === id));
      const old = at?.doc.entries.find((e) => idOf(e) === id);
      const live = !!old && old.added_at > removedAt;
      if (!live && !joined) return null;
      const added_at = live ? old.added_at : Math.max(Date.now(), removedAt + 1);
      let current = written(m);
      if (live) {
        if (epochOf(old.current) > m.epoch) return null;
        const { rev: _, control_root, ...kept } = old.current;
        // Only what's ours to say is replaced. Its keys for admins stay while the epoch does.
        const same =
          epochOf(old.current) === m.epoch && old.current.control_pk === current.control_pk;
        current = { ...kept, ...(same && control_root ? { control_root } : {}), ...current };
        const before = JSON.stringify(
          sorted({ ...kept, ...(control_root ? { control_root } : {}) }),
        );
        if (before === JSON.stringify(sorted(current))) return null;
        current.rev = revOf(old.current) + 1;
      }
      // The oldest keys ever held stay, for reading back.
      let seed = live
        ? (old.seed ?? (epochOf(old.current) < m.epoch ? old.current : undefined))
        : undefined;
      if (seed) seed = { ...seed, name: current.name, relays: current.relays };
      const entry: Entry = {
        ...(live ? old : {}),
        community_id: b64(id),
        ...(seed ? { seed } : {}),
        current,
        added_at,
      };
      const part =
        at ??
        parts.find((p) => JSON.stringify(p.doc).length < FULL / 2) ??
        ({
          index: parts.length,
          created_at: 0,
          doc: { frags: parts.length + 1, entries: [], tombstones: [] },
        } satisfies Part);
      const entries = [...part.doc.entries.filter((e) => idOf(e) !== id), entry];
      return { ...part, doc: { ...part.doc, entries } };
    });

  /** `epoch`: which keys we had last, to tell a used invitation from a new one. */
  leave = (id: string, epoch = 0): Promise<void> =>
    this.change((parts) => {
      const part = parts.find((p) => p.doc.entries.some((e) => idOf(e) === id));
      if (!part) return null;
      const entries = part.doc.entries.filter((e) => idOf(e) !== id);
      const gone = part.doc.entries.find((e) => idOf(e) === id)!;
      const tombstones = [
        ...part.doc.tombstones.filter((t) => idOf(t) !== id),
        {
          community_id: b64(id),
          removed_at: Math.max(Date.now(), gone.added_at),
          [LAST_EPOCH]: Math.max(epoch, epochOf(gone.current)),
        },
      ];
      return { ...part, doc: { ...part.doc, entries, tombstones } };
    });

  /** One at a time, each on top of what the relays have now. */
  private change(how: (parts: Part[]) => Part | null): Promise<void> {
    const done = this.writing.then(async () => {
      const next = how(await this.read());
      if (!next) return;
      const me = await this.signer.getPublicKey();
      const text = JSON.stringify(next.doc);
      if (text.length > FULL) throw new Error("You're in too many organizations.");
      const event = await this.signer.signEvent({
        kind: LIST,
        created_at: Math.max(now(), next.created_at + 1),
        tags: [["d", String(next.index)]],
        content: await this.signer.nip44Encrypt(me, text),
      });
      await this.relays.publish(event);
    });
    this.writing = done.catch(() => {});
    return done;
  }
}

function leftAt(parts: Part[]): Map<string, Left> {
  const left = new Map<string, Left>();
  for (const t of parts.flatMap((p) => p.doc.tombstones))
    if (t.removed_at > (left.get(idOf(t))?.at ?? 0))
      left.set(idOf(t), { at: t.removed_at, epoch: Number(t[LAST_EPOCH]) || 0 });
  return left;
}
const sorted = (v: Json): Json =>
  Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)));
