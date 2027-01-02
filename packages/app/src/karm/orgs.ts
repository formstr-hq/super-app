/**
 * The account's organizations: Concord communities (packages/concord). This
 * device is in them as the signed-in account, straight over the relays, so it
 * needs no computer.
 *
 * Which ones, and their keys, are in the account's own encrypted list, the same
 * on all its devices. What only this device knows (a removal that stopped
 * halfway, who hasn't come in yet) is kept here, encrypted to the account too.
 *
 * "Personal" isn't one of them: it's everything that's in no organization.
 */
import {
  ADMIN,
  CAN,
  Org,
  OrgList,
  RemovedError,
  type Channel,
  type Invitation,
  type Left,
  type Member,
  type Membership,
  type Relays,
} from "@formstr/concord";
import {
  boardOf,
  copyBoard,
  keepWork,
  movedFrom,
  movedMark,
  type BoardBot,
} from "@formstr/concord/board";
import { SHARED_BOARD_RELAYS, signerManager } from "@formstr/core";
import { LocalSigner, type KanbanBoard } from "@formstr/kanban-team";
import { generateSecretKey, nip19 } from "nostr-tools";
import { useEffect, useMemo, useState } from "react";
import { create } from "zustand";

import { ConnectionLost } from "../ai/acp/jsonrpc";
import { lockKey, unlockKey } from "../auth/recoveryKey";
import { useAuthStore } from "../stores";
import { useSettingsStore } from "../stores/settingsStore";

import { karmRequest, useAgentStore } from "./agentStore";
import {
  columnsOn,
  columnsProblem,
  COLUMNS,
  inOrder,
  readColumns,
  withColumnChanges,
  type Column,
} from "./columns";
import { message } from "./projectParts";
import type { Project } from "./projects";
import {
  attachProject,
  coordinateOf,
  meIn,
  NotOnProjectError,
  openShared,
  setAccount,
  signer as accountSigner,
  teamRelays,
  teamSdk,
} from "./sharing";
import type { BoardSource } from "./useSharedProject";

export const PERSONAL = "personal";
const CHOSEN = "karm:organization";
const SOON_MS = 500;
const POLL_MS = 60_000;
/** Before asking the signer again, by ourselves, for what it refused or couldn't do. */
const ASK_AGAIN_MS = 3_600_000;
/** Before going on after anything else went wrong, like the connection. */
const TRY_AGAIN_MS = 300_000;

/** What went wrong because the signer refused or couldn't, and not for another reason. */
const bySigner = new WeakSet<object>();
const noting =
  <A extends unknown[], R>(ask: (...args: A) => Promise<R>) =>
  async (...args: A): Promise<R> => {
    try {
      return await ask(...args);
    } catch (e) {
      const problem = e instanceof Error ? e : new Error(message(e));
      bySigner.add(problem);
      throw problem;
    }
  };
const signer = {
  getPublicKey: noting(accountSigner.getPublicKey),
  signEvent: noting(accountSigner.signEvent),
  nip44Encrypt: noting(accountSigner.nip44Encrypt),
  nip44Decrypt: noting(accountSigner.nip44Decrypt),
};

const relays: Relays = {
  query: (filter) => teamRelays.querySync(SHARED_BOARD_RELAYS, filter),
  publish: (event) => teamRelays.publish(SHARED_BOARD_RELAYS, event),
};

interface OrgsState {
  /** Whose these are. */
  account: string | null;
  orgs: Org[];
  /** Goes up when something in one changed: they change in place. */
  version: number;
  loading: boolean;
  /** The list has been read, so one that isn't in it isn't ours. */
  loaded: boolean;
  problem: string | null;
  /** By organization: why it can't be brought up to date right now. */
  behind: Record<string, string>;
  invitations: Invitation[];
  /** Organizations we were taken out of since this was opened. */
  removedFrom: string[];
  /** The one being looked at, or `PERSONAL`. */
  chosen: string;
}
const EMPTY = {
  orgs: [],
  loading: false,
  loaded: false,
  problem: null,
  behind: {},
  invitations: [],
  removedFrom: [],
};
export const useOrgsStore = create<OrgsState>(() => ({
  account: null,
  version: 0,
  chosen: localStorage.getItem(CHOSEN) ?? PERSONAL,
  ...EMPTY,
}));
const { getState: get, setState: set } = useOrgsStore;

export function chooseOrg(id: string): void {
  localStorage.setItem(CHOSEN, id);
  set({ chosen: id });
}

export const orgIdOf = ({ bundle }: Invitation) => `${bundle.owner}:${bundle.salt}`;
const sameOrg = (i: Invitation, org: Org) => {
  const m = org.membership();
  return i.bundle.owner === m.owner && i.bundle.salt === m.salt;
};

// ── What's kept on this device ──

const fileOf = (account: string, id: string) => `karm-org:${account}:${id}`;
const filesOf = (account: string) =>
  Object.keys(localStorage).filter((k) => k.startsWith(`karm-org:${account}:`));
const keptOf = (account: string): Promise<Membership[]> =>
  Promise.all(
    filesOf(account).map((k) =>
      signer
        .nip44Decrypt(account, localStorage.getItem(k)!)
        .then((text) => [JSON.parse(text) as Membership])
        .catch(() => []),
    ),
  ).then((all) => all.flat());

const declinedOf = (account: string): string[] =>
  JSON.parse(localStorage.getItem(`karm-orgs-declined:${account}`) ?? "[]") as string[];
const invitationId = (i: Invitation) => `${orgIdOf(i)}:${i.from}:${i.at}`;

let list = new OrgList(signer, relays);
/** Those this account was in, by id. */
let ended = new Map<string, Left>();
/** Which are Karm's: other Concord apps make chat groups the same way. */
const karms = new Map<string, boolean>();
async function isKarms(keys: Membership): Promise<boolean | undefined> {
  const id = Org.idOf(keys);
  const known = karms.get(id) ?? (await Org.isKarms(keys, signer, relays));
  if (known !== undefined) karms.set(id, known);
  return known;
}
/** Let us in once already. After a removal the keys change, so a new one has newer keys. */
function isUsed({ bundle, at }: Invitation): boolean {
  const end = ended.get(Org.idOf(bundle));
  if (!end || bundle.epoch > end.epoch) return false;
  return bundle.epoch < end.epoch || at * 1000 <= end.at;
}

/** Keep an organization's keys: here at once, and in the account's list for its other devices. */
function keeper(account: string, idOf: () => string) {
  let last: Promise<unknown> = Promise.resolve();
  return (keys: Membership): Promise<void> => {
    const done = last.then(async () => {
      if (get().account !== account) return;
      localStorage.setItem(
        fileOf(account, idOf()),
        await signer.nip44Encrypt(account, JSON.stringify(keys)),
      );
    });
    last = done.catch(() => {});
    return done;
  };
}

async function open(account: string, keys: Membership): Promise<Org> {
  let id = "";
  const org = await Org.open(
    keys,
    signer,
    relays,
    keeper(account, () => id),
  );
  id = org.id;
  keepWork(org, teamSdk);
  return org;
}

// ── One thing at a time in each ──

const queues = new Map<string, Promise<unknown>>();
function inTurn<T>(org: Org, work: () => Promise<T>): Promise<T> {
  const done = (queues.get(org.id) ?? Promise.resolve()).then(work);
  queues.set(
    org.id,
    done.catch(() => {}),
  );
  return done;
}

const listeners = new Set<(id: string) => void>();
/** Something in an organization changed: its people, projects or keys. */
export function onOrgChange(listener: (id: string) => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** What people see of it, to only say it changed when it did. */
const lookOf = (org: Org) =>
  JSON.stringify([
    org.name,
    org.epoch,
    org.members(),
    org.left(),
    [...org.roster.grants],
    org.projects(),
  ]);

/** Do something in an organization, then show and keep what came of it. */
export function change<T>(org: Org, work: () => Promise<T>): Promise<T> {
  const { account } = get();
  return inTurn(org, async () => {
    const before = org.ready ? lookOf(org) : "";
    try {
      const result = await work();
      if (get().account !== account) return result;
      const { [org.id]: _, ...behind } = get().behind;
      const looks = lookOf(org) !== before;
      set((s) => ({ behind, version: s.version + (looks ? 1 : 0) }));
      if (looks) listeners.forEach((l) => l(org.id));
      listen(org);
      // Its newest keys and name, for the account's other devices.
      void list.save(org.membership()).catch(() => {});
      return result;
    } catch (e) {
      if (get().account !== account) throw e;
      if (e instanceof RemovedError && !left.has(org)) await forget(org, true);
      throw e;
    }
  });
}

/** Organizations where something that takes signatures stopped, and when to go on by ourselves. */
const askAgainAt = new Map<string, number>();
const mayAsk = (org: Org) => Date.now() >= (askAgainAt.get(org.id) ?? 0);
const askLater = (org: Org, e: unknown) =>
  void askAgainAt.set(
    org.id,
    Date.now() + (bySigner.has(e as object) ? ASK_AGAIN_MS : TRY_AGAIN_MS),
  );

export const syncOrg = (org: Org): Promise<void> =>
  change(org, () => org.sync(mayAsk(org))).catch((e: unknown) => {
    if (org.interrupted && mayAsk(org)) askLater(org, e);
    if (get().orgs.includes(org)) set((s) => ({ behind: { ...s.behind, [org.id]: message(e) } }));
    throw e;
  });

/** Leaving on purpose isn't being removed. */
const left = new WeakSet<Org>();
async function forget(org: Org, removed: boolean): Promise<void> {
  const { account } = get();
  unlisten(org.id);
  if (account) localStorage.removeItem(fileOf(account, org.id));
  if (get().chosen === org.id) chooseOrg(PERSONAL);
  set((s) => ({
    orgs: s.orgs.filter((o) => o.id !== org.id),
    version: s.version + 1,
    ...(removed ? { removedFrom: [...s.removedFrom, org.name] } : {}),
  }));
  ended.set(org.id, { at: Date.now(), epoch: org.epoch });
  listeners.forEach((l) => l(org.id));
  await list.leave(org.id, org.epoch).catch(() => {});
}

// ── Listening for news ──

const watches = new Map<string, { at: string; unsub(): void }>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();
function listen(org: Org): void {
  const addresses = org.addresses();
  const at = addresses.join();
  if (watches.get(org.id)?.at === at) return;
  unlisten(org.id);
  const since = Math.floor(Date.now() / 1000) - 60;
  const watch = teamRelays.subscribe(
    SHARED_BOARD_RELAYS,
    [{ kinds: [1059], authors: addresses, since }],
    { onEvent: () => soon(org) },
  );
  watches.set(org.id, { at, unsub: () => watch.unsub() });
}
function soon(org: Org): void {
  clearTimeout(timers.get(org.id));
  timers.set(
    org.id,
    setTimeout(
      () =>
        void syncOrg(org)
          .then(() => tidy(org))
          .catch(() => {}),
      SOON_MS,
    ),
  );
}
function unlisten(id: string): void {
  watches.get(id)?.unsub();
  watches.delete(id);
  clearTimeout(timers.get(id));
}

/** Computers that came in as members, before people signed for their agents. They don't belong in it. */
const computersIn = (org: Org) =>
  org
    .members()
    .filter((m) => m.computerOf && !m.bot)
    .map((m) => m.pubkey);

/**
 * Somebody left, or there are still computers in it: an admin's app changes the
 * keys. Not all of them at once. Somebody who says no in their signer isn't
 * asked again every minute.
 */
const tidying = new Set<string>();
function tidy(org: Org): void {
  const { account } = get();
  if (!org.left().length && !computersIn(org).length) return;
  if (!org.can(CAN.BAN | CAN.MANAGE_CHANNELS) || tidying.has(org.id) || !mayAsk(org)) return;
  tidying.add(org.id);
  setTimeout(
    () =>
      void change(org, async () => {
        if (get().account !== account) return;
        await org.sync();
        const computers = computersIn(org);
        if (computers.length) await org.remove(computers);
        else await org.shutOutLeavers();
      })
        .catch((e: unknown) => askLater(org, e))
        .finally(() => tidying.delete(org.id)),
    2000 + Math.random() * 10_000,
  );
}

// ── Finding them ──

let latest = 0;
/** What this device knows at once, then what the relays have. */
export async function loadOrgs(account: string): Promise<void> {
  const mine = ++latest;
  const stale = () => mine !== latest;
  if (get().account !== account) {
    for (const id of [...watches.keys()]) unlisten(id);
    list = new OrgList(signer, relays);
    ended = new Map();
    set((s) => ({ ...EMPTY, account, version: s.version + 1 }));
  }
  set({ loading: true, problem: null });
  const put = async (keys: Membership) => {
    const org = await open(account, keys);
    const known = get().orgs.find((o) => o.id === org.id);
    if (stale()) return;
    // The list can only know better if another device saw newer keys.
    if (known && known.epoch >= org.epoch) return;
    set((s) => ({
      orgs: [...s.orgs.filter((o) => o.id !== org.id), org].sort((a, b) =>
        a.name.localeCompare(b.name),
      ),
      version: s.version + 1,
    }));
  };
  try {
    for (const keys of await keptOf(account)) await put(keys);
    // One made or joined meanwhile isn't in the answer yet.
    const before = new Set(get().orgs);
    const { orgs: saved, left: over } = await list.load();
    if (stale()) return;
    ended = over;
    for (const keys of saved) {
      const known = get().orgs.some((o) => o.id === Org.idOf(keys));
      if (known || (await isKarms(keys)) !== false) await put(keys);
    }
    if (stale()) return;
    // Left on another device. Only if the list says so: without the list nothing is thrown away.
    const gone = (org: Org) => before.has(org) && over.has(org.id);
    for (const org of get().orgs)
      if (gone(org)) {
        unlisten(org.id);
        localStorage.removeItem(fileOf(account, org.id));
      }
    set((s) => ({ orgs: s.orgs.filter((o) => !gone(o)), loaded: true }));
    const { chosen } = get();
    if (chosen !== PERSONAL && !get().orgs.some((o) => o.id === chosen)) chooseOrg(PERSONAL);
    const endedBefore = ended.size;
    await Promise.all([
      findInvitations().catch(() => {}),
      ...get().orgs.map((org) =>
        syncOrg(org).then(
          () => tidy(org),
          () => {},
        ),
      ),
    ]);
    // What we just learned we're no longer in can have invited us again.
    if (ended.size > endedBefore && !stale()) await findInvitations().catch(() => {});
  } catch (e) {
    if (!stale()) set({ problem: message(e) });
  } finally {
    if (!stale()) set({ loading: false });
  }
}

/** Anyone can send something that looks like one. What can't be opened isn't tried every minute. */
const unreadable = new Map<string, number>();
const invitationSigner = {
  ...signer,
  async nip44Decrypt(pubkey: string, text: string): Promise<string> {
    const at = `${get().account} ${text}`;
    if (Date.now() < (unreadable.get(at) ?? 0)) throw new Error("Couldn't be opened before.");
    try {
      return await signer.nip44Decrypt(pubkey, text);
    } catch (e) {
      unreadable.set(at, Date.now() + ASK_AGAIN_MS);
      throw e;
    }
  },
};

async function findInvitations(): Promise<void> {
  const { account } = get();
  if (!account) return;
  const all = await Org.invitations(invitationSigner, relays);
  const theirs = await Promise.all(
    all.map(async (i) => !isUsed(i) && (await isKarms(i.bundle)) === true),
  );
  const found = all.filter((_, n) => theirs[n]);
  if (get().account !== account) return;
  const declined = declinedOf(account);
  const seen = new Set<string>();
  set({
    invitations: found.filter((i) => {
      const once = !seen.has(orgIdOf(i));
      seen.add(orgIdOf(i));
      return (
        once && !declined.includes(invitationId(i)) && !get().orgs.some((org) => sameOrg(i, org))
      );
    }),
  });
}

/** Keeps the organizations up to date while something that shows them is open. */
export function useOrgs(): OrgsState & { ready: boolean } {
  const pubkey = useAuthStore((s) => s.pubkey);
  const locked = useAuthStore((s) => s.locked);
  const state = useOrgsStore();
  // The unlock dialog mustn't open by itself.
  const ready = !!pubkey && !locked && !!signerManager.getSignerIfAvailable();
  useEffect(() => {
    if (!pubkey) return set((s) => ({ ...EMPTY, account: null, version: s.version + 1 }));
    if (!ready) return;
    const look = () => void loadOrgs(pubkey);
    if (get().account !== pubkey || !get().loaded) look();
    const back = () => {
      if (document.visibilityState !== "visible") return;
      teamRelays.wake();
      look();
    };
    const poll = setInterval(look, POLL_MS);
    document.addEventListener("visibilitychange", back);
    window.addEventListener("online", back);
    return () => {
      clearInterval(poll);
      document.removeEventListener("visibilitychange", back);
      window.removeEventListener("online", back);
    };
  }, [pubkey, ready]);
  return { ...state, ready };
}

// ── What people do ──

async function me(): Promise<string> {
  const pubkey = await signer.getPublicKey();
  if (get().account !== pubkey) await loadOrgs(pubkey);
  return pubkey;
}

async function enter(account: string, invitation: Invitation): Promise<Org> {
  const id = Org.idOf(invitation.bundle);
  const org = await Org.join(
    invitation,
    signer,
    relays,
    keeper(account, () => id),
  );
  keepWork(org, teamSdk);
  try {
    await list.save(org.membership(), true);
  } catch (e) {
    // Not in it after all, as far as the person knows: they're told to try again.
    localStorage.removeItem(fileOf(account, id));
    throw e;
  }
  ended.delete(id);
  await keeper(account, () => id)(org.membership());
  return org;
}
function show(org: Org): void {
  set((s) => ({
    orgs: [...s.orgs.filter((o) => o.id !== org.id), org].sort((a, b) =>
      a.name.localeCompare(b.name),
    ),
    invitations: s.invitations.filter((i) => !sameOrg(i, org)),
    version: s.version + 1,
  }));
  listen(org);
  chooseOrg(org.id);
}

/**
 * A key to own a new organization with. Whoever has it owns it, so it's only
 * ever given out locked with a passphrase, and never kept here.
 */
export function newOrgKey(passphrase: string): { secret: Uint8Array; locked: string } {
  const secret = generateSecretKey();
  return { secret, locked: lockKey(nip19.nsecEncode(secret), passphrase) };
}

/**
 * Make an organization, once its key has been saved. The person who makes it
 * works in it as an admin, and is one before it's in their list: if this stops
 * halfway, they're not left with one nobody can manage. It can be done again.
 */
export async function createOrg(name: string, secret: Uint8Array): Promise<void> {
  const account = await me();
  const owner = await Org.create(name, new LocalSigner(secret), relays, SHARED_BOARD_RELAYS);
  await owner.giveRoles(account, [await owner.addAdminRole()]);
  const { owner: from, ...keys } = owner.membership();
  const { salt, root, epoch, controlPk, name: called } = keys;
  const org = await enter(account, {
    from,
    at: 0,
    bundle: { owner: from, salt, root, epoch, controlPk, relays: keys.relays, name: called },
  });
  show(org);
  void syncOrg(org).catch(() => {});
}

export async function joinOrg(invitation: Invitation): Promise<void> {
  show(await enter(await me(), invitation));
}

export function declineOrg(invitation: Invitation): void {
  const { account } = get();
  if (!account) return;
  const declined = [...new Set([...declinedOf(account), invitationId(invitation)])];
  localStorage.setItem(`karm-orgs-declined:${account}`, JSON.stringify(declined));
  set((s) => ({ invitations: s.invitations.filter((i) => i !== invitation) }));
}

export type OrgRole = "owner" | "admin" | "member";
const isAdminRole = (permissions: bigint) => (permissions & ADMIN) === ADMIN;
export function roleIn(org: Org, pubkey: string): { role: OrgRole; others: string[] } {
  if (pubkey === org.membership().owner) return { role: "owner", others: [] };
  const roles = org.roster.rolesOf(pubkey);
  const admin = roles.some((r) => isAdminRole(r.permissions));
  return {
    role: admin ? "admin" : "member",
    others: roles.filter((r) => !isAdminRole(r.permissions)).map((r) => r.name),
  };
}
export const mayManage = (org: Org) => org.can(CAN.BAN | CAN.MANAGE_CHANNELS);

/** Only an owner can: with the organization's key, just for this, and not kept. */
export function makeAdmin(
  org: Org,
  person: string,
  key: string,
  passphrase: string,
): Promise<void> {
  return change(org, async () => {
    let secret: string;
    try {
      secret = unlockKey(key.replace(/\s+/g, "").toLowerCase(), passphrase);
    } catch {
      throw new Error("The key and the passphrase don’t belong together. Check both.");
    }
    const decoded = nip19.decode(secret);
    if (decoded.type !== "nsec") throw new Error("That isn’t an organization key.");
    const owner = new LocalSigner(decoded.data);
    await org.sync();
    const keys = org.membership();
    if ((await owner.getPublicKey()) !== keys.owner)
      throw new Error("That’s the key of another organization.");
    const { salt, root, epoch, controlPk, controlRoot, relays: urls, name } = keys;
    const asOwner = await Org.open(
      { owner: keys.owner, salt, root, epoch, controlPk, controlRoot, relays: urls, name },
      owner,
      relays,
    );
    await asOwner.sync();
    const admin =
      [...asOwner.roster.roles.values()].find((r) => isAdminRole(r.permissions))?.id ??
      (await asOwner.addAdminRole());
    const had = asOwner.roster.grants.get(person) ?? [];
    await asOwner.giveRoles(person, [...new Set([...had, admin])]);
    await org.sync();
  });
}

export const removeMember = (org: Org, person: string) => change(org, () => org.remove([person]));

export const inviteTo = (org: Org, person: string) =>
  change(org, async () => {
    await org.sync();
    if (org.roster.banned.has(person)) await org.letBackIn([person]);
    await org.invite(person);
  });

export async function leaveOrg(org: Org): Promise<void> {
  await inTurn(org, async () => {
    await org.leave();
    left.add(org);
  });
  await forget(org, false);
}

export const addProjectTo = (org: Org, name: string, goal: string): Promise<Channel> =>
  change(org, () => org.addProject(name, { columns: inOrder([...COLUMNS]), goal }));

/**
 * Give the connected computer a local project for one in an organization, so
 * this account's agents can work on it. This app hands it the cards (orgSync.ts),
 * and lets the account's bot in, which does the rest.
 */
export async function attachOrgProject(
  orgId: string,
  board: KanbanBoard,
  folder?: string,
): Promise<string> {
  const org = get().orgs.find((o) => o.id === orgId);
  if (!org) throw new NotOnProjectError("You’re not in this organization any more.");
  const coordinate = coordinateOf(board);
  return attachProject(
    board,
    { coordinate, key: "", org: orgId },
    async (projectId) => {
      const { projects } = useAgentStore.getState();
      // Its bot is at work there already.
      if (projects?.find((p) => p.id === projectId)?.shared?.bot) return;
      await (await orgSync()).syncOrgProject(projectId, { at: { org: orgId, coordinate } });
      // Without it the project works too: this app then asks about each change, and its page says so.
      await letBotIn(org, projectId).catch(() => {});
    },
    folder,
  );
}

// ── Bots ──

/** The connected computer's Karm, or the person's, can't have bots yet. */
const TOO_OLD = "Your bot needs the latest Karm on your computer. Update it there.";
const oldKarm = (e: unknown) => /know how to do that|project no longer exists/.test(message(e));
const tooOld = (e: unknown): never => {
  throw oldKarm(e) ? new Error(TOO_OLD) : e;
};

async function inviteComputerBot(
  org: Org,
  account: string,
  bot: { pubkey: string; name: string },
): Promise<void> {
  await change(org, async () => {
    await org.sync();
    if (!org.members().some((m) => m.pubkey === bot.pubkey && m.computerOf === account))
      await org.inviteBot(bot.pubkey, bot.name.slice(0, 40));
  });
}

/**
 * Let this account's bot on the connected computer into an organization. From
 * then on it does what its agents want there under its own name, also while no
 * app is open, and isn't asked about each change.
 */
export async function letBotIn(org: Org, projectId: string): Promise<void> {
  const account = await signer.getPublicKey();
  const bot = await karmRequest<{ pubkey: string; name: string }>("share/bot", {
    projectId,
  }).catch(tooOld);
  await inviteComputerBot(org, account, bot);
  await karmRequest("share/bot-start", { projectId });
  // It counts as here once we know it came in.
  void syncOrg(org).catch(() => {});
}

/**
 * Let this account's bot on the connected computer into an organization even
 * if this computer has no project of it yet. Any local projects of the account
 * in it switch to the bot as they can; ones with changes waiting for the
 * person stay with the app until those are answered.
 */
export async function letComputerIn(org: Org): Promise<void> {
  const account = await signer.getPublicKey();
  let bot: { pubkey: string; name: string };
  try {
    bot = await karmRequest<{ pubkey: string; name: string }>("share/org-bot", {
      org: org.id,
      account,
    });
  } catch (e) {
    const local = useAgentStore
      .getState()
      .projects?.find((p) => p.shared?.org === org.id && p.account?.pubkey === account);
    if (local && oldKarm(e)) return letBotIn(org, local.id);
    throw tooOld(e);
  }
  await inviteComputerBot(org, account, bot);
  await karmRequest("share/org-bot-start", { org: org.id, account });
  void syncOrg(org).catch(() => {});
}

/** Someone's own bot leaves at once; an admin can take anyone's out, for good until they let it back in. */
export const removeBot = (org: Org, bot: Member): Promise<void> =>
  change(org, async () => {
    if (bot.computerOf === get().account) await org.withdrawBot(bot.pubkey);
    else await org.remove([bot.pubkey]);
  });
export const letBotBack = (org: Org, bot: Member) => change(org, () => org.letBackIn([bot.pubkey]));

/** The bots people can ask for something in an organization, their own first. */
export function useBots(orgId: string | undefined): BoardBot[] {
  const version = useOrgsStore((s) => s.version);
  const account = useOrgsStore((s) => s.account);
  return useMemo(() => {
    const org = get().orgs.find((o) => o.id === orgId);
    const bots = org?.ready ? org.members().filter((m) => m.bot && m.computerOf) : [];
    return bots
      .map((m) => ({ pubkey: m.pubkey, person: m.computerOf!, name: m.computerName ?? "" }))
      .sort((a, b) => Number(b.person === account) - Number(a.person === account));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- it changes in place; the version says when
  }, [orgId, version, account]);
}

/**
 * Whether the computer in use is already this account's bot in an organization.
 * `undefined` while asking it or after a lost connection (with no earlier
 * answer); false when none is connected or it isn't in. A computer too old to
 * name its bot falls back to the account having any bot in the organization.
 */
export function useComputerInOrg(orgId: string | undefined): boolean | undefined {
  const version = useOrgsStore((s) => s.version);
  const account = useOrgsStore((s) => s.account);
  const connected = useAgentStore((s) => s.status === "ready" || s.status === "working");
  const trouble = useAgentStore((s) => s.trouble);
  const node = useSettingsStore((s) => s.activeHomeNodeNpub);
  const at = `${orgId}:${account}:${node}:${connected}`;
  const [asked, setAsked] = useState<{
    at: string;
    answer: { pubkey: string } | "unsupported" | null;
  }>();
  useEffect(() => {
    if (!orgId || !account || !connected || trouble) return;
    let over = false;
    void karmRequest<{ pubkey?: string }>("share/org-bot", { org: orgId, account }).then(
      (res) => {
        if (!over) setAsked({ at, answer: res?.pubkey ? { pubkey: res.pubkey } : null });
      },
      (e) => {
        if (over || e instanceof ConnectionLost) return;
        setAsked({ at, answer: oldKarm(e) ? "unsupported" : null });
      },
    );
    return () => {
      over = true;
    };
  }, [at, orgId, account, connected, trouble]);
  return useMemo(() => {
    if (!orgId || !account || !connected) return false;
    if (asked?.at !== at) return undefined;
    const answer = asked.answer;
    if (answer === null) return false;
    const org = get().orgs.find((o) => o.id === orgId);
    if (!org?.ready) return false;
    if (answer === "unsupported")
      return org.members().some((m) => m.bot && m.computerOf === account);
    return org
      .members()
      .some((m) => m.bot && m.computerOf === account && m.pubkey === answer.pubkey);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- it changes in place; the version says when
  }, [orgId, account, connected, at, asked, version]);
}

/** Loaded when needed: it uses this. */
const orgSync = () => import("./orgSync");

// ── Moving a project into one ──

const movingKey = (project: Project, org: Org) => `karm-moving:${project.id}:${org.id}`;

/**
 * Move a project on the connected computer into an organization. The cards of
 * one that's only there are sent from here, as this person. Of a shared one they're copied
 * here first, as only an admin can keep other people's names on what they
 * wrote. The old board isn't changed. Stopped halfway, it can be done again.
 */
export async function moveProject(
  project: Project,
  org: Org,
  onStep: (text: string, progress?: { done: number; total: number }) => void = () => {},
): Promise<void> {
  const account = await meIn(project);
  if (!mayManage(org))
    throw new Error("Only an admin of the organization can move projects into it.");
  await setAccount(project, account);
  // Before anything is made there: an older Karm on the computer can't follow.
  await karmRequest("share/ready", { projectId: project.id });
  let old: KanbanBoard | null = null;
  if (project.shared) {
    if (project.shared.coordinate.split(":")[1] !== account)
      throw new Error("Only the owner of a shared project can move it.");
    onStep("Checking that everything is on the shared board…");
    const now = await karmRequest<{ waiting: boolean; problem?: string }>("share/refresh", {
      projectId: project.id,
    });
    if (now.waiting || now.problem)
      throw new Error(
        `Not everything is on the shared board yet. ${now.problem ?? "Try again in a moment."}`,
      );
    old = (await openShared(project, true)).board;
    const elsewhere = movedTo(get().orgs, coordinateOf(old), old.team!.firstKey);
    if (elsewhere && elsewhere.org.id !== org.id)
      throw new Error(`This project is already in ${elsewhere.org.name}.`);
  }
  onStep("Adding the project…");
  const columns = inOrder(
    old
      ? columnsOn(old)
      : readColumns(
          (await karmRequest<{ columns?: Column[] }>("board/get", { projectId: project.id }))
            .columns,
        ),
  );
  const mine = localStorage.getItem(movingKey(project, org));
  const there = old && movedTo([org], coordinateOf(old), old.team!.firstKey);
  // Moved from another device already: this computer only has to go along.
  const moved = !!there && there.id !== mine;
  const begun = there?.id ?? mine;
  let target = org.projects().find((p) => p.id === begun);
  if (!target) {
    target = await change(org, () =>
      org.addProject(project.name, { columns, goal: project.goal ?? "" }),
    );
    localStorage.setItem(movingKey(project, org), target.id);
  } else if (
    !moved &&
    JSON.stringify(columnsOn(boardOf(org, target))) !== JSON.stringify(readColumns(columns))
  )
    await change(org, () => org.changeProject(begun!, { columns }));
  const { id } = target;
  if (old && !moved) {
    await copyBoard(teamSdk, account, old, boardOf(org, target), (done, total) =>
      onStep(`Copying cards and comments: ${done} of ${total}`, { done, total }),
    );
    const from = movedMark(coordinateOf(old), old.team!.firstKey);
    await change(org, () => org.changeProject(id, { from }));
  }
  onStep("Switching your computer to it…");
  // People may have gone on with it there since: what's there counts.
  await switchTo(project.id, org, id, !moved);
  localStorage.removeItem(movingKey(project, org));
}

async function switchTo(projectId: string, org: Org, id: string, moving = false): Promise<void> {
  const { cardsFor, syncOrgProject } = await orgSync();
  const at = { org: org.id, coordinate: `32301:${org.membership().owner}:${id}` };
  await karmRequest("share/move", { projectId, ...at, moving, ...(await cardsFor(org.id, id)) });
  // Moving it is asking for its cards to be there. What's only switched over is asked about.
  await syncOrgProject(projectId, { at, all: moving });
  await letBotIn(org, projectId).catch(() => {});
}

export interface Moved {
  org: Org;
  id: string;
}
/** Where a shared project went, if it's in one of this account's organizations now. */
export function movedTo(orgs: Org[], coordinate: string, firstKey: string): Moved | undefined {
  const mark = movedMark(coordinate, firstKey);
  for (const org of orgs) {
    const found = org.ready && org.projects().find((p) => movedFrom(p) === mark);
    if (found) return { org, id: found.id };
  }
  return undefined;
}

export const deleteOrgProject = (org: Org, id: string) => change(org, () => org.deleteProject(id));

/** Its owner moved it: use it there on this computer too. */
export async function followProject(project: Project, { org, id }: Moved): Promise<void> {
  await setAccount(project, await meIn(project));
  await switchTo(project.id, org, id);
}

/** A project's board in an organization, for `useSharedProject`. */
export const orgBoards =
  (orgId: string): BoardSource =>
  (projectId) => {
    const find = async () => {
      const account = await signer.getPublicKey();
      if (get().account !== account || !get().loaded) await loadOrgs(account);
      const org = get().orgs.find((o) => o.id === orgId);
      if (org) return org;
      const { problem } = get();
      if (problem) throw new Error(problem);
      throw new NotOnProjectError("You’re not in this organization any more.");
    };
    const boardIn = (org: Org) => {
      const project = org.projects().find((p) => p.id === projectId);
      if (!project && org.roster.isDeleted(projectId))
        throw new NotOnProjectError("This project was deleted.");
      if (!project) throw new NotOnProjectError("This project isn’t in the organization any more.");
      return boardOf(org, project);
    };
    return {
      async open() {
        const org = await find();
        await syncOrg(org);
        return boardIn(org);
      },
      watch(board, onChange) {
        const cards = teamSdk.watchTeam(board, onChange);
        const stop = onOrgChange((id) => id === orgId && onChange());
        return {
          unsub: () => {
            cards.unsub();
            stop();
          },
        };
      },
      watchedBy: (board) => `${board.team!.lastChange} ${[...board.participants, ...board.admins]}`,
      async changeColumns(_, wanted, before) {
        const org = await find();
        return change(org, async () => {
          await org.sync();
          const columns = withColumnChanges(columnsOn(boardIn(org)), before, wanted);
          const wrong = columnsProblem(columns);
          if (wrong) throw new Error(wrong);
          await org.changeProject(projectId, { columns: inOrder(columns) });
          return boardIn(org);
        });
      },
    };
  };
