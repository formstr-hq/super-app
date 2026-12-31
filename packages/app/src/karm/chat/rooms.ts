/**
 * Which chats there should be, and who belongs in them. People don't make
 * groups: each shared project has one, with whoever is on the project, and
 * someone with several projects can have one for everyone on them.
 */
import type { KanbanBoard } from "@formstr/kanban-team";

import { coordinateOf, peopleOn } from "../sharing";

export interface Room {
  /** The project's address, or `everyone:` and whose projects. */
  key: string;
  name: string;
  /** Whoever owns the project. Their Karm makes the chat. */
  owner: string;
  /** They keep the people in step too, so that nobody has to wait for the owner. */
  admins: string[];
  /** Everyone, also the owner. Only known to those who keep it in step. */
  people: string[];
}

const KEY = /\((32301:([0-9a-f]{64}):[^\s()]+|everyone:([0-9a-f]{64}))\)$/;

export const everyoneKey = (owner: string) => `everyone:${owner}`;

/**
 * What the chat says about itself. The key in it is how the others' Karm knows
 * which project it's for, in the invitation and once they're in.
 */
export const aboutRoom = (key: string) =>
  key.startsWith("everyone:")
    ? `For everyone on one person’s projects in Karm. (${key})`
    : `The chat of a project in Karm. (${key})`;

/** Which project it's for. Anyone can write one of those: only the project's owner counts. */
export function roomIn(about: string | undefined, owner: string): string | null {
  const [, key, ofProject, ofPerson] = KEY.exec(about ?? "") ?? [];
  return key && (ofProject ?? ofPerson) === owner ? key : null;
}

/** Concord takes names of up to 64 bytes. */
export function roomName(name: string): string {
  let short = name.trim() || "Project";
  while (new TextEncoder().encode(short).length > 64) short = [...short].slice(0, -1).join("");
  return short;
}

export function roomsFor(boards: KanbanBoard[], me: string): Room[] {
  const projects = boards.map((board) => ({
    key: coordinateOf(board),
    name: roomName(board.title),
    owner: board.pubkey,
    admins: board.admins,
    people: peopleOn(board).map((p) => p.pubkey),
  }));
  const owners = [...new Set(projects.map((p) => p.owner))];
  const everyone = owners.map((owner) => ({
    key: everyoneKey(owner),
    name: "Everyone",
    owner,
    admins: [],
    people:
      owner === me
        ? [...new Set(projects.filter((p) => p.owner === me).flatMap((p) => p.people))]
        : [],
  }));
  return [...projects, ...everyone];
}

/** Where a chat is in Karm. */
export function roomPath(key: string, projects: { id: string; shared?: { coordinate: string } }[]) {
  if (key.startsWith("everyone:")) return `/projects/everyone/${key.slice("everyone:".length)}`;
  const here = projects.find((p) => p.shared?.coordinate === key);
  return here
    ? `/projects/${here.id}?tab=chat`
    : `/projects/shared/${key.split(":").slice(2).join(":")}?tab=chat`;
}
