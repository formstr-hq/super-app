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
  STAFF,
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
  queryAll,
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
  /** The keys before these, to settle which won when two people renewed them at once. */
  prior?: {
    root: string;
    epoch: number;
    controlPk: string;
    members: Member[];
    /** Removed or left by then, and not yet without the keys. */
    gone?: Member[];
  };
  /** Who renewed the keys, when, and which members were sent them: who's in it, whatever else got lost. */
  given?: {
    by: string;
    at: number;
    members: Member[];
    /** Had the keys before, and wasn't sent these. */
    former?: Member[];
    /** Out already, but sent these by somebody who didn't know yet. */
    gone?: Member[];
  };
  /** We renewed them, and what comes after that isn't all sent yet. */
  unfinished?: boolean;
  /** People we're taking out. Done for good once everyone uses the keys we made for it. */
  removing?: { ban: string[]; left: string[]; root?: string };
  /** Invited by us and not in yet. New keys mean they need a new invitation. */
  invited?: { pubkey: string; label?: string; root: string }[];
}
export interface Invitation {
  from: string;
  at: number;
  bundle: Pick<
    Membership,
    "owner" | "salt" | "root" | "epoch" | "controlPk" | "relays" | "name"
  > & { creator?: string; label?: string };
}
export interface Member {
  pubkey: string;
  /** This is a computer, and whose. Both of them said so. */
  computerOf?: string;
  computerName?: string;
  /** It's in here as that person's bot: a member that works for them, and never more than a member. */
  bot?: boolean;
}
/** Was in it. What they signed up to then still counts, and nothing later. */
export interface Former extends Member {
  /** In seconds. Not there while the keys they have are still the newest. */
  until?: number;
  /** Of the first keys they weren't sent: what's written later under older ones doesn't count. */
  epoch?: number;
}

const COMPUTER = "karm-computer:";
/**
 * A bot says so with words of its own: admins' apps from before there were bots
 * take out everything that came in as a "computer". To those it's a plain member.
 */
const BOT = "karm-bot:";
const labelled = (label?: string) =>
  label?.startsWith(BOT)
    ? { name: label.slice(BOT.length), bot: true }
    : label?.startsWith(COMPUTER)
      ? { name: label.slice(COMPUTER.length) }
      : undefined;
const BLOBS_PER_EVENT = 60;
/** With whose computers they are, more don't fit in one event. */
const MEMBERS_PER_EVENT = 100;
/** In the guestbook, a person's word that a computer is theirs. Ours: other Concord apps skip it. */
const MY_COMPUTER = 78;
const COMPUTERS_TAG = "karm-computers";
const BOTS_TAG = "karm-bots";
/** On each project, next to the earlier keys: who was in it under those, and until when. */
const FORMER = "karm/former";
/** As many as there are earlier keys: it all has to fit in one event. */
const MOST = 128;
const zeroHex = bytesToHex(ZERO);
const utf8 = (text: string, max: number) => {
  if (!text || new TextEncoder().encode(text).length > max)
    throw new Error(`Use at most ${max} letters.`);
  return text;
};

type NewKeys = Pick<Membership, "root" | "controlPk" | "controlRoot">;
interface Blob {
  locator: string;
  wrapped: string;
}
type Base = Pick<Membership, "root" | "epoch">;
type Save = (keys: Membership) => void | Promise<void>;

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
  private gone = new Map<string, Member>();
  /** Removed, and the keys aren't renewed yet. */
  private out = new Map<string, Member>();
  /** Under these keys, which bots are named as such, and who said "it's mine" or "I'm theirs". */
  private botsNamed = new Set<string>();
  private botsSaid = new Set<string>();
  /** The last we said ourselves under these keys is that we left. */
  private hasLeft = false;
  /** Everyone somebody called their bot or computer, also before it came in: "who whose". */
  private vouchedFor = new Set<string>();
  /** We're somebody's bot or computer, or said so. Also once we're out, while we still have the keys. */
  private somebodys = false;
  /** False for a newcomer while whoever renewed the keys hasn't sent the list of members yet. */
  private everyoneKnown = true;
  private onControl = new Set<string>();
  private finishing = false;
  removed = false;
  /** Called before the keys are renewed without these people, also when going on with it. */
  beforeLeavingOut: (people: string[]) => Promise<void> = async () => {};

  private constructor(
    private keys: Membership,
    readonly signer: Signer,
    private readonly relays: Relays,
    private readonly save: (keys: Membership) => void | Promise<void>,
  ) {
    this.cid = communityId(keys.owner, hexToBytes(keys.salt));
  }

  // ── Making, joining and opening ──

  /** `owner` signs with the organization's own key, which nobody uses day to day. */
  static async create(
    name: string,
    owner: Signer,
    relays: Relays,
    urls: string[],
    save?: Save,
  ): Promise<Org> {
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
      save,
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

  /** `save` gets the membership each time it changes: with it, a stopped removal goes on after a restart. */
  static async open(
    keys: Membership,
    signer: Signer,
    relays: Relays,
    save: Save = () => {},
  ): Promise<Org> {
    const org = new Org({ ...keys }, signer, relays, save);
    org.me = await signer.getPublicKey();
    return org;
  }

  static async invitations(signer: Signer, relays: Relays): Promise<Invitation[]> {
    const me = await signer.getPublicKey();
    const found = await queryAll(relays, { kinds: [WRAP], "#p": [me], "#k": ["3313"] });
    const read = await Promise.all(found.map((e) => readInvitation(e, signer).catch(() => null)));
    // Newest keys first, and only one for each organization and sender.
    const seen = new Set<string>();
    return read
      .filter((i) => i !== null)
      .sort((a, b) => b.bundle.epoch - a.bundle.epoch || b.at - a.at)
      .filter(({ from, bundle }) => {
        const which = `${from}:${bundle.owner}:${bundle.salt}`;
        return !seen.has(which) && seen.add(which);
      });
  }

  /** Checks it's really that owner's organization before joining. */
  static async join(
    { bundle }: Invitation,
    signer: Signer,
    relays: Relays,
    save?: Save,
  ): Promise<Org> {
    const { creator, label, ...keys } = bundle;
    const org = await Org.open(keys, signer, relays, save);
    const editions = await org.editions();
    if (!editions.length)
      throw new Error("The organization can't be reached right now. Try again.");
    const real = editions.some(
      (e) => e.eid === bytesToHex(org.cid) && (keys.epoch > 0 || e.signer === keys.owner),
    );
    if (!real || !editions.some((e) => e.signer === keys.owner))
      throw new Error("This invitation isn't from the organization it names.");
    await org.sync().catch((e: unknown) => {
      if (!(e instanceof RemovedError) || org.roster.banned.has(org.me)) throw e;
      throw new Error("This invitation is too old. Ask for a new one.");
    });
    if (org.roster.banned.has(org.me)) throw new RemovedError();
    if (labelled(label)?.bot && org.roster.grants.get(org.me)?.length)
      throw new Error("This key has a role in the organization, so it can't come in as a bot.");
    await org.say("join", creator ? [["invite", creator, label ?? ""]] : []);
    await org.sync();
    return org;
  }

  /** Which organization these keys, or an invitation, are for. */
  static idOf = ({ owner, salt }: Pick<Membership, "owner" | "salt">): string =>
    bytesToHex(communityId(owner, hexToBytes(salt)));

  /** Is this Karm's, rather than another Concord app's? Undefined if the relays don't have it. */
  static async isKarms(
    keys: Membership,
    signer: Signer,
    relays: Relays,
  ): Promise<boolean | undefined> {
    const org = await Org.open(keys, signer, relays);
    const editions = await org.editions();
    if (!editions.length) return undefined;
    return !!foldRoster(org.cid, keys.owner, editions).metadata()?.custom?.["karm/org"];
  }

  /** What to keep on this device, secret. */
  membership = (): Membership => ({ ...this.keys });

  // ── What's in it ──

  get roster(): Roster {
    if (!this.known) throw new Error("Not read yet.");
    return this.known;
  }
  /** It has been read since it was opened. */
  get ready(): boolean {
    return !!this.known;
  }
  get epoch(): number {
    return this.keys.epoch;
  }
  get id(): string {
    return bytesToHex(this.cid);
  }
  /** Where news about the organization itself arrives, not its projects. They change with the keys. */
  addresses(): string[] {
    const next = this.group("concord/base-rekey-pseudonym", this.keys, this.epoch + 1);
    return [this.keys.controlPk, this.group("concord/guestbook").pk, next.pk];
  }
  get name(): string {
    return this.known?.metadata()?.name ?? this.keys.name;
  }
  members = (): Member[] => [...this.guests.values()];
  /** Left by themselves, and can read until the keys are renewed. */
  left = (): Member[] => [...this.gone.values()];
  /** Whose work in a project still counts, though they're no longer in the organization. */
  former(project: string): Former[] {
    const all = new Map(this.leftOut(project).map((f) => [f.pubkey, f]));
    for (const m of [...this.gone.values(), ...this.out.values()]) all.set(m.pubkey, m);
    return [...all.values()].filter((f) => !this.guests.has(f.pubkey));
  }
  /** Each time somebody was left out of a project, oldest first. Also those who came back since. */
  leftOut = (project: string): Former[] => [
    ...formerOn(this.channel(project)),
    ...this.justLeftOut(),
  ];
  /** Who had the keys before these, and wasn't sent these. */
  private justLeftOut(): Former[] {
    const { given, epoch } = this.keys;
    const until = Math.floor((given?.at ?? 0) / 1000);
    return (given?.former ?? []).map((m) => ({ ...m, until, epoch }));
  }
  can = (what: bigint, who = this.me): boolean => this.roster.can(who, what);
  projects = (): Channel[] => this.roster.channels().filter((c) => c.custom?.["karm/project"]);

  /** A removal or new keys that stopped halfway. Going on with it takes signatures. */
  get interrupted(): boolean {
    const { removing, root, unfinished } = this.keys;
    return !!unfinished || (!!removing && removing.root !== root);
  }

  /** Bring this member up to date, and go on with what was interrupted unless told not to. */
  async sync(goOn = true): Promise<void> {
    await this.catchUp();
    if (this.finishing || (!goOn && this.interrupted)) return;
    const { removing } = this.keys;
    // Stopped halfway, or somebody else's keys won and those people were sent them.
    if (removing && removing.root !== this.keys.root) await this.finishRemoving();
    else await this.finishRenewal();
    await this.inviteAgain();
    await this.sayBotsAgain();
  }

  /**
   * An admin's app from before there were bots renewed the keys: it passed them
   * on as plain members, so people who come later couldn't tell, and they'd
   * stay when their person goes. Both of them say it again, once.
   */
  private async sayBotsAgain(): Promise<void> {
    // Its person is gone and it was still sent these keys. Said aloud, any admin's app renews them, also an older one.
    if (this.gone.get(this.me)?.bot && !this.hasLeft) return await this.say("leave");
    for (const { pubkey, computerOf: person, computerName = "" } of this.bots()) {
      if (this.botsNamed.has(pubkey) || this.botsSaid.has(`${this.me} ${pubkey}`)) continue;
      if (this.me === person) await this.vouch(pubkey);
      else if (this.me === pubkey) await this.say("join", [["invite", person, BOT + computerName]]);
      else continue;
      this.botsSaid.add(`${this.me} ${pubkey}`);
    }
  }
  private bots = () =>
    this.members().filter((m): m is Member & { computerOf: string } => !!m.bot && !!m.computerOf);

  private async catchUp(): Promise<void> {
    if (this.removed) throw new RemovedError();
    await this.settleRace();
    const { prior, owner } = this.keys;
    // Just opened: what isn't under the new keys yet is still under the ones before.
    if (!this.known && prior) this.known = foldRoster(this.cid, owner, await this.editions(prior));
    for (;;) {
      const editions = await this.editions();
      this.onControl = new Set(editions.map((e) => e.id));
      this.known = foldRoster(this.cid, this.keys.owner, editions, this.known);
      // The key may have come with a promotion.
      if (!this.keys.controlRoot) await this.takeStaffKey();
      await this.readMembers();
      if (!(await this.followRekey())) return;
    }
  }

  private async keep(changes: Partial<Membership>): Promise<void> {
    this.keys = { ...this.keys, ...changes };
    await this.save(this.membership());
  }

  // ── Changing it ──

  async invite(person: string, label?: string): Promise<void> {
    // Always from the newest keys: an old one lets somebody into nothing.
    await this.sync();
    if (this.somebodys) throw new Error("A bot can't invite anyone.");
    if (this.roster.banned.has(person))
      throw new Error("They were removed. Let them back in first.");
    const others = (this.keys.invited ?? []).filter((i) => i.pubkey !== person);
    await this.keep({ invited: [...others, { pubkey: person, label, root: this.keys.root }] });
    await this.sendInvitation(person, label);
  }

  private async sendInvitation(person: string, label?: string): Promise<void> {
    const { salt, root, epoch, controlPk, ...rest } = this.keys;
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
  async inviteComputer(pubkey: string, name: string): Promise<void> {
    await this.sync();
    if (this.somebodys) throw new Error("A bot can't bring in computers.");
    await this.vouch(pubkey);
    await this.invite(pubkey, COMPUTER + name);
  }
  private vouch = (computer: string) => this.write(MY_COMPUTER, "", [["p", computer]]);

  /**
   * Let this person's own bot in. Needs nobody's permission, except after an
   * admin took one of theirs out: then an admin has to let it back in, also if
   * it comes with another key.
   */
  async inviteBot(pubkey: string, name: string): Promise<void> {
    await this.sync();
    if (this.somebodys) throw new Error("A bot can't bring in other bots.");
    if (this.roster.grants.get(pubkey)?.length)
      throw new Error("This key has a role in the organization, so it can't be a bot.");
    if (this.removedBots().some((b) => b.computerOf === this.me))
      throw new Error("An admin took your bot out. Ask them to let it back in.");
    await this.vouch(pubkey);
    await this.invite(pubkey, BOT + utf8(name, 40));
  }
  /** Taken out by an admin, and not let back in. */
  removedBots(): Member[] {
    const all = new Map<string, Member>();
    for (const m of [...this.out.values(), ...this.projects().flatMap((p) => this.former(p.id))])
      if (m.bot && this.roster.banned.has(m.pubkey)) all.set(m.pubkey, m);
    // Those who went with their person come back with them, or not at all.
    return [...all.values()].filter((m) => !this.roster.banned.has(m.computerOf!));
  }
  /** It's no longer this person's. Out at once for everybody; an admin's app then renews the keys. */
  async withdrawBot(pubkey: string): Promise<void> {
    await this.sync();
    const here = this.guests.get(pubkey);
    // Also one that never came in.
    if (here ? here.computerOf !== this.me : !this.vouchedFor.has(`${pubkey} ${this.me}`))
      throw new Error("That isn't your bot.");
    await this.keep({ invited: (this.keys.invited ?? []).filter((i) => i.pubkey !== pubkey) });
    await this.write(MY_COMPUTER, "gone", [["p", pubkey]]);
    await this.sync();
  }

  /** The keys changed before some of the people we invited came in: theirs let them into nothing now. */
  private async inviteAgain(): Promise<void> {
    const { invited = [], given, root } = this.keys;
    const { banned } = this.roster;
    const still = invited.filter(
      ({ pubkey: p }) =>
        !given?.members.some((m) => m.pubkey === p) && !banned.has(p) && !this.gone.has(p),
    );
    const late = still.filter((i) => i.root !== root && !this.guests.has(i.pubkey));
    for (const { pubkey, label } of late) {
      if (labelled(label)) await this.vouch(pubkey);
      await this.sendInvitation(pubkey, label);
    }
    if (late.length || still.length !== invited.length)
      await this.keep({ invited: still.map((i) => ({ ...i, root })) });
  }

  async addRole(name: string, rank: string, permissions: bigint): Promise<string> {
    await this.sync();
    this.mayGive(rank, permissions);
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
    if (this.guests.get(member)?.computerOf) throw new Error("A bot can only be a member.");
    // On its way in as one. That's only somebody's word, so it doesn't count against someone who
    // is here, or whom this admin invited as a person. A bot doesn't come in with a role (`join`).
    const invited = this.keys.invited?.some((i) => i.pubkey === member && !labelled(i.label));
    if (
      !invited &&
      !this.guests.has(member) &&
      [...this.vouchedFor].some((v) => v.startsWith(`${member} `))
    )
      throw new Error("Somebody is bringing this key in as their bot, so it can't have a role.");
    const had = this.roster.grants.get(member) ?? [];
    if (had.some((id) => !roles.includes(id)))
      throw new Error("Taking a role away isn't built yet: it has to keep what they decided.");
    const given = roles.map((id) => {
      const role = this.roster.roles.get(id);
      if (!role) throw new Error("This role doesn't exist any more.");
      this.mayGive(role.rank);
      return role;
    });
    const { controlRoot, epoch } = this.staffKeys();
    // Only for those who have something to write with it.
    const staff = !!(given.reduce((sum, x) => sum | x.permissions, this.roster.everyone) & STAFF);
    const body = base64.encode(concatBytes(u64(epoch), hexToBytes(controlRoot)));
    await this.edit(VSK.GRANT, grantAt(this.cid, member), {
      member,
      role_ids: roles,
      ...(staff ? { control_wrap: await this.signer.nip44Encrypt(member, body) } : {}),
    });
    await this.sync();
  }
  /** Everyone else's app would ignore it, so say so here. */
  private mayGive(rank: string, permissions = 0n): void {
    if (this.me === this.keys.owner) return;
    const held = this.roster.above(this.me, rank);
    if (!(held & CAN.MANAGE_ROLES) || permissions & ~held)
      throw new Error("You can only give roles below your own. An owner can give this one.");
  }

  async addProject(name: string, project: Record<string, unknown> = {}): Promise<Channel> {
    await this.sync();
    if (!this.can(CAN.MANAGE_CHANNELS))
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

  /** Change a project's name, or what Karm keeps on it. The rest stays as it is. */
  async changeProject(
    id: string,
    { name, ...project }: { name?: string } & Record<string, unknown>,
  ): Promise<Channel> {
    await this.sync();
    if (!this.can(CAN.MANAGE_CHANNELS))
      throw new Error("Only an owner or an admin can change a project.");
    this.channel(id);
    const old = JSON.parse(this.roster.heads.get(id)!.content) as Record<string, unknown>;
    const custom = (old.custom ?? {}) as Record<string, object>;
    await this.edit(VSK.CHANNEL, id, {
      ...old,
      ...(name === undefined ? {} : { name: utf8(name, 64) }),
      custom: { ...custom, "karm/project": { ...custom["karm/project"], ...project } },
    });
    await this.sync();
    return this.channel(id);
  }

  /** For everyone in it. Its cards stay on the relays, but nobody's app shows them any more. */
  async deleteProject(id: string): Promise<void> {
    await this.sync();
    if (!this.can(CAN.MANAGE_CHANNELS))
      throw new Error("Only an owner or an admin can delete a project.");
    // Somebody else was first, or it's the second try.
    if (this.roster.isDeleted(id)) return;
    this.channel(id);
    const old = JSON.parse(this.roster.heads.get(id)!.content) as Record<string, unknown>;
    await this.edit(VSK.CHANNEL, id, { ...old, deleted: true });
    await this.sync();
  }

  /**
   * Remove people for good, with their computers. Everyone left is sent new
   * keys, so nothing written from now on can be read with the old ones.
   */
  async remove(people: string[]): Promise<string[]> {
    await this.sync();
    const { roster } = this;
    // Both: new keys also have to go on every project, or older cards can't be read any more.
    if (!this.can(CAN.BAN | CAN.MANAGE_CHANNELS))
      throw new Error("Only an owner or an admin can remove people.");
    const out = this.withComputers(people);
    for (const p of out) {
      if (!roster.outranks(this.me, p))
        throw new Error("You can't remove an owner or another admin.");
      if (roster.rankOf(p) !== undefined)
        throw new Error(
          "Removing someone who has a role isn't built yet: it has to keep what they decided.",
        );
    }
    const { removing } = this.keys;
    await this.keep({
      removing: {
        ban: [...new Set([...(removing?.ban ?? []), ...out])],
        left: removing?.left ?? [],
      },
    });
    await this.finishRemoving();
    return out;
  }
  withComputers = (people: string[]): string[] => [
    ...new Set([
      ...people,
      ...[...this.members(), ...this.left()]
        .filter((m) => m.computerOf && people.includes(m.computerOf))
        .map((m) => m.pubkey),
    ]),
  ];

  /** Renew the keys after people left by themselves, so they can't read on. They may come back. */
  async shutOutLeavers(): Promise<void> {
    await this.sync();
    if (!this.gone.size) return;
    if (!this.can(CAN.BAN | CAN.MANAGE_CHANNELS))
      throw new Error("Only an owner or an admin can renew the keys.");
    const { removing } = this.keys;
    await this.keep({ removing: { ban: removing?.ban ?? [], left: [...this.gone.keys()] } });
    await this.finishRemoving();
  }

  /** Lift a removal. They still need a new invitation. */
  async letBackIn(people: string[]): Promise<void> {
    await this.sync();
    if (!this.can(CAN.BAN)) throw new Error("Only an owner or an admin can let people back in.");
    const { removing } = this.keys;
    if (removing)
      await this.keep({
        removing: { ...removing, ban: removing.ban.filter((p) => !people.includes(p)) },
      });
    const banned = [...this.roster.banned].filter((p) => !people.includes(p));
    await this.edit(VSK.BANLIST, banlistAt(this.cid), banned);
    await this.sync();
  }

  /** Until they're all on the list and none of them was sent the keys everyone uses, whoever else was at it too. */
  private async finishRemoving(): Promise<void> {
    this.finishing = true;
    let told = false;
    try {
      for (let round = 0; round < 8; round++) {
        await this.catchUp();
        const { removing, given, root } = this.keys;
        if (!removing) return;
        if (!this.can(CAN.BAN | CAN.MANAGE_CHANNELS))
          return await this.keep({ removing: undefined });
        const { banned } = this.roster;
        const missing = removing.ban.filter((p) => !banned.has(p));
        const out = new Set([...removing.ban, ...removing.left]);
        if (
          removing.root === root &&
          !missing.length &&
          !given?.members.some((m) => out.has(m.pubkey))
        )
          return await this.finishRenewal();
        if (!told) await this.beforeLeavingOut([...new Set([...out, ...this.gone.keys()])]);
        told = true;
        if (missing.length) {
          await this.edit(VSK.BANLIST, banlistAt(this.cid), [...banned, ...missing]);
          await this.catchUp();
          // Another admin's list won: put ours on top of it.
          if (missing.some((p) => !this.roster.banned.has(p))) continue;
        }
        await this.finishRenewal();
        await this.renewKeys(out);
      }
    } finally {
      this.finishing = false;
    }
    throw new Error("Other admins are changing the organization too. Try again in a moment.");
  }

  // ── A project's own keys ──

  private channel(id: string): Channel {
    const found = this.roster.channels().find((c) => c.id === id);
    if (!found) throw new Error("This project isn't in the organization any more.");
    return found;
  }
  /** Its key now, then the earlier ones, which people who joined later are given too. */
  projectKeys(id: string): { epoch: number; key: GroupKey }[] {
    const history = this.historyOf(this.channel(id));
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
  /** With the keys right before these, which whoever renewed them may not have added yet. */
  private historyOf(c: Channel): [number, string][] {
    const { prior } = this.keys;
    if (!prior || c.private || c.history.some(([epoch]) => epoch === prior.epoch)) return c.history;
    const old = groupKey("concord/channel", hexToBytes(prior.root), hexToBytes(c.id), prior.epoch);
    return [...c.history, [prior.epoch, bytesToHex(old.sk)]];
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
    const events = await queryAll(this.relays, { kinds: [WRAP], authors: [address] });
    return events.flatMap((e) => open(e, address, key, form) ?? []);
  }
  private group = (label: string, { root, epoch }: Base = this.keys, at = epoch) =>
    groupKey(label, hexToBytes(root), this.cid, at);

  private async editions(of: Base & { controlPk: string } = this.keys): Promise<Edition[]> {
    const opened = await this.read(of.controlPk, this.group("concord/control", of), PLAIN_SEAL);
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
    const { given, owner, epoch } = this.keys;
    const rumors = (await this.read(guestbook.pk, guestbook, SEAL))
      .map((o) => o.rumor)
      .filter((r) => {
        const at = timeOf(r);
        return at !== null && at <= Date.now() + 3_600_000;
      });

    type State = { at: number; own: boolean; id: string; here: boolean };
    const latest = new Map<string, State>();
    const note = (who: string, s: State) => {
      const old = latest.get(who);
      if (!old || s.at > old.at || (s.at === old.at && (s.own === old.own ? s.id < old.id : s.own)))
        latest.set(who, s);
    };
    const computers = new Map<string, Member>();
    this.botsNamed = new Set();
    this.botsSaid = new Set();
    const known = (m: Member) => {
      if (m.computerOf) computers.set(m.pubkey, m);
    };

    // Who was sent these keys, then the list whoever made them wrote for newcomers.
    for (const m of given?.members ?? []) {
      note(m.pubkey, { at: given!.at, own: false, id: "", here: true });
      known(m);
    }
    for (const m of given?.gone ?? []) {
      note(m.pubkey, { at: given!.at, own: false, id: "", here: false });
      known(m);
    }
    const lists = rumors.filter((r) => r.kind === 3312 && this.roster.can(r.pubkey, CAN.BAN));
    const by =
      given?.by ??
      lists.sort((a, b) => timeOf(a)! - timeOf(b)! || (a.pubkey < b.pubkey ? -1 : 1))[0]?.pubkey;
    const parts = new Map<string, Set<string>>();
    this.everyoneKnown = epoch === 0 || !!given;
    for (const r of lists.filter((x) => x.pubkey === by)) {
      const [, id = "", i = "", n = ""] = tag(r, "snap") ?? [];
      const have = (parts.get(id) ?? new Set()).add(i);
      parts.set(id, have);
      if (have.size === Number(n)) this.everyoneKnown = true;
      for (const who of listOf(r.content))
        if (typeof who === "string")
          note(who, { at: timeOf(r)!, own: false, id: r.id, here: true });
      for (const row of listOf(tag(r, COMPUTERS_TAG)?.[1] ?? "[]"))
        if (Array.isArray(row) && row.every((x) => typeof x === "string"))
          known({ pubkey: row[0], computerOf: row[1], computerName: row[2] });
      for (const row of listOf(tag(r, BOTS_TAG)?.[1] ?? "[]"))
        if (Array.isArray(row) && row.every((x) => typeof x === "string")) {
          known({ pubkey: row[0], computerOf: row[1], computerName: row[2], bot: true });
          this.botsNamed.add(row[0]);
        }
    }

    // A computer is somebody's when both say so, or anyone could claim to be anyone's.
    const vouched = new Set<string>();
    /** When whoever it belongs to said it's no longer theirs. */
    const withdrawn = new Map<string, number>();
    for (const r of rumors
      .filter((x) => x.kind === MY_COMPUTER)
      .sort((a, b) => timeOf(a)! - timeOf(b)! || (a.id < b.id ? -1 : 1))) {
      const which = `${tag(r, "p")?.[1]}:${r.pubkey}`;
      if (r.content === "gone") withdrawn.set(which, timeOf(r)!);
      else {
        vouched.add(which);
        this.botsSaid.add(`${r.pubkey} ${tag(r, "p")?.[1]}`);
        withdrawn.delete(which);
      }
    }
    const claims = new Set<string>();
    for (const r of rumors) {
      if (r.kind !== 3306 || !["join", "leave"].includes(r.content)) continue;
      note(r.pubkey, { at: timeOf(r)!, own: true, id: r.id, here: r.content === "join" });
      const [, person, label] = tag(r, "invite") ?? [];
      const as = labelled(label);
      if (!person || !as) continue;
      if (as.bot) this.botsSaid.add(`${r.pubkey} ${r.pubkey}`);
      if (vouched.has(`${r.pubkey}:${person}`))
        known({
          pubkey: r.pubkey,
          computerOf: person,
          computerName: as.name,
          ...(as.bot ? { bot: true } : {}),
        });
      else claims.add(r.pubkey);
    }
    for (const m of computers.values()) {
      const at = withdrawn.get(`${m.pubkey}:${m.computerOf}`);
      if (at !== undefined) note(m.pubkey, { at, own: true, id: "", here: false });
    }

    this.vouchedFor = new Set(
      [...vouched].filter((v) => !withdrawn.has(v)).map((v) => v.replace(":", " ")),
    );
    this.somebodys = computers.has(this.me) || claims.has(this.me);
    const last = rumors
      .filter((r) => r.kind === 3306 && r.pubkey === this.me)
      .sort((a, b) => timeOf(b)! - timeOf(a)!)[0];
    this.hasLeft = last?.content === "leave";

    const { banned, grants } = this.roster;
    // Whoever has a role is in it, whatever the guestbook says.
    const always = new Set([owner, ...grants.keys()]);
    const present = (who: string) =>
      !banned.has(who) && (always.has(who) || !!latest.get(who)?.here);
    this.guests = new Map();
    this.gone = new Map();
    this.out = new Map();
    for (const pubkey of new Set([...always, ...latest.keys()])) {
      const member = computers.get(pubkey) ?? { pubkey };
      if (claims.has(pubkey) && !member.computerOf) continue;
      if (banned.has(pubkey)) {
        this.out.set(pubkey, member);
        continue;
      }
      // Nor can a bot have bots.
      const theirs = member.computerOf;
      if (present(pubkey) && (!theirs || (present(theirs) && !computers.has(theirs))))
        this.guests.set(pubkey, member);
      // Somebody removed takes their computers along; somebody who left leaves work behind.
      // A bot that still was sent these keys has to be shut out too.
      else if (!theirs || !banned.has(theirs) || member.bot) this.gone.set(pubkey, member);
    }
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

  private say = (content: "join" | "leave", tags: string[][] = []) =>
    this.write(3306, content, tags);
  private async write(kind: number, content: string, tags: string[][]): Promise<void> {
    const key = this.group("concord/guestbook");
    const { created_at, ms } = timed();
    const s = await seal(this.signer, { kind, content, tags: [...tags, ms], created_at }, key);
    await this.relays.publish(wrap(s.seal, streamOf(key)));
  }

  /** Their computers leave with them. An admin's app then keeps their cards and renews the keys. */
  async leave(): Promise<void> {
    await this.sync();
    if (this.me === this.keys.owner || this.roster.grants.get(this.me)?.length)
      throw new Error("Leaving while you have a role isn't built yet.");
    await this.say("leave");
    this.removed = true;
  }

  // ── New keys for everyone who stays (CORD-06) ──

  /** Going on with one we started and didn't get out completely, rather than sending a second one. */
  private async renewKeys(without: Set<string>): Promise<void> {
    const { keys, cid } = this;
    this.staffKeys();
    if (this.roster.channels().some((c) => c.private))
      throw new Error("Private projects aren't built yet.");
    if (!this.everyoneKnown)
      throw new Error("The list of members isn't complete yet. Try again in a moment.");
    // Whoever made the keys we have now may not have got to it, and we only remember one step back.
    await this.keepOldKeys();
    await this.catchUp();
    if (this.keys.root !== keys.root) return;
    const { roster } = this;
    const epoch = keys.epoch + 1;
    const at = this.group("concord/base-rekey-pseudonym", keys, epoch);
    const sent = (await this.rekeys(keys)).get(this.me) ?? [];
    const locator = (who: string) => recipientLocator(this.me, who, ZERO, epoch);
    const already = new Map(sent.flatMap(blobsOf).map((b) => [b.locator, b.wrapped]));
    const ours = already.get(locator(this.me));
    const old = ours ? await this.openBlob(this.me, ours, epoch) : undefined;
    const root = old ? hexToBytes(old.root) : random32();
    const controlRoot = old?.controlRoot ? hexToBytes(old.controlRoot) : random32();
    const control = groupKey("concord/control-signer", controlRoot, cid, epoch);

    // Ourselves first: that's how we find these keys again.
    const stay = [...new Set([this.me, keys.owner, ...this.guests.keys()])].filter(
      (who) => !without.has(who),
    );
    const blobs: Blob[] = [];
    for (const who of stay) {
      if (already.has(locator(who))) continue;
      const staff = who === keys.owner || roster.isStaff(who);
      const body = concatBytes(
        ZERO,
        u64(epoch),
        root,
        hexToBytes(control.pk),
        staff ? controlRoot : new Uint8Array(),
      );
      blobs.push({
        locator: locator(who),
        wrapped: await this.signer.nip44Encrypt(who, base64.encode(body)),
      });
    }
    const have = new Set(sent.map((c) => Number(tag(c, "chunk")?.[1])));
    const declared = Math.max(0, ...sent.map((c) => Number(tag(c, "chunk")?.[2])));
    const more = Math.ceil(blobs.length / BLOBS_PER_EVENT);
    const total = Math.max(declared, have.size + more);
    const cites = roster.citation(this.me);
    if (this.keys.removing)
      await this.keep({ removing: { ...this.keys.removing, root: bytesToHex(root) } });
    for (let i = 1; i <= total; i++) {
      if (have.has(i)) continue;
      const tags = [
        ["scope", zeroHex],
        ["newepoch", String(epoch)],
        ["prevepoch", String(keys.epoch)],
        ["prevcommit", epochCommitment(keys.epoch, hexToBytes(keys.root))],
        ["chunk", String(i), String(total)],
        ...(cites ? [cites] : []),
      ];
      const content = JSON.stringify(blobs.splice(0, BLOBS_PER_EVENT));
      const s = await seal(this.signer, { kind: 3303, content, tags, created_at: now() }, at);
      await this.relays.publish(wrap(s.seal, streamOf(at)));
    }
    // Take them the way everyone does: another admin's may have won meanwhile.
    await this.catchUp();
    await this.finishRenewal();
  }

  /** The keys are out. Now what everyone has to know, under them, signed as it was. */
  private async finishRenewal(): Promise<void> {
    const { controlRoot, epoch, unfinished, given } = this.keys;
    if (!unfinished || !controlRoot || !given) return;
    const read = this.group("concord/control");
    const signer = groupKey("concord/control-signer", hexToBytes(controlRoot), this.cid, epoch);
    for (const head of this.roster.heads.values())
      if (!this.onControl.has(head.id))
        await this.relays.publish(wrap(head.opened.seal, { signer, read }));
    await this.keepOldKeys();
    const guestbook = this.group("concord/guestbook");
    const created_at = Math.floor(given.at / 1000);
    const chunks = Math.ceil(given.members.length / MEMBERS_PER_EVENT);
    const snap = bytesToHex(random32());
    for (let i = 0; i < chunks; i++) {
      const some = given.members.slice(i * MEMBERS_PER_EVENT, (i + 1) * MEMBERS_PER_EVENT);
      const computers = some
        .filter((m) => m.computerOf)
        .map((m) => ({ bot: !!m.bot, row: [m.pubkey, m.computerOf, m.computerName ?? ""] }));
      const rows = (bot: boolean) =>
        JSON.stringify(computers.filter((c) => c.bot === bot).map((c) => c.row));
      const tags = [
        ["snap", snap, String(i + 1), String(chunks)],
        [COMPUTERS_TAG, rows(false)],
        [BOTS_TAG, rows(true)],
      ];
      const content = JSON.stringify(some.map((m) => m.pubkey));
      const s = await seal(this.signer, { kind: 3312, content, tags, created_at }, guestbook);
      await this.relays.publish(wrap(s.seal, streamOf(guestbook)));
    }
    await this.keep({ unfinished: undefined });
    await this.catchUp();
  }

  /** Without the earlier keys on it, whoever joins later couldn't read what was there before. */
  private async keepOldKeys(): Promise<void> {
    for (const c of this.roster.channels()) {
      const history = this.historyOf(c);
      const leftOut = c.custom?.["karm/project"] ? this.justLeftOut() : [];
      const there = new Set(formerOn(c).map((f) => `${f.pubkey} ${f.until}`));
      // Of two people who renewed the keys at once, each only wrote down who they removed.
      if (history === c.history && leftOut.every((f) => there.has(`${f.pubkey} ${f.until}`)))
        continue;
      const old = JSON.parse(this.roster.heads.get(c.id)!.content) as Record<string, unknown>;
      const custom = old.custom as Record<string, unknown> | undefined;
      // Somebody can be taken out more than once. Readers that only know of one take the last.
      const rows = [...formerOn(c), ...leftOut.filter((f) => !there.has(`${f.pubkey} ${f.until}`))]
        .slice(-MOST)
        .map((f) => [
          f.pubkey,
          f.until,
          f.computerOf ?? "",
          f.computerName ?? "",
          f.bot ? "bot" : "",
          ...(f.epoch === undefined ? [] : [f.epoch]),
        ]);
      await this.edit(VSK.CHANNEL, c.id, {
        ...old,
        history: history.slice(-MOST),
        ...(rows.length ? { custom: { ...custom, [FORMER]: rows } } : {}),
      });
    }
  }

  /** Everything sent to renew these keys, by who sent it. Not judged yet. */
  private async rekeys(from: Base): Promise<Map<string, Rumor[]>> {
    const epoch = from.epoch + 1;
    const at = this.group("concord/base-rekey-pseudonym", from, epoch);
    const sets = new Map<string, Rumor[]>();
    for (const { rumor: r } of await this.read(at.pk, at, SEAL)) {
      const is = (name: string, value: string) => tag(r, name)?.[1] === value;
      if (
        r.kind === 3303 &&
        is("scope", zeroHex) &&
        is("newepoch", String(epoch)) &&
        is("prevepoch", String(from.epoch)) &&
        is("prevcommit", epochCommitment(from.epoch, hexToBytes(from.root)))
      )
        sets.set(r.pubkey, [...(sets.get(r.pubkey) ?? []), r]);
    }
    return sets;
  }

  /** The new keys that count, lowest first: everyone picks the same when two people renewed them at once. */
  private async renewals(from: Base, roster: Roster) {
    const { me } = this;
    const { owner } = this.keys;
    const epoch = from.epoch + 1;
    const found: (NewKeys & { by: string; at: number; sentTo: (who: string) => boolean })[] = [];
    let leftOut = false;
    for (const [by, chunks] of await this.rekeys(from)) {
      if (!roster.can(by, CAN.BAN)) continue;
      const cited = (r: Rumor) => {
        const vac = tag(r, "vac");
        return (
          !!vac && roster.citationHolds(by, { eid: vac[1], version: Number(vac[2]), hash: vac[3] })
        );
      };
      if (by !== owner && !chunks.every(cited)) continue;
      const total = Math.max(...chunks.map((c) => Number(tag(c, "chunk")?.[2])));
      const have = new Set(chunks.map((c) => Number(tag(c, "chunk")?.[1])));
      if (!Number.isSafeInteger(total) || total < 1 || total > 1000) continue;
      // Part of it proves nothing: wait for the rest.
      if (!Array.from({ length: total }, (_, i) => i + 1).every((i) => have.has(i))) continue;
      const blobs = new Map(chunks.flatMap(blobsOf).map((b) => [b.locator, b.wrapped]));
      const blobFor = (who: string) => blobs.get(recipientLocator(by, who, ZERO, epoch));
      // Nobody may leave out an owner, or someone they couldn't remove.
      const kept = [owner, ...roster.grants.keys()].every(
        (who) => who === by || blobFor(who) || roster.outranks(by, who),
      );
      if (!blobs.size || !kept) continue;
      const mine = blobFor(me);
      if (!mine) {
        leftOut ||= roster.outranks(by, me);
        continue;
      }
      const got = await this.openBlob(by, mine, epoch).catch(() => null);
      const at = Math.max(...chunks.map((c) => c.created_at)) * 1000;
      if (got) found.push({ ...got, by, at, sentTo: (who) => !!blobFor(who) });
    }
    return { found: found.sort((a, b) => (a.root < b.root ? -1 : 1)), leftOut };
  }

  private async adopt(
    to: Awaited<ReturnType<Org["renewals"]>>["found"][number],
    prior: NonNullable<Membership["prior"]>,
  ): Promise<void> {
    const { removing, root: before } = this.keys;
    await this.keep({
      root: to.root,
      epoch: prior.epoch + 1,
      controlPk: to.controlPk,
      controlRoot: to.controlRoot,
      prior,
      given: {
        by: to.by,
        at: to.at,
        members: prior.members.filter((m) => to.sentTo(m.pubkey)),
        former: [...prior.members, ...(prior.gone ?? [])].filter((m) => !to.sentTo(m.pubkey)),
        gone: prior.gone?.filter((m) => to.sentTo(m.pubkey)),
      },
      unfinished: to.by === this.me || undefined,
      // The keys we made for it are what these came after, so it's settled.
      removing: removing?.root === before && before === prior.root ? undefined : removing,
    });
  }

  /** Did someone renew the keys? Take ours, or learn that there's none for us. */
  private async followRekey(): Promise<boolean> {
    const { root, epoch, controlPk } = this.keys;
    const { found, leftOut } = await this.renewals(this.keys, this.roster);
    if (found.length) {
      const gone = [...this.gone.values(), ...this.out.values()];
      await this.adopt(found[0], { root, epoch, controlPk, members: this.members(), gone });
      return true;
    }
    if (leftOut) {
      this.removed = true;
      throw new RemovedError();
    }
    return false;
  }

  /**
   * Two people renewed the keys at once, and we took the ones that lost, maybe
   * because the others weren't there yet. Move over to those everyone settles on.
   */
  private async settleRace(): Promise<void> {
    const { prior, given, root, owner } = this.keys;
    if (!prior || !given) return;
    const editions = await this.editions(prior);
    if (!editions.length) return;
    const before = foldRoster(this.cid, owner, editions);
    const { found } = await this.renewals(prior, before);
    const [best] = found;
    // Only ever down, unless whoever made ours turns out to have had no right to.
    if (!best || best.root === root || (best.root > root && before.can(given.by, CAN.BAN))) return;
    const lost = this.known;
    await this.adopt(best, prior);
    this.known = before;
    if (!best.controlRoot || !lost) return;
    // What we added on the losing side, and nobody on this one knows of.
    const now = await this.editions();
    const there = new Set([...before.heads.keys(), ...now.map((e) => e.eid)]);
    const signer = groupKey(
      "concord/control-signer",
      hexToBytes(best.controlRoot),
      this.cid,
      this.keys.epoch,
    );
    for (const head of lost.heads.values())
      if (head.signer === this.me && !there.has(head.eid))
        await this.relays.publish(
          wrap(head.opened.seal, { signer, read: this.group("concord/control") }),
        );
  }

  private async openBlob(rotator: string, wrapped: string, epoch: number): Promise<NewKeys> {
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

const listOf = (text: string): unknown[] => {
  try {
    const v: unknown = JSON.parse(text);
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
};
const formerOn = (c: Channel): Former[] => {
  const rows = c.custom?.[FORMER];
  return (Array.isArray(rows) ? rows : []).flatMap((row: unknown) => {
    if (!Array.isArray(row)) return [];
    const [pubkey, until, computerOf, computerName, bot, epoch] = row as unknown[];
    if (typeof pubkey !== "string" || !Number.isSafeInteger(until)) return [];
    return [
      {
        pubkey,
        until: until as number,
        ...(Number.isSafeInteger(epoch) ? { epoch: epoch as number } : {}),
        ...(typeof computerOf === "string" && computerOf
          ? {
              computerOf,
              computerName: String(computerName ?? ""),
              ...(bot === "bot" ? { bot: true } : {}),
            }
          : {}),
      },
    ];
  });
};
const blobsOf = (r: Rumor) => listOf(r.content) as Blob[];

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
    at: rumor.created_at,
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
