/**
 * Who may do what (CORD-04). Every change is a signed edition; everyone folds
 * the same editions and gets the same answer. What an edition says counts only
 * if its signer may say it, traced back to the owner.
 */
import { concatBytes } from "@noble/hashes/utils.js";

import {
  banlistAt,
  bindingOf,
  bytesToHex,
  everyoneAt,
  grantAt,
  hexToBytes,
  sha256,
  u64,
  utf8ToBytes,
  ZERO,
} from "./derive.js";
import { tag, type Opened } from "./stream.js";

export const CAN = {
  MANAGE_ROLES: 1n << 0n,
  MANAGE_CHANNELS: 1n << 1n,
  MANAGE_METADATA: 1n << 2n,
  KICK: 1n << 3n,
  BAN: 1n << 4n,
  MANAGE_MESSAGES: 1n << 5n,
  CREATE_INVITE: 1n << 6n,
  PIN_MESSAGES: 1n << 11n,
  VIEW_CHANNEL: 1n << 13n,
  SEND_MESSAGES: 1n << 14n,
} as const;
/** View, send, reply in threads, attach, react, read history, connect, speak, video. */
export const EVERYONE = 4186112n;
/** Every management permission, and what everyone has, so an admin can hand those on. */
export const ADMIN =
  EVERYONE |
  CAN.MANAGE_ROLES |
  CAN.MANAGE_CHANNELS |
  CAN.MANAGE_METADATA |
  CAN.KICK |
  CAN.BAN |
  CAN.MANAGE_MESSAGES |
  CAN.CREATE_INVITE |
  CAN.PIN_MESSAGES;
/** Holding any of these means writing to the Control Plane, which takes its key. */
export const STAFF =
  CAN.MANAGE_ROLES |
  CAN.MANAGE_CHANNELS |
  CAN.MANAGE_METADATA |
  CAN.BAN |
  CAN.CREATE_INVITE |
  CAN.PIN_MESSAGES;

export const VSK = { METADATA: 0, CHANNEL: 2, GRANT: 3, BANLIST: 4, ROLE: 13 } as const;

export interface Edition {
  vsk: number;
  eid: string;
  version: number;
  prev?: string;
  vac?: { eid: string; version: number; hash: string };
  marked: boolean;
  content: string;
  signer: string;
  id: string;
  hash: string;
  opened: Opened;
}

export function editionHash(
  e: { eid: string; version: number; prev?: string; content: string },
  signer?: string,
): string {
  const label = utf8ToBytes("vector-community/v1/edition");
  const content = utf8ToBytes(e.content);
  const bytes = concatBytes(
    u64(label.length),
    label,
    hexToBytes(e.eid),
    u64(e.version),
    e.prev
      ? concatBytes(Uint8Array.of(1), hexToBytes(e.prev))
      : concatBytes(Uint8Array.of(0), ZERO),
    u64(content.length),
    content,
  );
  return bytesToHex(
    sha256(
      signer
        ? concatBytes(bytes, utf8ToBytes("concord/edition-signer"), hexToBytes(signer))
        : bytes,
    ),
  );
}

const HEX = /^[0-9a-f]{64}$/i;
const DECIMAL = /^(0|[1-9]\d{0,14})$/;
const ONCE = ["vsk", "eid", "ev", "ep", "vac", "eh", "eb"];
/** Kinds older apps never wrote have to be marked. */
const knownUnmarked = (vsk: number) => vsk < 13;

export function readEdition(opened: Opened, cid: Uint8Array): Edition | null {
  const { rumor } = opened;
  if (rumor.kind !== 3308) return null;
  if (ONCE.some((name) => rumor.tags.filter((t) => t[0] === name).length > 1)) return null;
  const [vsk, eid, ev] = ["vsk", "eid", "ev"].map((n) => tag(rumor, n)?.[1] ?? "");
  if (!DECIMAL.test(vsk) || !HEX.test(eid) || !DECIMAL.test(ev) || ev === "0") return null;
  const prev = tag(rumor, "ep")?.[1];
  if (prev !== undefined && !HEX.test(prev)) return null;
  const eh = tag(rumor, "eh")?.[1];
  if (eh !== undefined && eh !== "2") return null;
  const marked = eh === "2";
  if (marked && tag(rumor, "eb")?.[1]?.toLowerCase() !== bindingOf(cid)) return null;
  if (!marked && !knownUnmarked(Number(vsk))) return null;
  const vac = tag(rumor, "vac");
  const cites =
    vac && HEX.test(vac[1] ?? "") && DECIMAL.test(vac[2] ?? "") && HEX.test(vac[3] ?? "");
  const e = {
    vsk: Number(vsk),
    eid: eid.toLowerCase(),
    version: Number(ev),
    prev: prev?.toLowerCase(),
    content: rumor.content,
  };
  return {
    ...e,
    vac: cites
      ? { eid: vac[1].toLowerCase(), version: Number(vac[2]), hash: vac[3].toLowerCase() }
      : undefined,
    marked,
    signer: rumor.pubkey,
    id: rumor.id,
    hash: editionHash(e, marked ? rumor.pubkey : undefined),
    opened,
  };
}

export interface Role {
  id: string;
  name: string;
  rank: string;
  permissions: bigint;
}
export interface Channel {
  id: string;
  name: string;
  private: boolean;
  custom?: Record<string, unknown>;
  /** Earlier epochs' own keys, for people who joined after them. */
  history: [number, string][];
}

const RANK = /^[0-9A-Za-z]{0,31}[1-9A-Za-z]$/;
const json = (text: string): Record<string, unknown> | null => {
  try {
    const v = JSON.parse(text);
    return v && typeof v === "object" ? v : null;
  } catch {
    return null;
  }
};
const bits = (v: unknown): bigint | null => {
  const s = typeof v === "number" && Number.isSafeInteger(v) ? String(v) : v;
  if (typeof s !== "string" || !/^\d{1,20}$/.test(s)) return null;
  const n = BigInt(s);
  return n < 1n << 64n ? n : null;
};

export class Roster {
  readonly heads = new Map<string, Edition>();
  readonly roles = new Map<string, Role>();
  readonly grants = new Map<string, string[]>();
  readonly banned = new Set<string>();
  everyone = 0n;

  constructor(
    readonly cid: Uint8Array,
    readonly owner: string,
  ) {}

  rolesOf(member: string): Role[] {
    return (this.grants.get(member) ?? []).flatMap((id) => this.roles.get(id) ?? []);
  }
  /** Lower is higher; the owner's is above all, and someone without a role has none. */
  rankOf(member: string): string | undefined {
    if (member === this.owner) return "";
    return this.rolesOf(member)
      .map((r) => r.rank)
      .sort()[0];
  }
  can(member: string, what: bigint): boolean {
    if (member === this.owner) return true;
    if (this.banned.has(member)) return false;
    const all = this.rolesOf(member).reduce((sum, r) => sum | r.permissions, this.everyone);
    return (all & what) === what;
  }
  isStaff(member: string): boolean {
    return Object.values(CAN).some((b) => (STAFF & b) === b && this.can(member, b));
  }
  outranks(actor: string, target: string): boolean {
    if (target === this.owner || actor === target) return false;
    const mine = this.rankOf(actor);
    const theirs = this.rankOf(target);
    return mine !== undefined && (theirs === undefined || mine < theirs);
  }
  /** What a member holds through roles strictly above a rank. */
  above(member: string, rank: string | undefined): bigint {
    return this.rolesOf(member)
      .filter((r) => rank === undefined || r.rank < rank)
      .reduce((sum, r) => sum | r.permissions, 0n);
  }
  citation(member: string): string[] | undefined {
    if (member === this.owner) return undefined;
    const grant = this.heads.get(grantAt(this.cid, member));
    return grant && ["vac", grant.eid, String(grant.version), grant.hash];
  }
  citationHolds(signer: string, vac: Edition["vac"]): boolean {
    if (!vac || vac.eid !== grantAt(this.cid, signer)) return false;
    const held = this.heads.get(vac.eid);
    if (!held) return false;
    return held.version > vac.version || (held.version === vac.version && held.hash === vac.hash);
  }
  metadata(): { name: string; relays: string[]; custom?: Record<string, unknown> } | undefined {
    const v = json(this.heads.get(bytesToHex(this.cid))?.content ?? "");
    if (typeof v?.name !== "string") return undefined;
    return {
      name: v.name,
      relays: Array.isArray(v.relays)
        ? v.relays.filter((r) => typeof r === "string").slice(0, 5)
        : [],
      custom: v.custom as Record<string, unknown> | undefined,
    };
  }
  /** Said to be gone, rather than not being known here. */
  isDeleted(channel: string): boolean {
    const e = this.heads.get(channel);
    return e?.vsk === VSK.CHANNEL && json(e.content)?.deleted === true;
  }
  channels(): Channel[] {
    return [...this.heads.values()].flatMap((e) => {
      const v = e.vsk === VSK.CHANNEL ? json(e.content) : null;
      if (typeof v?.name !== "string" || typeof v.private !== "boolean" || v.deleted === true)
        return [];
      const history = (Array.isArray(v.history) ? v.history : []).filter(
        (h): h is [number, string] =>
          Array.isArray(h) &&
          h.length === 2 &&
          Number.isSafeInteger(h[0]) &&
          HEX.test(String(h[1])),
      );
      return [
        {
          id: e.eid,
          name: v.name,
          private: v.private,
          custom: v.custom as Record<string, unknown> | undefined,
          history,
        },
      ];
    });
  }
}

const roleOf = (e: Edition): Role | "deleted" | null => {
  const v = json(e.content);
  if (v?.role_id !== e.eid) return null;
  if (v.deleted === true) return "deleted";
  const permissions = bits(v.permissions ?? "0");
  if (typeof v.rank !== "string" || !RANK.test(v.rank) || permissions === null) return null;
  return { id: e.eid, name: String(v.name ?? ""), rank: v.rank, permissions };
};
const grantOf = (e: Edition, cid: Uint8Array): { member: string; roles: string[] } | null => {
  const v = json(e.content);
  if (typeof v?.member !== "string" || !HEX.test(v.member)) return null;
  const member = v.member.toLowerCase();
  if (grantAt(cid, member) !== e.eid) return null;
  const ids = v.role_ids ?? [];
  return Array.isArray(ids) ? { member, roles: ids.map(String).slice(0, 64) } : null;
};
const banlistOf = (e: Edition): string[] | null => {
  const v: unknown = json(e.content);
  return Array.isArray(v) && v.every((x) => typeof x === "string") ? v : null;
};

/** May its signer say this, as things stand in `r`? */
function admitted(
  e: Edition,
  r: Roster,
  byHash: Map<string, Edition>,
  legacy: Set<string>,
): boolean {
  const { cid, owner } = r;
  if (e.vsk === VSK.CHANNEL && !e.marked && legacy.size && !legacy.has(e.eid)) return false;
  const role = e.vsk === VSK.ROLE && e.eid !== everyoneAt(cid) ? roleOf(e) : undefined;
  if (role === null) return false;
  const grant = e.vsk === VSK.GRANT ? grantOf(e, cid) : undefined;
  if (grant === null) return false;
  if (e.vsk === VSK.BANLIST && (e.eid !== banlistAt(cid) || !banlistOf(e))) return false;
  if (e.vsk === VSK.METADATA && e.eid !== bytesToHex(cid)) return false;
  if (e.signer === owner) return true;
  if (r.banned.has(e.signer)) return false;
  // Whatever it cites has to be the grant we know, too.
  if (e.vac && !r.citationHolds(e.signer, e.vac)) return false;

  if (e.vsk === VSK.METADATA) return !!e.vac && r.can(e.signer, CAN.MANAGE_METADATA);
  if (e.vsk === VSK.CHANNEL) return !!e.vac && r.can(e.signer, CAN.MANAGE_CHANNELS);
  if (e.vsk === VSK.BANLIST) return !!e.vac && r.can(e.signer, CAN.BAN);
  if (e.vsk === VSK.ROLE) {
    if (role === undefined) {
      const permissions = bits(json(e.content)?.permissions);
      const held = r.above(e.signer, undefined);
      return permissions !== null && !!(held & CAN.MANAGE_ROLES) && (permissions & ~held) === 0n;
    }
    const before = e.prev ? byHash.get(e.prev) : undefined;
    const was = before && roleOf(before);
    const ranks = [role, was].flatMap((x) => (x && x !== "deleted" ? [x.rank] : [])).sort();
    const held = r.above(e.signer, ranks[0]);
    const carries = role === "deleted" ? 0n : role.permissions;
    return !!(held & CAN.MANAGE_ROLES) && (carries & ~held) === 0n;
  }
  if (grant) {
    if (grant.member === owner || grant.member === e.signer) return false;
    if (grant.roles.length === 0 && !e.vac) return false;
    const before = e.prev ? byHash.get(e.prev) : undefined;
    const had = before ? (grantOf(before, cid)?.roles ?? []) : [];
    const ranks = [...grant.roles, ...had].flatMap((id) => r.roles.get(id)?.rank ?? []).sort();
    return !!(r.above(e.signer, ranks[0]) & CAN.MANAGE_ROLES);
  }
  return false;
}

/**
 * `known`: what was settled on before. Nothing goes back below it, whatever a
 * relay serves.
 */
export function foldRoster(
  cid: Uint8Array,
  owner: string,
  editions: Edition[],
  known?: Roster,
): Roster {
  const byHash = new Map(editions.map((e) => [e.hash, e]));
  const byEntity = new Map<string, Edition[]>();
  for (const e of new Map(editions.map((e) => [e.id, e])).values())
    byEntity.set(e.eid, [...(byEntity.get(e.eid) ?? []), e]);
  const legacy = new Set<string>(
    editions
      .filter((e) => e.eid === everyoneAt(cid) && e.signer === owner)
      .flatMap((e) => (json(e.content)?.legacy as string[] | undefined) ?? []),
  );

  let roster = new Roster(cid, owner);
  // Authority starts at the owner and spreads outward, so it settles within a few rounds.
  for (let round = 0; round < 25; round++) {
    const next = new Roster(cid, owner);
    for (const [eid, all] of byEntity) {
      const floor = known?.heads.get(eid);
      const head = headOf(all, floor, (e) => admitted(e, roster, byHash, legacy), roster) ?? floor;
      if (head) next.heads.set(eid, head);
    }
    for (const [eid, e] of known?.heads ?? []) if (!next.heads.has(eid)) next.heads.set(eid, e);
    apply(next, roster);
    const same =
      next.heads.size === roster.heads.size &&
      [...next.heads].every(([eid, e]) => roster.heads.get(eid)?.id === e.id) &&
      [...next.banned].sort().join() === [...roster.banned].sort().join();
    roster = next;
    if (same) return roster;
  }
  throw new Error("The organization's roles don't settle.");
}

function headOf(
  all: Edition[],
  floor: Edition | undefined,
  ok: (e: Edition) => boolean,
  r: Roster,
): Edition | undefined {
  const here = new Set(all.map((e) => e.hash));
  // From where its history starts here: the first edition, or after a new epoch the one carried over.
  const reached = new Set<string>();
  let queue = floor
    ? all.filter((e) => e.hash === floor.hash || e.prev === floor.hash)
    : all.filter((e) => !e.prev || !here.has(e.prev));
  while (queue.length) {
    queue.forEach((e) => reached.add(e.hash));
    queue = all.filter((e) => e.prev && reached.has(e.prev) && !reached.has(e.hash));
  }
  const rank = (e: Edition) => r.rankOf(e.signer) ?? "~";
  return all
    .filter((e) => reached.has(e.hash) && ok(e))
    .sort(
      (a, b) =>
        b.version - a.version ||
        (rank(a) < rank(b) ? -1 : rank(a) > rank(b) ? 1 : 0) ||
        (a.id < b.id ? -1 : 1),
    )[0];
}

function apply(next: Roster, before: Roster): void {
  const { cid } = next;
  for (const e of next.heads.values()) {
    if (e.vsk === VSK.ROLE && e.eid === everyoneAt(cid))
      next.everyone = bits(json(e.content)?.permissions) ?? 0n;
    else if (e.vsk === VSK.ROLE) {
      const role = roleOf(e);
      if (role && role !== "deleted") next.roles.set(role.id, role);
    } else if (e.vsk === VSK.GRANT) {
      const grant = grantOf(e, cid);
      if (grant) next.grants.set(grant.member, grant.roles);
    }
  }
  const list = next.heads.get(banlistAt(cid));
  for (const banned of (list && banlistOf(list)) || [])
    if (HEX.test(banned) && before.outranks(list!.signer, banned))
      next.banned.add(banned.toLowerCase());
  for (const banned of next.banned) next.grants.delete(banned);
}
