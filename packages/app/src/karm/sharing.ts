/**
 * Sharing a project with other people, from the app. The person's own key signs
 * who is on it, here; the computer keeps the board in step with a key of its own
 * (home-node/src/teamBoards.ts), so agents' work goes out with the app closed.
 */
import { copiesFilter, keepLeaversWork, withLeavers } from "@formstr/concord/board";
import {
  mainRelays,
  SHARED_BOARD_RELAYS,
  SharedRelays,
  signerManager,
  type Copies,
} from "@formstr/core";
import {
  blindedPointer,
  boardCoordinate,
  boardPointer,
  encryptWithViewKey,
  isTeamBoard,
  KANBAN_KINDS,
  KanbanSDK,
  viewKeyFromNsec,
  type BoardInvitation,
  type BoardListRef,
  type KanbanBoard,
  type NostrRuntime,
} from "@formstr/kanban-team";

import { localCache } from "../lib/localRelay/cache";
import { formatNpub } from "../lib/npub";
import { profileName } from "../lib/profileCache";

import { karmRequest } from "./agentStore";
import {
  columnsOn,
  columnsProblem,
  inOrder,
  readColumns,
  withColumnChanges,
  type Column,
} from "./columns";
import { saveProject, type Project } from "./projects";
import { teamChanged } from "./teamChange";

type ActiveSigner = Awaited<ReturnType<typeof signerManager.getSigner>>;
/**
 * What the signer already answered: many ask the person each time, and the same
 * things are read over and over. Only in memory, and gone with the signer, so
 * also after locking, signing out or changing accounts. Some never answer, when
 * their window is closed: after a while that's taken for a no.
 */
const ANSWER_MS = 300_000;
const answers = new WeakMap<ActiveSigner, Map<string, Promise<string>>>();
function once(s: ActiveSigner, what: string, ask: () => Promise<string>): Promise<string> {
  const known = answers.get(s) ?? new Map<string, Promise<string>>();
  answers.set(s, known);
  let answer = known.get(what);
  if (!answer) {
    let timer: ReturnType<typeof setTimeout>;
    answer = Promise.race([
      ask(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Your signer didn't answer.")), ANSWER_MS);
      }),
    ]).finally(() => clearTimeout(timer));
    known.set(what, answer);
    // Refused, or it couldn't be reached: that may be different the next time.
    answer.catch(() => known.delete(what));
  }
  return answer;
}

export const signer = {
  getPublicKey: async () => {
    const s = await signerManager.getSigner();
    return once(s, "pubkey", () => s.getPublicKey());
  },
  signEvent: async (
    e: Parameters<Awaited<ReturnType<typeof signerManager.getSigner>>["signEvent"]>[0],
  ) => (await signerManager.getSigner()).signEvent(e),
  nip44Encrypt: async (pubkey: string, text: string) => {
    const s = await signerManager.getSigner();
    if (!s.nip44Encrypt) throw new Error(NO_ENCRYPTION);
    return s.nip44Encrypt(pubkey, text);
  },
  nip44Decrypt: async (pubkey: string, text: string) => {
    const s = await signerManager.getSigner();
    if (!s.nip44Decrypt) throw new Error(NO_ENCRYPTION);
    return once(s, `${pubkey} ${text}`, () => s.nip44Decrypt!(pubkey, text));
  },
};
const NO_ENCRYPTION = "This way of signing in can't share projects. Sign in another way.";

/** Says which relays really answered, and keeps what it reads in the account's local relay. */
export const teamRelays = new SharedRelays({
  relays: SHARED_BOARD_RELAYS,
  copied: [KANBAN_KINDS.teamChange],
  main: mainRelays(SHARED_BOARD_RELAYS),
  cache: localCache,
});
export const teamSdk = new KanbanSDK({ signer, runtime: teamRelays, relays: SHARED_BOARD_RELAYS });

/** Only what this device already has, at once. Not for writing: it may be out of date. */
export const cachedSdk = new KanbanSDK({
  signer,
  relays: SHARED_BOARD_RELAYS,
  runtime: {
    async querySync(_, { limit: _limit, ...filter }) {
      const found = await localCache.read(filter);
      // Without who's on the board, its cards would look like strangers' and be left out.
      if (!found.length && filter.kinds?.includes(KANBAN_KINDS.teamChange))
        throw new Error("Not on this device yet.");
      return found;
    },
    subscribe: () => ({ unsub() {} }),
    publish: () => Promise.reject(new Error("This copy can't be changed.")),
  },
});

export type Role = "owner" | "admin" | "participant";
export interface Person {
  pubkey: string;
  role: Role;
  computers: string[];
}

export const peopleOn = (board: KanbanBoard): Person[] => {
  const person = (pubkey: string, role: Role): Person => ({
    pubkey,
    role,
    computers: (board.team?.computers ?? []).filter((c) => c.person === pubkey).map((c) => c.name),
  });
  return [
    person(board.pubkey, "owner"),
    ...board.admins.map((p) => person(p, "admin")),
    ...board.participants.map((p) => person(p, "participant")),
  ];
};

/** What someone may do to someone else. The board refuses the rest anyway. */
export const mayRemove = (me: Role | undefined, them: Person) =>
  them.role !== "owner" && (me === "owner" || me === "admin");

export const coordinateOf = (board: KanbanBoard) => `32301:${board.pubkey}:${board.id}`;

/** The signed-in account, which has to be the one the project uses. */
export async function meIn(project: Project): Promise<string> {
  const me = await signer.getPublicKey();
  if (project.account && project.account.pubkey !== me)
    throw new Error(
      `This project uses ${project.account.name ?? formatNpub(project.account.pubkey)}. Switch to that account first.`,
    );
  return me;
}

/** Record work in the project as this account, which has to be on the computer. */
export async function setAccount(project: Project, me: string): Promise<void> {
  if (project.account) return;
  const { accounts = [] } = await karmRequest<{ accounts?: string[] }>("projects/accounts");
  if (!accounts.includes(me))
    throw new Error("Add your account to the computer first: on the computer, open Devices.");
  const name = profileName(me);
  await saveProject({
    id: project.id,
    account: { pubkey: me, name: name === formatNpub(me) ? undefined : name },
  });
}

/** The runtime the SDK instance really uses (tests replace it; production shares `teamRelays`). */
function sdkRuntime(sdk: KanbanSDK): NostrRuntime {
  return (sdk as unknown as { ctx: { runtime: NostrRuntime } }).ctx.runtime;
}

/**
 * Add a computer to a board as the signed-in member. The SDK's changeTeam
 * only lets admins add computers; the board itself accepts a member's own
 * computer row, so a participant can bring their computer too.
 */
async function addComputerToBoard(
  board: KanbanBoard,
  computer: { pubkey: string; name: string },
): Promise<KanbanBoard> {
  const team = board.team;
  const me = await signer.getPublicKey();
  if (!team) throw new Error("This board isn't shared.");
  if (!peopleOn(board).some((p) => p.pubkey === me))
    throw new Error("You're not on this shared project.");
  if (team.computers.some((c) => c.pubkey === computer.pubkey)) return board;
  const pointer = blindedPointer(viewKeyFromNsec(team.firstKey).pubkey, boardCoordinate(board));
  const rows: string[][] = [
    ["a", boardCoordinate(board)],
    ["computer", computer.pubkey, computer.name],
  ];
  // A board that has rotated its key hands the extra keys to the new computer.
  for (const nsec of team.keys) {
    if (nsec === team.firstKey) continue;
    rows.push([
      "key",
      viewKeyFromNsec(nsec).pubkey,
      computer.pubkey,
      await signer.nip44Encrypt(computer.pubkey, nsec),
    ]);
  }
  const runtime = sdkRuntime(teamSdk);
  const previous = await runtime.querySync(
    [team.relay],
    { kinds: [KANBAN_KINDS.teamChange], "#b": [pointer] },
    5_000,
  );
  const createdAt = Math.max(
    Math.floor(Date.now() / 1000),
    ...previous.map((e) => e.created_at + 1),
  );
  const signed = await signer.signEvent({
    kind: KANBAN_KINDS.teamChange,
    created_at: createdAt,
    tags: [
      ["b", pointer],
      ["relay", team.relay],
    ],
    content: await encryptWithViewKey(team.firstKey, JSON.stringify(rows)),
  });
  await runtime.publish([team.relay], signed);
  return (await teamSdk.openTeam(boardCoordinate(board), team.firstKey)) ?? board;
}

/** Let the computer work on the shared board, and start keeping it in step. */
async function connectComputer(projectId: string, board: KanbanBoard): Promise<KanbanBoard> {
  const computer = await karmRequest<{ pubkey: string; name: string }>("share/computer", {
    projectId,
  });
  const known = board.team!.computers.some((c) => c.pubkey === computer.pubkey);
  const next = known ? board : await addComputerToBoard(board, computer);
  await karmRequest("share/start", {
    projectId,
    coordinate: coordinateOf(next),
    key: next.team!.firstKey,
  });
  return next;
}

/**
 * Give the connected computer a local project for a shared board, so its
 * agents can work on this board's cards from any computer. Reuses one that is
 * already linked; otherwise makes it and adds this computer to the board.
 */
export const attachSharedProject = (
  board: KanbanBoard,
  saved: SavedBoard,
  folder?: string,
): Promise<string> =>
  attachProject(
    board,
    { coordinate: saved.coordinate, key: saved.viewKey },
    (id) => connectComputer(id, board),
    folder,
  );

/** The same, for a board from anywhere: `connect` gets the computer onto it. */
export async function attachProject(
  board: KanbanBoard,
  link: { coordinate: string; key: string; org?: string },
  connect: (projectId: string) => Promise<unknown>,
  folder?: string,
): Promise<string> {
  const me = await signer.getPublicKey();
  const { accounts = [] } = await karmRequest<{ accounts?: string[] }>("projects/accounts");
  if (!accounts.includes(me))
    throw new Error("Add your account to the computer first: on the computer, open Devices.");
  const called = profileName(me);
  const localFolder = folder?.trim();
  const { project, created } = await karmRequest<{ project: Project; created: boolean }>(
    "projects/link_shared",
    {
      ...link,
      project: {
        name: board.title,
        goal: board.description || undefined,
        account: { pubkey: me, name: called === formatNpub(me) ? undefined : called },
        ...(localFolder ? { folder: localFolder } : {}),
      },
    },
  );
  try {
    await connect(project.id);
  } catch (e) {
    if (created) await karmRequest("projects/delete", { id: project.id }).catch(() => {});
    throw e;
  }
  return project.id;
}

// If it stops part-way, trying again carries on instead of starting a second one.
const unfinished = {
  get: (id: string) => localStorage.getItem(`karm-sharing:${id}`),
  set: (id: string, value: string) => localStorage.setItem(`karm-sharing:${id}`, value),
  done: (id: string) => localStorage.removeItem(`karm-sharing:${id}`),
};

/** Turn a project of your own into a shared one. Its cards go along. */
export async function shareProject(project: Project): Promise<KanbanBoard> {
  const me = await meIn(project);
  await setAccount(project, me);
  const kept = await karmRequest<{ columns?: Column[] }>("board/get", { projectId: project.id });
  const columns = readColumns(kept.columns);
  const begun = unfinished.get(project.id)?.split(" ");
  let board = begun ? await teamSdk.openTeam(begun[0], begun[1]) : null;
  if (!board || board.pubkey !== me) {
    teamRelays.wake();
    // Both keep who's on it. The board names one of them, and that one has to answer now.
    const mainRelay = await teamRelays.firstToAnswer(mainRelays(SHARED_BOARD_RELAYS));
    board = await teamSdk.createTeamBoard(
      {
        title: project.name,
        description: project.goal ?? "",
        columns: inOrder(columns),
      },
      mainRelay,
    );
    unfinished.set(project.id, `${coordinateOf(board)} ${board.team!.firstKey}`);
  }
  // They may have changed since it stopped part-way.
  if (JSON.stringify(columnsOn(board)) !== JSON.stringify(columns))
    board = await teamSdk.changeTeam(board, { columns: inOrder(columns) });
  board = await connectComputer(project.id, board);
  unfinished.done(project.id);
  teamChanged(board);
  return board;
}

/** What to say while the computer sends its changes. */
export const sendingText = ({ progress }: NonNullable<Project["shared"]>) =>
  progress
    ? `Sending cards and comments to the shared board: ${progress.done} of ${progress.total}`
    : "Sending changes to the shared board…";

/**
 * What each relay has of a board: the board itself, who's on it, its cards and
 * comments. Or only of one card and its comments.
 */
export async function compareBoard(
  opened: KanbanBoard,
  card?: { id: string; comments: { id: string }[] },
): Promise<Copies> {
  const board = await withLeavers(teamSdk, opened);
  const pointers = [...new Set(board.team!.keys.map((key) => boardPointer(board, key)))];
  // Only what counts on the board, so nobody else's events are passed on.
  const authors = [
    board.pubkey,
    ...board.admins,
    ...board.participants,
    ...board.team!.computers.map((c) => c.pubkey),
  ];
  if (card)
    return teamRelays.compare([
      { kinds: [KANBAN_KINDS.privateCard], authors, "#b": pointers, "#d": [card.id] },
      ...(card.comments.length
        ? [
            {
              kinds: [KANBAN_KINDS.privateComment],
              authors,
              "#b": pointers,
              "#d": card.comments.map((c) => c.id),
            },
          ]
        : []),
    ]);
  return teamRelays.compare([
    { kinds: [KANBAN_KINDS.privateBoard], authors: [board.pubkey], "#d": [board.id] },
    { kinds: [KANBAN_KINDS.privateCard, KANBAN_KINDS.privateComment], authors, "#b": pointers },
    { kinds: [KANBAN_KINDS.teamChange], "#b": pointers },
    // The work of people who were taken off it. Only organizations have these.
    copiesFilter(board),
  ]);
}

/** A project's board in an organization. Loaded late: orgs.ts needs this file. */
const inOrg = async (org: string, coordinate: string) =>
  (await import("./orgs")).orgBoards(org)(coordinate.split(":")[2]);

/** The shared board of a project on the computer, to look at. */
export async function boardOf(project: Pick<Project, "id">): Promise<KanbanBoard> {
  const { coordinate, key, org } = await karmRequest<{
    coordinate: string;
    key: string;
    org?: string;
  }>("share/info", { projectId: project.id });
  if (org) return (await inOrg(org, coordinate)).open();
  const board = await teamSdk.openTeam(coordinate, key);
  if (!board) throw new Error("The shared project can't be reached right now. Try again.");
  return board;
}

/** Everyone on a project on the computer, by public key. */
export async function peopleIn(project: Pick<Project, "id">): Promise<string[]> {
  const { people } = await karmRequest<{ people?: string[] }>("share/info", {
    projectId: project.id,
  });
  // It has only just started, or its Karm is older.
  return people ?? peopleOn(await boardOf(project)).map((p) => p.pubkey);
}

/** The shared board, as the signed-in account sees it. */
export async function openShared(
  project: Project,
  /** Wait for what's left to do after somebody left, which can be a lot. */
  settled = false,
): Promise<{ board: KanbanBoard; me: string }> {
  const me = await meIn(project);
  const board = await boardOf(project);
  if (!needsRenewal(board, me)) return { board, me };
  // Its cards can be read without it.
  const renewed = renew(board, me).catch(() => board);
  return { board: settled ? await renewed : board, me };
}

/** Somebody left, two people were removed at once, or someone withdrew a computer: an admin's app finishes it. */
const needsRenewal = (board: KanbanBoard, me: string) =>
  board.team!.needsKey && (board.pubkey === me || board.admins.includes(me));

const renewals = new Map<string, Promise<KanbanBoard>>();
/** Keep the work of who left, then change the keys. In that order: with new keys it no longer counts. */
function renew(board: KanbanBoard, me: string): Promise<KanbanBoard> {
  const at = `${me} ${coordinateOf(board)}`;
  let going = renewals.get(at);
  if (!going) {
    going = keepLeaversWork(teamSdk, me, board)
      .then(() => teamSdk.renewTeamKey(board))
      .then((renewed) => {
        teamChanged(renewed);
        return renewed;
      })
      .finally(() => renewals.delete(at));
    renewals.set(at, going);
  }
  return going;
}
const renewInBackground = (board: KanbanBoard, me: string) => {
  // It's tried again the next time it's opened.
  if (needsRenewal(board, me)) renew(board, me).catch(() => {});
};

/** Every change an admin makes also changes the keys if somebody left. */
async function changeTeam(
  known: KanbanBoard,
  change: Parameters<typeof teamSdk.changeTeam>[1],
): Promise<KanbanBoard> {
  const me = await signer.getPublicKey();
  const board = await teamSdk.refreshTeam(known);
  return teamSdk.changeTeam(needsRenewal(board, me) ? await renew(board, me) : board, change);
}

export type SavedBoard = Pick<BoardListRef, "coordinate" | "viewKey">;

/**
 * The shared projects of the signed-in account, found without any computer:
 * where each board is and its key are in the account's own encrypted list.
 */
const savedBoards = async (sdk: KanbanSDK) => {
  const all = (await sdk.fetchBoardLists()).flatMap((l) => l.boards);
  return [...new Map(all.filter((b) => b.viewKey).map((b) => [b.coordinate, b])).values()];
};

async function openSaved(
  sdk: KanbanSDK,
  { coordinate, viewKey }: SavedBoard,
): Promise<KanbanBoard | null> {
  const me = await signer.getPublicKey();
  const board = await sdk.openTeam(coordinate, viewKey);
  // Kanban's own boards are in the same list, and people get removed.
  const mine = board && isTeamBoard(board) && peopleOn(board).some((p) => p.pubkey === me);
  return mine ? board : null;
}

/** `missed`: some couldn't be looked at, so there may be more. */
export async function mySharedProjects(
  sdk = teamSdk,
): Promise<{ boards: KanbanBoard[]; missed: boolean }> {
  const problems: unknown[] = [];
  const found = await Promise.all(
    (await savedBoards(sdk)).map((b) =>
      openSaved(sdk, b).catch((e) => {
        problems.push(e);
        return null;
      }),
    ),
  );
  const boards = found.filter((b) => b !== null).sort((a, b) => a.title.localeCompare(b.title));
  if (boards.length === 0 && problems.length > 0) throw problems[0];
  if (sdk === teamSdk) {
    const me = await signer.getPublicKey();
    for (const board of boards) renewInBackground(board, me);
  }
  return { boards, missed: problems.length > 0 };
}

/** The relays answered, and this account has no such project any more. */
export class NotOnProjectError extends Error {}

/** Where a shared project is, with its key. It doesn't change, so once is enough. */
export async function findSharedProject(id: string, sdk = teamSdk): Promise<SavedBoard> {
  const saved = (await savedBoards(sdk)).find((b) => b.coordinate.endsWith(`:${id}`));
  if (!saved) throw new NotOnProjectError("This project isn’t in your account’s list any more.");
  return saved;
}

export async function openSharedProject(saved: SavedBoard, sdk = teamSdk): Promise<KanbanBoard> {
  const board = await openSaved(sdk, saved);
  if (!board)
    throw new NotOnProjectError("This shared project can’t be opened. You may no longer be on it.");
  if (sdk === teamSdk) renewInBackground(board, await signer.getPublicKey());
  return board;
}

export async function changePeople(
  project: Project,
  board: KanbanBoard,
  change: Parameters<typeof teamSdk.changeTeam>[1],
): Promise<KanbanBoard> {
  await meIn(project);
  const next = await changeTeam(board, change);
  teamChanged(next);
  // It hears by itself too; this is only sooner.
  void karmRequest("share/refresh", { projectId: project.id }).catch(() => {});
  return next;
}

export const mayChangeColumns = (board: KanbanBoard, me: string | null | undefined) =>
  !!me && (board.pubkey === me || board.admins.includes(me));

/** Change a shared board's columns, `before` being what the person saw. */
export async function changeColumns(
  known: KanbanBoard,
  wanted: Column[],
  before: Column[],
): Promise<KanbanBoard> {
  const board = await teamSdk.refreshTeam(known);
  if (!mayChangeColumns(board, await signer.getPublicKey()))
    throw new Error("Only the owner or an admin of this project can change its columns.");
  const columns = withColumnChanges(columnsOn(board), before, wanted);
  // Two people can add the same one at once.
  const wrong = columnsProblem(columns);
  if (wrong)
    throw new Error(
      `${wrong} Someone else changed the columns meanwhile. Close this and open it again to see them.`,
    );
  return changeTeam(board, { columns: inOrder(columns) });
}

/** May the project's account change the columns of its shared board? */
export async function mayChangeProjectColumns(project: Project): Promise<boolean> {
  const { admins } = await karmRequest<{ admins?: string[] }>("share/info", {
    projectId: project.id,
  });
  // It has only just started.
  if (!admins) return mayChangeColumns(await boardOf(project), project.account?.pubkey);
  return !!project.account && admins.includes(project.account.pubkey);
}

/** The same as `changeColumns`, for a project on the computer, which then takes them over. */
export async function changeProjectColumns(
  project: Project,
  wanted: Column[],
  before: Column[],
): Promise<void> {
  const { board } = await openShared(project);
  const { org, coordinate } = project.shared!;
  await (org ? (await inOrg(org, coordinate)).changeColumns : changeColumns)(board, wanted, before);
  // It hears by itself too; this is only sooner.
  await karmRequest("share/refresh", { projectId: project.id }).catch(() => {});
}

/**
 * Come off a shared board, and take it off this account's list. What they wrote
 * stays: others go on counting it until an admin's app has taken it over.
 */
export async function leaveSharedBoard(board: KanbanBoard): Promise<void> {
  await teamSdk.changeTeam(board, { remove: [await signer.getPublicKey()] });
  await teamSdk.leaveBoard(board);
  teamChanged(board, true);
}

/** Its owner's alone. What was on it stays encrypted on the relays, but nobody's app opens it. */
export async function deleteSharedBoard(board: KanbanBoard): Promise<void> {
  await teamSdk.deleteBoard(board);
  teamChanged(board, true);
}

/** Leave a shared project. The cards stay here, as they are now. */
export async function leaveProject(project: Project, board: KanbanBoard): Promise<void> {
  await meIn(project);
  await leaveSharedBoard(board);
  await karmRequest("share/stop", { projectId: project.id });
}

export interface ProjectInvitation {
  name: string;
  from: string;
  invitation: BoardInvitation;
}

/**
 * Projects the signed-in account was invited to and isn't on yet, from this computer.
 * `onFound` gets each one as soon as it's known, so one slow board holds up no other.
 */
export async function projectInvitations(
  projects: Project[],
  onFound: (invitation: ProjectInvitation) => void = () => {},
  sdk = teamSdk,
): Promise<ProjectInvitation[]> {
  const here = new Set(projects.flatMap((p) => (p.shared ? [p.shared.coordinate] : [])));
  const me = await signer.getPublicKey();
  const problems: unknown[] = [];
  const found = await Promise.all(
    (await sdk.fetchInvitations())
      .filter((i) => !here.has(i.coordinate))
      .map(async (invitation): Promise<ProjectInvitation[]> => {
        const board = await sdk.openTeam(invitation.coordinate, invitation.viewKey).catch((e) => {
          problems.push(e);
          return null;
        });
        // Kanban has its own boards and invitations; and one can be taken back.
        if (!board || !isTeamBoard(board) || !peopleOn(board).some((p) => p.pubkey === me))
          return [];
        const one = { name: board.title, from: invitation.inviterPubkey, invitation };
        onFound(one);
        return [one];
      }),
  );
  // "None" has to mean none, not that nobody answered.
  if (!found.flat().length && problems.length) throw problems[0];
  return found.flat();
}

let joins: Promise<unknown> = Promise.resolve();

/**
 * Join: a project here, with the shared board as its board. Returns its id.
 * One at a time: each adds to the account's list of boards, and two at once
 * would each save a list without the other.
 */
export function acceptInvitation(invitation: ProjectInvitation, folder?: string): Promise<string> {
  const asked = signer.getPublicKey();
  asked.catch(() => {});
  const joined = joins.then(async () => {
    if ((await asked) !== (await signer.getPublicKey()))
      throw new Error("Not joined, because you switched accounts.");
    return join(invitation, folder);
  });
  joins = joined.catch(() => {});
  return joined;
}

async function join({ name, invitation }: ProjectInvitation, folder?: string): Promise<string> {
  const me = await signer.getPublicKey();
  const { accounts = [] } = await karmRequest<{ accounts?: string[] }>("projects/accounts");
  if (!accounts.includes(me))
    throw new Error("Add your account to the computer first: on the computer, open Devices.");
  const board = await teamSdk.openTeam(invitation.coordinate, invitation.viewKey);
  if (!board) throw new Error("The shared project can't be reached right now. Try again.");
  const localFolder = folder?.trim();
  let id = unfinished.get(invitation.coordinate);
  if (!id) {
    const called = profileName(me);
    id = (
      await saveProject({
        name,
        goal: board.description,
        account: { pubkey: me, name: called === formatNpub(me) ? undefined : called },
        ...(localFolder ? { folder: localFolder } : {}),
      })
    ).id;
    unfinished.set(invitation.coordinate, id);
  } else if (localFolder) {
    await saveProject({ id, folder: localFolder });
  }
  await connectComputer(id, board);
  await teamSdk.acceptInvitation(invitation);
  unfinished.done(invitation.coordinate);
  teamChanged(board);
  return id;
}

export const declineInvitation = ({ invitation }: ProjectInvitation) =>
  teamSdk.dismissInvitation(invitation);
