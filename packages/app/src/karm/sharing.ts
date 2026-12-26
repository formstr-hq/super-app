/**
 * Sharing a project with other people, from the app. The person's own key signs
 * who is on it, here; the computer keeps the board in step with a key of its own
 * (home-node/src/teamBoards.ts), so agents' work goes out with the app closed.
 */
import { signerManager } from "@formstr/core";
import {
  isTeamBoard,
  KanbanSDK,
  type BoardInvitation,
  type KanbanBoard,
} from "@formstr/kanban-team";

import { formatNpub } from "../lib/npub";
import { profileName } from "../lib/profileCache";

import { karmRequest } from "./agentStore";
import { COLUMNS } from "./boards";
import { saveProject, type Project } from "./projects";

const signer = {
  getPublicKey: async () => (await signerManager.getSigner()).getPublicKey(),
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
    return s.nip44Decrypt(pubkey, text);
  },
};
const NO_ENCRYPTION = "This way of signing in can't share projects. Sign in another way.";

export const teamSdk = new KanbanSDK({ signer });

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

const coordinateOf = (board: KanbanBoard) => `32301:${board.pubkey}:${board.id}`;

/** The signed-in account, which has to be the one the project uses. */
async function meIn(project: Project): Promise<string> {
  const me = await signer.getPublicKey();
  if (project.account && project.account.pubkey !== me)
    throw new Error(
      `This project uses ${project.account.name ?? formatNpub(project.account.pubkey)}. Switch to that account first.`,
    );
  return me;
}

/** Record work in the project as this account, which has to be on the computer. */
async function setAccount(project: Project, me: string): Promise<void> {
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

/** Let the computer work on the shared board, and start keeping it in step. */
async function connectComputer(projectId: string, board: KanbanBoard): Promise<KanbanBoard> {
  const computer = await karmRequest<{ pubkey: string; name: string }>("share/computer", {
    projectId,
  });
  const known = board.team!.computers.some((c) => c.pubkey === computer.pubkey);
  const next = known ? board : await teamSdk.changeTeam(board, { addComputers: [computer] });
  await karmRequest("share/start", {
    projectId,
    coordinate: coordinateOf(next),
    key: next.team!.firstKey,
  });
  return next;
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
  const begun = unfinished.get(project.id)?.split(" ");
  let board = begun ? await teamSdk.openTeam(begun[0], begun[1]) : null;
  if (!board || board.pubkey !== me) {
    board = await teamSdk.createTeamBoard({
      title: project.name,
      description: project.goal ?? "",
      columns: COLUMNS.map((c, order) => ({ ...c, order })),
    });
    unfinished.set(project.id, `${coordinateOf(board)} ${board.team!.firstKey}`);
  }
  board = await connectComputer(project.id, board);
  unfinished.done(project.id);
  return board;
}

/** The shared board, as the signed-in account sees it. */
export async function openShared(project: Project): Promise<{ board: KanbanBoard; me: string }> {
  const me = await meIn(project);
  const { coordinate, key } = await karmRequest<{ coordinate: string; key: string }>("share/info", {
    projectId: project.id,
  });
  const board = await teamSdk.openTeam(coordinate, key);
  if (!board) throw new Error("The shared project can't be reached right now. Try again.");
  return { board: await withKey(board, me), me };
}

/** Two people were removed at once, or someone withdrew a computer: an admin's app finishes it. */
const withKey = async (board: KanbanBoard, me: string) =>
  board.team!.needsKey && (board.pubkey === me || board.admins.includes(me))
    ? teamSdk.renewTeamKey(board)
    : board;

/**
 * The shared projects of the signed-in account, found without any computer:
 * where each board is and its key are in the account's own encrypted list.
 */
const savedBoards = async () => {
  const all = (await teamSdk.fetchBoardLists()).flatMap((l) => l.boards);
  return [...new Map(all.filter((b) => b.viewKey).map((b) => [b.coordinate, b])).values()];
};

async function openSaved(coordinate: string, key: string): Promise<KanbanBoard | null> {
  const me = await signer.getPublicKey();
  const board = await teamSdk.openTeam(coordinate, key);
  // Kanban's own boards are in the same list, and people get removed.
  const mine = board && isTeamBoard(board) && peopleOn(board).some((p) => p.pubkey === me);
  return mine ? board : null;
}

export async function mySharedProjects(): Promise<KanbanBoard[]> {
  const boards = await Promise.all(
    (await savedBoards()).map((b) => openSaved(b.coordinate, b.viewKey!).catch(() => null)),
  );
  return boards.filter((b) => b !== null).sort((a, b) => a.title.localeCompare(b.title));
}

export async function mySharedProject(id: string): Promise<KanbanBoard> {
  const saved = (await savedBoards()).find((b) => b.coordinate.endsWith(`:${id}`));
  const board = saved && (await openSaved(saved.coordinate, saved.viewKey!));
  if (!board)
    throw new Error("This shared project can’t be opened. You may be offline, or no longer on it.");
  return withKey(board, await signer.getPublicKey());
}

export async function changePeople(
  project: Project,
  board: KanbanBoard,
  change: Parameters<typeof teamSdk.changeTeam>[1],
): Promise<KanbanBoard> {
  await meIn(project);
  const next = await teamSdk.changeTeam(board, change);
  // It hears by itself too; this is only sooner.
  void karmRequest("share/refresh", { projectId: project.id }).catch(() => {});
  return next;
}

/** Leave a shared project. The cards stay here, as they are now. */
export async function leaveProject(project: Project, board: KanbanBoard): Promise<void> {
  const me = await meIn(project);
  await teamSdk.changeTeam(board, { remove: [me] });
  await teamSdk.leaveBoard(board);
  await karmRequest("share/stop", { projectId: project.id });
}

export interface ProjectInvitation {
  name: string;
  from: string;
  invitation: BoardInvitation;
}

/** Projects the signed-in account was invited to and isn't on yet, from this computer. */
export async function projectInvitations(projects: Project[]): Promise<ProjectInvitation[]> {
  const here = new Set(projects.flatMap((p) => (p.shared ? [p.shared.coordinate] : [])));
  const me = await signer.getPublicKey();
  const found = await Promise.all(
    (await teamSdk.fetchInvitations())
      .filter((i) => !here.has(i.coordinate))
      .map(async (invitation): Promise<ProjectInvitation[]> => {
        const board = await teamSdk
          .openTeam(invitation.coordinate, invitation.viewKey)
          .catch(() => null);
        // Kanban has its own boards and invitations; and one can be taken back.
        if (!board || !isTeamBoard(board) || !peopleOn(board).some((p) => p.pubkey === me))
          return [];
        return [{ name: board.title, from: invitation.inviterPubkey, invitation }];
      }),
  );
  return found.flat();
}

/** Join: a project here, with the shared board as its board. Returns its id. */
export async function acceptInvitation({ name, invitation }: ProjectInvitation): Promise<string> {
  const me = await signer.getPublicKey();
  const { accounts = [] } = await karmRequest<{ accounts?: string[] }>("projects/accounts");
  if (!accounts.includes(me))
    throw new Error("Add your account to the computer first: on the computer, open Devices.");
  const board = await teamSdk.openTeam(invitation.coordinate, invitation.viewKey);
  if (!board) throw new Error("The shared project can't be reached right now. Try again.");
  let id = unfinished.get(invitation.coordinate);
  if (!id) {
    const called = profileName(me);
    id = (
      await saveProject({
        name,
        goal: board.description,
        account: { pubkey: me, name: called === formatNpub(me) ? undefined : called },
      })
    ).id;
    unfinished.set(invitation.coordinate, id);
  }
  await connectComputer(id, board);
  await teamSdk.acceptInvitation(invitation);
  unfinished.done(invitation.coordinate);
  return id;
}

export const declineInvitation = ({ invitation }: ProjectInvitation) =>
  teamSdk.dismissInvitation(invitation);
