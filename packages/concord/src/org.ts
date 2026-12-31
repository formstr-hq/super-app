/** An organization: a Concord community, as one of its members (a person or a computer) sees it. */
import { concatBytes } from "@noble/hashes/utils.js";
import { base64 } from "@scure/base";
import {
  finalizeEvent,
  generateSecretKey,
  getEventHash,
  nip44,
  verifyEvent,
  type Event,
} from "nostr-tools";

import {
  banlistAt,
  bindingOf,
  bytesToHex,
  communityId,
  epochCommitment,
  everyoneAt,
  grantAt,
  groupFromSecret,
  groupKey,
  hexToBytes,
  random32,
  rawKey,
  recipientLocator,
  u64,
  ZERO,
  type GroupKey,
} from "./derive.js";
import {
  ADMIN,
  CAN,
  EVERYONE,
  foldRoster,
  readEdition,
  VSK,
  type Channel,
  type Edition,
  type Roster,
} from "./roster.js";
import {
  now,
  open,
  PLAIN_SEAL,
  SEAL,
  seal,
  streamOf,
  tag,
  timed,
  timeOf,
  wrap,
  WRAP,
  type Opened,
  type Relays,
  type Rumor,
  type Signer,
} from "./stream.js";

/** The keys a member keeps. Everything else is read from the relays. */
export interface Membership {
  owner: string;
  salt: string;
  root: string;
  epoch: number;
  controlPk: string;
  /** Only owners and admins have it: writing what everyone has to read. */
  controlRoot?: string;
  relays: string[];
  name: string;
}
export interface Invitation {
  from: string;
  bundle: Membership & { creator?: string; label?: string };
}
export interface Member {
  pubkey: string;
  /** This is a computer, and whose. Its own word, so only for showing and for removing both. */
  computerOf?: string;
  computerName?: string;
}

const COMPUTER = "karm-computer:";
const BLOBS_PER_EVENT = 60;
const zeroHex = bytesToHex(ZERO);
const utf8 = (text: string, max: number) => {
  if (!text || new TextEncoder().encode(text).length > max)
    throw new Error(`Use at most ${max} letters.`);
  return text;
};

export class RemovedError extends Error {
  constructor() {
    super("You're no longer in this organization.");
  }
}

export class Org {
  readonly cid: Uint8Array;
  private me = "";
  private known?: Roster;
  private guests = new Map<string, Member>();
  removed = false;

  private constructor(
    private keys: Membership,
    private readonly signer: Signer,
    private readonly relays: Relays,
  ) {
    this.cid = communityId(keys.owner, hexToBytes(keys.salt));
  }

  // ── Making, joining and opening ──

  /** `owner` signs with the organization's own key, which nobody uses day to day. */
  static async create(name: string, owner: Signer, relays: Relays, urls: string[]): Promise<Org> {
    const [salt, root, controlRoot] = [random32(), random32(), random32()];
    const pubkey = await owner.getPublicKey();
    const cid = communityId(pubkey, salt);
    const org = await Org.open(
      {
        owner: pubkey,
        salt: bytesToHex(salt),
        root: bytesToHex(root),
        epoch: 0,
        controlRoot: bytesToHex(controlRoot),
        controlPk: groupKey("concord/control-signer", controlRoot, cid, 0).pk,
        relays: urls,
        name: utf8(name, 64),
      },
      owner,
      relays,
    );
    const general = bytesToHex(random32());
    const metadata = { name, relays: urls.slice(0, 5), custom: { "karm/org": { v: 1 } } };
    await org.edit(VSK.METADATA, bytesToHex(cid), metadata, false);
    await org.edit(VSK.CHANNEL, general, { name: "general", private: false }, false);
    await org.edit(VSK.ROLE, everyoneAt(cid), { permissions: String(EVERYONE), legacy: [general] });
    await org.say("join");
    await org.sync();
    return org;
  }

  static async open(keys: Membership, signer: Signer, relays: Relays): Promise<Org> {
    const org = new Org({ ...keys }, signer, relays);
    org.me = await signer.getPublicKey();
    return org;
  }

  static async invitations(signer: Signer, relays: Relays): Promise<Invitation[]> {
    const me = await signer.getPublicKey();
    const found = await relays.query({ kinds: [WRAP], "#p": [me], "#k": ["3313"] });
    const read = await Promise.all(found.map((e) => readInvitation(e, signer).catch(() => null)));
    return read.filter((i) => i !== null);
  }

  /** Checks it's really that owner's organization before joining. */
  static async join({ bundle }: Invitation, signer: Signer, relays: Relays): Promise<Org> {
    const { creator, label, ...keys } = bundle;
    const org = await Org.open(keys, signer, relays);
    const editions = await org.editions();
    if (!editions.length)
      throw new Error("The organization can't be reached right now. Try again.");
    const real = editions.some(
      (e) => e.eid === bytesToHex(org.cid) && (keys.epoch > 0 || e.signer === keys.owner),
    );
    if (!real || !editions.some((e) => e.signer === keys.owner))
      throw new Error("This invitation isn't from the organization it names.");
    await org.sync();
    if (org.roster.banned.has(org.me)) throw new RemovedError();
    await org.say("join", creator ? [["invite", creator, label ?? ""]] : []);
    await org.sync();
    return org;
  }

  /** What to keep on this device, secret. */
  membership = (): Membership => ({ ...this.keys });

  // ── What's in it ──

  get roster(): Roster {
    if (!this.known) throw new Error("Not read yet.");
    return this.known;
  }
  get epoch(): number {
    return this.keys.epoch;
  }
  get name(): string {
    return this.roster.metadata()?.name ?? this.keys.name;
  }
  members = (): Member[] => [...this.guests.values()];
  projects = (): Channel[] => this.roster.channels().filter((c) => c.custom?.["karm/project"]);

  /** Bring this member up to date, over every change of keys since. */
  async sync(): Promise<void> {
    if (this.removed) throw new RemovedError();
    for (;;) {
      this.known = foldRoster(this.cid, this.keys.owner, await this.editions(), this.known);
      // The key may have come with a promotion.
      if (!this.keys.controlRoot) await this.takeStaffKey();
      await this.readMembers();
      if (!(await this.followRekey())) return;
    }
  }

  // ── Changing it ──

  async invite(person: string, label?: string): Promise<void> {
    // Always from the newest keys: an old one lets somebody into nothing.
    await this.sync();
    const { controlRoot: _, salt, root, epoch, controlPk, ...rest } = this.keys;
    const bundle = {
      community_id: bytesToHex(this.cid),
      owner: rest.owner,
      owner_salt: salt,
      community_root: root,
      root_epoch: epoch,
      control_pk: controlPk,
      channels: [],
      relays: rest.relays,
      name: this.name,
      creator_npub: this.me,
      ...(label ? { label: utf8(label, 64) } : {}),
    };
    const created_at = now();
    const rumor = {
      kind: 3313,
      pubkey: this.me,
      content: JSON.stringify(bundle),
      tags: [],
      created_at,
    };
    const sealed = await this.signer.signEvent({
      kind: 13,
      created_at,
      tags: [],
      content: await this.signer.nip44Encrypt(
        person,
        JSON.stringify({ ...rumor, id: getEventHash(rumor) }),
      ),
    });
    const once = generateSecretKey();
    await this.relays.publish(
      finalizeEvent(
        {
          kind: WRAP,
          created_at,
          tags: [
            ["p", person],
            ["k", "3313"],
          ],
          content: nip44.v2.encrypt(
            JSON.stringify(sealed),
            nip44.v2.utils.getConversationKey(once, person),
          ),
        },
        once,
      ),
    );
  }

  /** A computer is a member of its own, so it's given new keys like everyone else. Needs nobody's permission. */
  inviteComputer = (pubkey: string, name: string) => this.invite(pubkey, COMPUTER + name);

  async addRole(name: string, rank: string, permissions: bigint): Promise<string> {
    const id = bytesToHex(random32());
    await this.edit(VSK.ROLE, id, {
      role_id: id,
      name: utf8(name, 64),
      rank,
      permissions: String(permissions),
      color: 0,
      display: true,
      mentionable: false,
    });
    await this.sync();
    return id;
  }
  addAdminRole = () => this.addRole("Admin", "V", ADMIN);

  /** Whoever gets a management permission is also sent the key to write with. */
  async giveRoles(member: string, roles: string[]): Promise<void> {
    await this.sync();
    const had = this.roster.grants.get(member) ?? [];
    if (had.some((id) => !roles.includes(id)))
      throw new Error("Taking a role away isn't built yet: it has to keep what they decided.");
    const { controlRoot, epoch } = this.staffKeys();
    const body = base64.encode(concatBytes(u64(epoch), hexToBytes(controlRoot)));
    await this.edit(VSK.GRANT, grantAt(this.cid, member), {
      member,
      role_ids: roles,
      control_wrap: await this.signer.nip44Encrypt(member, body),
    });
    await this.sync();
  }

  async addProject(name: string, project: Record<string, unknown> = {}): Promise<Channel> {
    await this.sync();
    if (!this.roster.can(this.me, CAN.MANAGE_CHANNELS))
      throw new Error("Only an owner or an admin can add a project.");
    const id = bytesToHex(random32());
    await this.edit(VSK.CHANNEL, id, {
      name: utf8(name, 64),
      private: false,
      custom: { "karm/project": { v: 1, ...project } },
    });
    await this.sync();
    return this.projects().find((p) => p.id === id)!;
  }

  /**
   * Remove people for good, with their computers. Everyone left is sent new
   * keys, so nothing written from now on can be read with the old ones.
   */
  async remove(people: string[]): Promise<string[]> {
    await this.sync();
    const { roster } = this;
    if (!roster.can(this.me, CAN.BAN))
      throw new Error("Only an owner or an admin can remove people.");
    const gone = this.members()
      .filter((m) => people.includes(m.pubkey) || (m.computerOf && people.includes(m.computerOf)))
      .map((m) => m.pubkey);
    for (const p of new Set([...people, ...gone])) {
      if (!roster.outranks(this.me, p))
        throw new Error("You can't remove an owner or another admin.");
      if (roster.rankOf(p) !== undefined)
        throw new Error(
          "Removing someone who has a role isn't built yet: it has to keep what they decided.",
        );
    }
    const out = [...new Set([...people, ...gone])];
    await this.edit(VSK.BANLIST, banlistAt(this.cid), [...new Set([...roster.banned, ...out])]);
    await this.sync();
    await this.renewKeys();
    return out;
  }

  // ── A project's own keys ──

  private channel(id: string): Channel {
    const found = this.roster.channels().find((c) => c.id === id);
    if (!found) throw new Error("This project isn't in the organization any more.");
    return found;
  }
  /** Its key now, then the earlier ones, which people who joined later are given too. */
  projectKeys(id: string): { epoch: number; key: GroupKey }[] {
    const { history } = this.channel(id);
    const current = groupKey(
      "concord/channel",
      hexToBytes(this.keys.root),
      hexToBytes(id),
      this.keys.epoch,
    );
    return [
      { epoch: this.keys.epoch, key: current },
      ...history
        .filter(([epoch]) => epoch < this.keys.epoch)
        .sort((a, b) => b[0] - a[0])
        .map(([epoch, secret]) => ({ epoch, key: groupFromSecret(hexToBytes(secret)) })),
    ];
  }
  /** Keys for something of ours in a project, such as its cards. Newest first. */
  secretsFor = (project: string, what: string): Uint8Array[] =>
    this.projectKeys(project).map(({ epoch, key }) =>
      rawKey(what, key.sk, hexToBytes(project), epoch),
    );

  async post(channel: string, text: string): Promise<void> {
    const [{ epoch, key }] = this.projectKeys(channel);
    const { created_at, ms } = timed();
    const tags = [["channel", channel], ["epoch", String(epoch)], ms];
    const s = await seal(this.signer, { kind: 9, content: text, tags, created_at }, key);
    await this.relays.publish(wrap(s.seal, streamOf(key)));
  }
  async messages(channel: string): Promise<{ from: string; text: string }[]> {
    const all: Rumor[] = [];
    for (const { epoch, key } of this.projectKeys(channel))
      for (const { rumor } of await this.read(key.pk, key, SEAL))
        if (
          rumor.kind === 9 &&
          tag(rumor, "channel")?.[1] === channel &&
          tag(rumor, "epoch")?.[1] === String(epoch)
        )
          all.push(rumor);
    const inside = new Set(this.guests.keys());
    return all
      .filter((r) => timeOf(r) !== null && inside.has(r.pubkey))
      .sort((a, b) => timeOf(a)! - timeOf(b)!)
      .map((r) => ({ from: r.pubkey, text: r.content }));
  }

  // ── Reading ──

  private async read(
    address: string,
    key: Pick<GroupKey, "conv">,
    form: typeof SEAL | typeof PLAIN_SEAL,
  ): Promise<Opened[]> {
    const events = await this.relays.query({ kinds: [WRAP], authors: [address] });
    return events.flatMap((e) => open(e, address, key, form) ?? []);
  }
  private group = (label: string, epoch = this.keys.epoch) =>
    groupKey(label, hexToBytes(this.keys.root), this.cid, epoch);

  private async editions(): Promise<Edition[]> {
    const opened = await this.read(this.keys.controlPk, this.group("concord/control"), PLAIN_SEAL);
    return opened.flatMap((o) => readEdition(o, this.cid) ?? []);
  }

  private async takeStaffKey(): Promise<void> {
    const grant = this.roster.heads.get(grantAt(this.cid, this.me));
    if (!grant) return;
    try {
      const { control_wrap } = JSON.parse(grant.content) as { control_wrap?: string };
      if (!control_wrap) return;
      const bytes = base64.decode(await this.signer.nip44Decrypt(grant.signer, control_wrap));
      const secret = bytes.slice(8);
      if (
        bytes.length === 40 &&
        Number(new DataView(bytes.buffer, bytes.byteOffset).getBigUint64(0)) === this.keys.epoch
      )
        if (
          groupKey("concord/control-signer", secret, this.cid, this.keys.epoch).pk ===
          this.keys.controlPk
        )
          this.keys.controlRoot = bytesToHex(secret);
    } catch {
      // For an earlier epoch, or not for us.
    }
  }

  private async readMembers(): Promise<void> {
    const guestbook = this.group("concord/guestbook");
    const latest = new Map<
      string,
      { at: number; own: boolean; id: string; here: boolean; tags: string[][] }
    >();
    const note = (who: string, r: Rumor, own: boolean, here: boolean) => {
      const at = timeOf(r);
      if (at === null || at > Date.now() + 3_600_000) return;
      const old = latest.get(who);
      const newer =
        !old || at > old.at || (at === old.at && (own === old.own ? r.id < old.id : own));
      if (newer)
        latest.set(who, { at, own, id: r.id, here, tags: own ? r.tags : (old?.tags ?? []) });
    };
    for (const { rumor } of await this.read(guestbook.pk, guestbook, SEAL)) {
      if (rumor.kind === 3306 && ["join", "leave"].includes(rumor.content))
        note(rumor.pubkey, rumor, true, rumor.content === "join");
      if (rumor.kind === 3312 && this.roster.can(rumor.pubkey, CAN.BAN))
        for (const who of JSON.parse(rumor.content) as string[]) note(who, rumor, false, true);
    }
    const members = new Map<string, Member>();
    for (const [pubkey, m] of latest) {
      if (!m.here || this.roster.banned.has(pubkey)) continue;
      const [, by, label] = m.tags.find((t) => t[0] === "invite") ?? [];
      const known = this.guests.get(pubkey);
      members.set(
        pubkey,
        by && label?.startsWith(COMPUTER)
          ? { pubkey, computerOf: by, computerName: label.slice(COMPUTER.length) }
          : { ...known, pubkey },
      );
    }
    // The owner and whoever has a role are in it, whatever the guestbook says.
    for (const pubkey of [this.keys.owner, ...this.roster.grants.keys()])
      if (!members.has(pubkey) && !this.roster.banned.has(pubkey)) members.set(pubkey, { pubkey });
    this.guests = members;
  }

  // ── Writing ──

  private staffKeys(): { controlRoot: string; epoch: number } {
    if (!this.keys.controlRoot)
      throw new Error("Only owners and admins can change the organization.");
    return { controlRoot: this.keys.controlRoot, epoch: this.keys.epoch };
  }

  private async edit(vsk: number, eid: string, content: unknown, marked = true): Promise<void> {
    const { controlRoot, epoch } = this.staffKeys();
    const head = this.known?.heads.get(eid);
    const cites = this.known?.citation(this.me);
    const tags = [
      ["vsk", String(vsk)],
      ["eid", eid],
      ["ev", String((head?.version ?? 0) + 1)],
      ...(head ? [["ep", head.hash]] : []),
      ...(cites ? [cites] : []),
      ...(marked
        ? [
            ["eh", "2"],
            ["eb", bindingOf(this.cid)],
          ]
        : []),
    ];
    const read = this.group("concord/control");
    const s = await seal(
      this.signer,
      { kind: 3308, content: JSON.stringify(content), tags, created_at: now() },
      read,
      true,
    );
    const signer = groupKey("concord/control-signer", hexToBytes(controlRoot), this.cid, epoch);
    await this.relays.publish(wrap(s.seal, { signer, read }));
  }

  private async say(content: "join" | "leave", tags: string[][] = []): Promise<void> {
    const key = this.group("concord/guestbook");
    const { created_at, ms } = timed();
    const s = await seal(
      this.signer,
      { kind: 3306, content, tags: [...tags, ms], created_at },
      key,
    );
    await this.relays.publish(wrap(s.seal, streamOf(key)));
  }

  async leave(): Promise<void> {
    await this.say("leave");
    this.removed = true;
  }

  // ── New keys for everyone who stays (CORD-06) ──

  private async renewKeys(): Promise<void> {
    const { keys, roster, cid } = this;
    this.staffKeys();
    if (roster.channels().some((c) => c.private))
      throw new Error("Private projects aren't built yet.");
    const epoch = keys.epoch + 1;
    const [root, controlRoot] = [random32(), random32()];
    const control = groupKey("concord/control-signer", controlRoot, cid, epoch);
    const stay = [...new Set([...this.guests.keys(), keys.owner, this.me])];

    const blobs = [];
    for (const who of stay) {
      const staff = who === keys.owner || roster.isStaff(who);
      const body = concatBytes(
        ZERO,
        u64(epoch),
        root,
        hexToBytes(control.pk),
        staff ? controlRoot : new Uint8Array(),
      );
      blobs.push({
        locator: recipientLocator(this.me, who, ZERO, epoch),
        wrapped: await this.signer.nip44Encrypt(who, base64.encode(body)),
      });
    }
    const at = this.group("concord/base-rekey-pseudonym", epoch);
    const cites = roster.citation(this.me);
    const n = Math.ceil(blobs.length / BLOBS_PER_EVENT);
    for (let i = 0; i < n; i++) {
      const tags = [
        ["scope", zeroHex],
        ["newepoch", String(epoch)],
        ["prevepoch", String(keys.epoch)],
        ["prevcommit", epochCommitment(keys.epoch, hexToBytes(keys.root))],
        ["chunk", String(i + 1), String(n)],
        ...(cites ? [cites] : []),
      ];
      const content = JSON.stringify(blobs.slice(i * BLOBS_PER_EVENT, (i + 1) * BLOBS_PER_EVENT));
      const s = await seal(this.signer, { kind: 3303, content, tags, created_at: now() }, at);
      await this.relays.publish(wrap(s.seal, streamOf(at)));
    }

    // The keys are out. Now what everyone has to know, under them, signed as it was.
    const before = roster
      .channels()
      .filter((c) => !c.private)
      .map((c) => ({ c, key: this.projectKeys(c.id)[0] }));
    this.keys = {
      ...keys,
      epoch,
      root: bytesToHex(root),
      controlRoot: bytesToHex(controlRoot),
      controlPk: control.pk,
    };
    const read = this.group("concord/control");
    for (const head of roster.heads.values())
      await this.relays.publish(wrap(head.opened.seal, { signer: control, read }));
    // Without this, whoever joins later couldn't read what was there before.
    for (const { c, key } of before) {
      const old = JSON.parse(roster.heads.get(c.id)!.content) as Record<string, unknown>;
      const history = [...c.history, [key.epoch, bytesToHex(key.key.sk)]].slice(-128);
      await this.edit(VSK.CHANNEL, c.id, { ...old, history });
    }
    const guestbook = this.group("concord/guestbook");
    const { created_at, ms } = timed();
    const chunks = Math.ceil(stay.length / 400);
    const snap = bytesToHex(random32());
    for (let i = 0; i < chunks; i++) {
      const tags = [["snap", snap, String(i + 1), String(chunks)], ms];
      const content = JSON.stringify(stay.slice(i * 400, (i + 1) * 400));
      const s = await seal(this.signer, { kind: 3312, content, tags, created_at }, guestbook);
      await this.relays.publish(wrap(s.seal, streamOf(guestbook)));
    }
    await this.sync();
  }

  /** Did someone renew the keys? Take ours, or learn that there's none for us. */
  private async followRekey(): Promise<boolean> {
    const { keys, roster, me } = this;
    const epoch = keys.epoch + 1;
    const at = this.group("concord/base-rekey-pseudonym", epoch);
    const sets = new Map<string, Rumor[]>();
    for (const { rumor: r } of await this.read(at.pk, at, SEAL)) {
      const is = (name: string, value: string) => tag(r, name)?.[1] === value;
      if (r.kind !== 3303 || !is("scope", zeroHex) || !is("newepoch", String(epoch))) continue;
      if (
        !is("prevepoch", String(keys.epoch)) ||
        !is("prevcommit", epochCommitment(keys.epoch, hexToBytes(keys.root)))
      )
        continue;
      if (!roster.can(r.pubkey, CAN.BAN)) continue;
      if (r.pubkey !== keys.owner) {
        const vac = tag(r, "vac");
        if (
          !vac ||
          !roster.citationHolds(r.pubkey, { eid: vac[1], version: Number(vac[2]), hash: vac[3] })
        )
          continue;
      }
      sets.set(r.pubkey, [...(sets.get(r.pubkey) ?? []), r]);
    }

    let best: { root: string; controlPk: string; controlRoot?: string } | undefined;
    let leftOut = false;
    for (const [rotator, chunks] of sets) {
      const total = Math.max(...chunks.map((c) => Number(tag(c, "chunk")?.[2])));
      const have = new Set(chunks.map((c) => Number(tag(c, "chunk")?.[1])));
      if (!Number.isSafeInteger(total) || total < 1 || total > 1000) continue;
      // Part of it proves nothing: wait for the rest.
      if (!Array.from({ length: total }, (_, i) => i + 1).every((i) => have.has(i))) continue;
      const blobs = chunks.flatMap(
        (c) => JSON.parse(c.content) as { locator: string; wrapped: string }[],
      );
      const forWhom = (who: string) =>
        blobs.find((b) => b.locator === recipientLocator(rotator, who, ZERO, epoch));
      if (!blobs.length || !forWhom(keys.owner)) continue;
      const mine = forWhom(me);
      if (!mine) {
        leftOut ||= roster.outranks(rotator, me);
        continue;
      }
      const got = await this.openBlob(rotator, mine.wrapped, epoch).catch(() => null);
      if (got && (!best || got.root < best.root)) best = got;
    }
    if (best) {
      const { controlRoot: _, ...rest } = keys;
      this.keys = { ...rest, ...best, epoch };
      return true;
    }
    if (leftOut) {
      this.removed = true;
      throw new RemovedError();
    }
    return false;
  }

  private async openBlob(rotator: string, wrapped: string, epoch: number) {
    const b = base64.decode(await this.signer.nip44Decrypt(rotator, wrapped));
    if (b.length !== 104 && b.length !== 136) throw new Error("Unknown form");
    const part = (from: number, to: number) => bytesToHex(b.slice(from, to));
    if (part(0, 32) !== zeroHex || part(32, 40) !== bytesToHex(u64(epoch)))
      throw new Error("Not for this change");
    const controlPk = part(72, 104);
    const staff = b.length === 136;
    if (staff && groupKey("concord/control-signer", b.slice(104), this.cid, epoch).pk !== controlPk)
      throw new Error("Keys don't match");
    return { root: part(40, 72), controlPk, ...(staff ? { controlRoot: part(104, 136) } : {}) };
  }
}

async function readInvitation(event: Event, signer: Signer): Promise<Invitation | null> {
  if (!verifyEvent(event)) return null;
  const sealed = JSON.parse(await signer.nip44Decrypt(event.pubkey, event.content)) as Event;
  if (sealed.kind !== 13 || !verifyEvent(sealed)) return null;
  const rumor = JSON.parse(await signer.nip44Decrypt(sealed.pubkey, sealed.content)) as Rumor;
  if (rumor.kind !== 3313 || rumor.pubkey !== sealed.pubkey) return null;
  const b = JSON.parse(rumor.content) as Record<string, unknown>;
  const hex = (v: unknown) => {
    if (typeof v !== "string" || !/^[0-9a-f]{64}$/.test(v)) throw new Error("Malformed");
    return v;
  };
  const owner = hex(b.owner);
  const salt = hex(b.owner_salt);
  if (bytesToHex(communityId(owner, hexToBytes(salt))) !== b.community_id) return null;
  if (!Number.isSafeInteger(b.root_epoch) || typeof b.name !== "string") return null;
  return {
    from: rumor.pubkey,
    bundle: {
      owner,
      salt,
      root: hex(b.community_root),
      epoch: b.root_epoch as number,
      controlPk: hex(b.control_pk),
      relays: (Array.isArray(b.relays) ? b.relays : [])
        .filter((r) => typeof r === "string")
        .slice(0, 5),
      name: b.name,
      // Whoever it says made it, only if that's who sent it.
      creator: b.creator_npub === rumor.pubkey ? rumor.pubkey : undefined,
      label: typeof b.label === "string" ? b.label : undefined,
    },
  };
}
