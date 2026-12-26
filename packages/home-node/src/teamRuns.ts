/**
 * Teammates asking this computer to run an agent on a shared project's card
 * (the messages are in @formstr/nostr-transport, runRequests.ts).
 *
 * Someone is answered only if they were allowed on this computer (runAccess.ts)
 * and are on the project right now. Anyone else hears nothing, so they can't
 * tell which agents are here, or whether the computer is on. When in doubt: no.
 */
import { hostname } from "node:os";

import {
  isRunEventFor,
  isRunRequestCurrent,
  openRunRequest,
  type RunAgent,
  type RunAnswer,
  type RunModel,
  type RunRequest,
} from "@formstr/nostr-transport";
import type { Event } from "nostr-tools";

import type { CardWork } from "./cardWork.js";
import type { ProjectStore } from "./projects.js";
import type { RunAccess } from "./runAccess.js";
import type { TeamBoards } from "./teamBoards.js";

type Answer = Omit<RunAnswer, "type" | "to">;

export class TeamRuns {
  /** Answers given, by request, for when one gets lost and the request comes again. */
  private readonly answers = new Map<string, Promise<Answer>>();

  constructor(
    private readonly deps: {
      access: RunAccess;
      projects: ProjectStore;
      team: Pick<TeamBoards, "signer" | "answerRun" | "isOnProject">;
      cards: CardWork;
      agents: () => RunAgent[];
      log?: (line: string) => void;
    },
  ) {
    deps.access.onRemoved((pubkey) => deps.cards.stopRunsOf(pubkey));
  }

  /** Something addressed to this computer's key on a project. */
  async heard(projectId: string, event: Event): Promise<void> {
    const { access, projects, team } = this.deps;
    // Strangers get no further than this.
    if (!access.allows(event.pubkey)) return;
    const signer = team.signer(projectId);
    if (!isRunEventFor(event, await signer.getPublicKey())) return;
    const request = await openRunRequest(signer, event);
    if (!request || request.project !== projects.find(projectId).shared?.coordinate) return;
    if (!projects.accountOf(projectId)) return;

    const reply = (answer: Answer) =>
      team.answerRun(projectId, event.pubkey, { type: "answer", to: request.id, ...answer });
    if (!isRunRequestCurrent(event, request))
      return reply({
        ok: false,
        error: "The request came too late, or the two computers' clocks differ. Try again.",
      });

    const key = `${event.pubkey}:${request.id}`;
    let answer = this.answers.get(key);
    if (!answer) {
      answer = this.act(projectId, event.pubkey, request);
      this.answers.set(key, answer);
      setTimeout(() => this.answers.delete(key), 10 * 60_000).unref();
    }
    let said: Answer | null;
    try {
      said = await answer;
    } catch (e) {
      said = { ok: false, error: (e as Error).message };
    }
    // Withdrawn meanwhile, or not on the project: nothing to say.
    if (access.allows(event.pubkey) && said !== NOT_ON_IT) await reply(said);
  }

  private async act(projectId: string, pubkey: string, request: RunRequest): Promise<Answer> {
    const { access, cards, projects, team } = this.deps;
    // Marked first: if anything goes wrong after this, it still doesn't work twice.
    if (request.type === "run" && !access.use(pubkey, request.id, request.expiresAt))
      throw new Error("This was already asked.");
    if (!(await team.isOnProject(projectId, pubkey))) return NOT_ON_IT;

    const agents = this.deps.agents();
    if (request.type === "agents") return { ok: true, computer: hostname(), agents };

    const agent = agents.find((a) => a.id === request.agent);
    if (!agent) throw new Error("That agent isn't on this computer any more.");
    const { model } = request;
    if (model && !agent.models.some((m: RunModel) => m.id === model))
      throw new Error(`${agent.name} doesn't offer that model here.`);
    // That took a moment: it has to be true now.
    const allowed = () =>
      access.allows(pubkey) &&
      projects.find(projectId).shared?.coordinate === request.project &&
      !!projects.accountOf(projectId);
    if (!allowed()) return NOT_ON_IT;
    cards.checkFree(projectId, request.card);

    const by = access.account(pubkey);
    let run: string | undefined;
    void cards
      .giveFor(projectId, request.card, {
        agent: agent.id,
        model,
        by,
        allowed,
        began: ({ title, model: name }) => {
          run = access.began({
            by,
            project: projects.find(projectId).name,
            card: title,
            agent: agent.name,
            model: name,
          });
        },
        ended: (how) => {
          try {
            if (run) access.ended(run, how);
          } catch (e) {
            this.deps.log?.((e as Error).message);
          }
        },
      })
      .catch((e: Error) => this.deps.log?.(`a teammate's run didn't start: ${e.message}`));
    return { ok: true, computer: hostname() };
  }
}

/** Not an answer: they aren't told anything. */
const NOT_ON_IT: Answer = { ok: false };
