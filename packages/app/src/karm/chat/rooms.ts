/**
 * Which chats there are, and who belongs in them. People don't make groups: each
 * shared project has one, and so does each organization. Nobody has to be
 * added either: whoever has the project's keys has its chat.
 */
import {
  bytesToHex,
  groupKey,
  sha256,
  utf8ToBytes,
  type GroupKey,
  type Org,
} from "@formstr/concord";
import { boardOf } from "@formstr/concord/board";
import type { KanbanBoard } from "@formstr/kanban-team";
import { nip19 } from "nostr-tools";

import { movedTo } from "../orgs";
import { coordinateOf, peopleOn } from "../sharing";

/** Where messages are, and the key they're under. */
export interface Stream {
  channel: string;
  /** As Concord counts them, in an organization. */
  epoch?: number;
  key: GroupKey;
}
export interface Room {
  /** The project's address, or `org:`, the organization and the channel. */
  key: string;
  name: string;
  /** Its page, unless the project is on this computer. */
  path: string;
  /** Everyone, also you. Computers aren't in chats. */
  people: string[];
  /** To write under the first. The others are from before the keys were renewed. */
  streams: Stream[];
  /** What people who are gone wrote counts until then, in milliseconds: the
   * end of the second their keys were replaced in. */
  until: number;
  /** Something arrives here when the keys were renewed, and messages are elsewhere. */
  renewed?: GroupKey;
}

const secretOf = (nsec: string) => nip19.decode(nsec as `nsec1${string}`).data;

/** A shared project outside an organization: under keys made from the board's own. */
function roomOf(board: KanbanBoard): Room {
  const key = coordinateOf(board);
  const id = sha256(utf8ToBytes(key));
  const now = board.viewKey!;
  const before = board.team!.keys.filter((k) => k !== now).reverse();
  return {
    ...{ key, name: board.title.trim() || "Project", path: `/projects/shared/${board.id}` },
    people: peopleOn(board).map((p) => p.pubkey),
    streams: [now, ...before].map((nsec) => ({
      ...{ channel: bytesToHex(id), key: groupKey("karm/chat", secretOf(nsec), id, 0) },
    })),
    until: board.team!.lastChange * 1000 + 999,
    renewed: groupKey("karm/chat-renewed", secretOf(now), id, 0),
  };
}

/** An organization's projects are Concord channels, and so is the chat for everyone in it. */
function roomsIn(org: Org): Room[] {
  const { owner, given } = org.membership();
  const people = [...org.members(), ...org.left()]
    // The organization's own key is nobody.
    .filter((m) => !m.computerOf && m.pubkey !== owner)
    .map((m) => m.pubkey);
  const projects = new Set(org.projects().map((p) => p.id));
  const channels = org.roster.channels().filter((c) => !c.private);
  const others = channels.filter((c) => !projects.has(c.id)).length;
  return channels.map((channel) => {
    const { id, name } = channel;
    const project = projects.has(id);
    return {
      key: project ? coordinateOf(boardOf(org, channel)) : `org:${org.id}:${id}`,
      name: project ? name : others > 1 ? `${org.name} #${name}` : org.name,
      path: `/projects/org/${org.id}/${project ? "" : "chat/"}${id}`,
      ...{ people, until: given ? given.at + 999 : 0 },
      streams: org.projectKeys(id).map((k) => ({ channel: id, ...k })),
    };
  });
}

/** Everything you can chat in. A project that moved into an organization is only there. */
export function roomsFor(boards: KanbanBoard[], orgs: Org[]): Room[] {
  const ready = orgs.filter((o) => o.ready);
  const rooms = new Map(ready.flatMap(roomsIn).map((r) => [r.key, r]));
  for (const board of boards) {
    if (!board.team?.hasCurrentKey || !board.viewKey) continue;
    const room = roomOf(board);
    const moved = movedTo(ready, room.key, board.team.firstKey);
    if (!moved) rooms.set(room.key, room);
    // You were on it before too, so what was written there is still yours to read.
    else
      rooms.get(`32301:${moved.org.membership().owner}:${moved.id}`)?.streams.push(...room.streams);
  }
  return [...rooms.values()];
}

/** Where a chat is in Karm. */
export function roomPath(
  { key, path }: Pick<Room, "key" | "path">,
  projects: { id: string; shared?: { coordinate: string; removed?: unknown } }[],
): string {
  if (key.startsWith("org:")) return path;
  const here = projects.find((p) => p.shared?.coordinate === key && !p.shared.removed);
  return `${here ? `/projects/${here.id}` : path}?tab=chat`;
}
