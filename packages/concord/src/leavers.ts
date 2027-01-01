/**
 * People who leave a shared board by themselves (one in no organization). Only
 * what people on it signed counts, and nobody who leaves can hand theirs over.
 * So it goes on counting until an owner's or admin's app has signed it again,
 * which it does before it changes the keys.
 */
import {
  blindedPointer,
  decryptWithViewKey,
  foldTeam,
  KANBAN_KINDS,
  queryAll,
  viewKeyFromNsec,
  type KanbanBoard,
  type KanbanSDK,
  type NostrRuntime,
} from "@formstr/kanban-sdk";

/** The library doesn't say who left, and keeps what it reads with to itself. */
const runtimeOf = (sdk: KanbanSDK) =>
  (sdk as unknown as { ctx: { runtime: NostrRuntime } }).ctx.runtime;

/**
 * The board with those who left still on it, for reading cards and comments.
 * Not for who's on it. The same board if nobody's work is waiting.
 */
export async function withLeavers(sdk: KanbanSDK, board: KanbanBoard): Promise<KanbanBoard> {
  const { team } = board;
  // The keys are changed once their work is kept.
  if (!team?.needsKey) return board;
  const coordinate = `32301:${board.pubkey}:${board.id}`;
  const firstId = viewKeyFromNsec(team.firstKey).pubkey;
  const events: Parameters<typeof foldTeam>[2] = [];
  for (const e of await queryAll(runtimeOf(sdk), [team.relay], {
    kinds: [KANBAN_KINDS.teamChange],
    "#b": [blindedPointer(firstId, coordinate)],
  })) {
    try {
      const rows = JSON.parse(await decryptWithViewKey(team.firstKey, e.content)) as string[][];
      if (rows.some((r) => r[0] === "a" && r[1] === coordinate))
        events.push({ id: e.id, pubkey: e.pubkey, created_at: e.created_at, rows });
    } catch {
      /* not one of this board's */
    }
  }
  // Who was on it from the start, as the board itself says.
  const named = (tag: string) => board.rawTags.filter((t) => t[0] === tag).map((t) => t[1]);
  const first = { ...board, admins: named("admin"), participants: named("maintainer") };
  const now = foldTeam(first, firstId, events);
  // Somebody without the newest key left before it was made: that's been dealt with.
  const { holders } = now.keys.at(-1)!;

  const left = new Map<string, { admin: boolean; computers: (typeof team)["computers"] }>();
  now.counted.forEach((event, i) => {
    for (const [what, who] of event.rows) {
      if (what !== "remove" || !who) continue;
      left.delete(who);
      if (who !== event.pubkey || now.people.has(who) || !holders.has(who)) continue;
      const before = foldTeam(first, firstId, now.counted.slice(0, i));
      if (!before.people.has(who)) continue;
      left.set(who, {
        admin: before.admins.has(who),
        computers: [...before.computers.values()].filter((c) => c.person === who),
      });
    }
  });
  if (!left.size) return board;
  const gone = [...left];
  const here = new Set([...now.people, ...now.computers.keys()]);
  return {
    ...board,
    // Comments an admin kept for somebody else only count as theirs from an admin.
    admins: [...board.admins, ...gone.filter(([, l]) => l.admin).map(([p]) => p)],
    participants: [...board.participants, ...gone.filter(([, l]) => !l.admin).map(([p]) => p)],
    team: {
      ...team,
      computers: [
        ...team.computers,
        ...gone.flatMap(([, l]) => l.computers).filter((c) => !here.has(c.pubkey)),
      ],
    },
  };
}
