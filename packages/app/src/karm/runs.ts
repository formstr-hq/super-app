/**
 * Which agents and models there are to give a card to: on the computer this app
 * is connected to, and on the computers of teammates who allowed it.
 *
 * Those are asked with a message the signed-in account signs. A computer that
 * is off, or whose owner didn't allow this account, doesn't answer, so it isn't
 * shown (home-node/src/teamRuns.ts).
 */
import { SHARED_BOARD_RELAYS } from "@formstr/core";
import type { KanbanBoard } from "@formstr/kanban-team";
import { askComputer, type RunAgent } from "@formstr/nostr-transport";

import { karmRequest, useAgentStore } from "./agentStore";
import { coordinateOf, peopleOn, signer, teamRelays } from "./sharing";

export type { RunAgent };

/** The agents on the connected computer. */
export async function agentsHere(): Promise<RunAgent[]> {
  const plain = () =>
    useAgentStore.getState().agents.map(({ id, name, default: d }) => ({
      ...{ id, name, default: d },
      models: [],
    }));
  try {
    const { agents } = await karmRequest<{ agents?: RunAgent[] }>("agents");
    return agents ?? plain();
  } catch {
    // An older Karm there: its agents, without their models.
    return plain();
  }
}

/** A computer that said this account may use its agents. */
export interface OtherComputer {
  /** Its key on the project. */
  pubkey: string;
  name: string;
  /** Whose it is. */
  person: string;
  agents: RunAgent[];
}

const ask = (
  board: KanbanBoard,
  computer: string,
  what: Parameters<typeof askComputer>[0]["ask"],
) =>
  askComputer({
    runtime: teamRelays,
    signer,
    relays: SHARED_BOARD_RELAYS,
    computer,
    project: coordinateOf(board),
    ask: what,
  });

/** Ask every computer on the board, except the connected one. */
export async function otherComputers(
  board: KanbanBoard,
  projectId?: string,
): Promise<OtherComputer[]> {
  const me = await signer.getPublicKey();
  if (!peopleOn(board).some((p) => p.pubkey === me))
    throw new Error("The account you’re signed in with isn’t on this project. Switch to it first.");
  const here = projectId
    ? await karmRequest<{ pubkey: string }>("share/computer", { projectId }).then(
        (c) => c.pubkey,
        () => undefined,
      )
    : undefined;
  const computers = (board.team?.computers ?? []).filter((c) => c.pubkey !== here);
  teamRelays.wake();
  const problems: unknown[] = [];
  const found = await Promise.all(
    computers.map(async ({ pubkey, person, name }): Promise<OtherComputer[]> => {
      const answer = await ask(board, pubkey, { type: "agents" }).catch((e) => {
        problems.push(e);
        return null;
      });
      if (!answer?.ok || !answer.agents?.length) return [];
      return [{ pubkey, person, name: answer.computer ?? name, agents: answer.agents }];
    }),
  );
  // "None" has to mean that nobody answered, not that nobody was asked.
  if (!found.flat().length && problems.length) throw problems[0];
  return found.flat();
}

export async function runOnOther(
  board: KanbanBoard,
  computer: OtherComputer,
  run: { card: string; agent: string; model?: string },
): Promise<void> {
  const answer = await ask(board, computer.pubkey, { type: "run", ...run });
  if (!answer)
    throw new Error(
      `${computer.name} didn’t answer. It may still have started: look at the card before you try again.`,
    );
  if (!answer.ok) throw new Error(answer.error ?? `${computer.name} refused.`);
}
