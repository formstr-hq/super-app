/**
 * Asking a teammate's computer to run an agent on a card.
 *
 * The request is signed by the person's own account and encrypted to the key
 * the computer has on the shared project. It can only name a project, a card,
 * an agent and a model: the computer fills in the folder, tools and everything
 * else. Whether it does anything is up to the computer (home-node/src/
 * teamRuns.ts), which doesn't answer people it hasn't been told to allow.
 */
import { nip44Decrypt, nip44Encrypt, type NostrSigner } from "@formstr/core";
import { verifyEvent, type Event } from "nostr-tools";

import type { TransportRuntime } from "./types";

/** Ephemeral: relays pass it on and don't keep it. */
export const RUN_KIND = 20053;
/** How long a request may be acted on. */
export const RUN_VALID_SECONDS = 120;
/** Clocks differ. Nothing further from now than this is accepted. */
export const RUN_MAX_SKEW_SECONDS = 300;

export interface RunModel {
  id: string;
  name: string;
}

/** An agent on a computer, as people who may use it see it. */
export interface RunAgent {
  id: string;
  name: string;
  default?: boolean;
  /** The models it offered last time it ran; empty if that isn't known yet. */
  models: RunModel[];
}

/** What someone wants from a computer. */
export type RunAsk =
  | { type: "agents" }
  | { type: "run"; card: string; agent: string; model?: string };

export type RunRequest = RunAsk & {
  /** The same each time it's sent again; works once. */
  id: string;
  /** The shared project's address. */
  project: string;
  /** Seconds. */
  expiresAt: number;
};

export interface RunAnswer {
  type: "answer";
  /** The request's id. */
  to: string;
  ok: boolean;
  /** The computer's name. */
  computer?: string;
  agents?: RunAgent[];
  /** Why not, in plain words. */
  error?: string;
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const nowSeconds = () => Math.floor(Date.now() / 1000);

async function sealed(signer: NostrSigner, to: string, body: object): Promise<Event> {
  return signer.signEvent({
    kind: RUN_KIND,
    created_at: nowSeconds(),
    tags: [["p", to]],
    content: await nip44Encrypt(signer, to, JSON.stringify(body)),
  });
}

/** Signed, unchanged, and addressed to `me`? Says nothing about who may send it. */
export function isRunEventFor(event: Event, me: string): boolean {
  const to = event.tags.filter((t) => t[0] === "p");
  if (event.kind !== RUN_KIND || to.length !== 1 || to[0][1] !== me) return false;
  try {
    // A copy without nostr-tools' "already verified" mark, so it's really checked.
    const { id, pubkey, created_at, kind, tags, content, sig } = event;
    return verifyEvent({ id, pubkey, created_at, kind, tags, content, sig });
  } catch {
    return false;
  }
}

export const sealRunRequest = (signer: NostrSigner, computer: string, request: RunRequest) =>
  sealed(signer, computer, request);

export const sealRunAnswer = (signer: NostrSigner, person: string, answer: RunAnswer) =>
  sealed(signer, person, answer);

/** Read a request. Null unless every part of it is what it should be. */
export async function openRunRequest(
  signer: NostrSigner,
  event: Event,
): Promise<RunRequest | null> {
  try {
    const r = JSON.parse(await nip44Decrypt(signer, event.pubkey, event.content)) as Record<
      string,
      unknown
    >;
    const { type, id, project, expiresAt, card, agent, model } = r;
    if (typeof id !== "string" || !UUID.test(id)) return null;
    if (typeof project !== "string" || !Number.isInteger(expiresAt)) return null;
    const common = { id, project, expiresAt: expiresAt as number };
    if (type === "agents") return { ...common, type };
    if (type !== "run" || typeof card !== "string" || typeof agent !== "string" || !agent)
      return null;
    if (model !== undefined && (typeof model !== "string" || !model)) return null;
    // Only these: anything else that was sent goes no further.
    return { ...common, type, card, agent, ...(model ? { model: model as string } : {}) };
  } catch {
    return null;
  }
}

/** Is it recent, by this computer's clock? */
export function isRunRequestCurrent(
  event: Event,
  request: RunRequest,
  now = nowSeconds(),
): boolean {
  return (
    Math.abs(now - event.created_at) <= RUN_MAX_SKEW_SECONDS &&
    request.expiresAt >= now &&
    request.expiresAt <= now + RUN_MAX_SKEW_SECONDS + RUN_VALID_SECONDS
  );
}

async function openRunAnswer(signer: NostrSigner, event: Event): Promise<RunAnswer | null> {
  try {
    const a = JSON.parse(await nip44Decrypt(signer, event.pubkey, event.content)) as RunAnswer;
    return a?.type === "answer" && typeof a.to === "string" && typeof a.ok === "boolean" ? a : null;
  } catch {
    return null;
  }
}

/**
 * Ask a computer and wait for its answer. Null if none comes: it's off, or its
 * owner hasn't allowed this account (it doesn't say which).
 */
export async function askComputer(opts: {
  runtime: TransportRuntime;
  signer: NostrSigner;
  relays: string[];
  /** The key the computer has on the project. */
  computer: string;
  project: string;
  ask: RunAsk;
  /** How long to wait once it has been sent. */
  timeoutMs?: number;
  resendMs?: number;
}): Promise<RunAnswer | null> {
  const { runtime, signer, relays, computer } = opts;
  const me = await signer.getPublicKey();
  const request: RunRequest = {
    ...opts.ask,
    id: globalThis.crypto.randomUUID(),
    project: opts.project,
    expiresAt: nowSeconds() + RUN_VALID_SECONDS,
  };
  let answered: (a: RunAnswer | null) => void = () => {};
  const answer = new Promise<RunAnswer | null>((resolve) => (answered = resolve));
  let listening: () => void = () => {};
  const ready = new Promise<void>((resolve) => (listening = resolve));
  const handle = runtime.subscribe(
    relays,
    [{ kinds: [RUN_KIND], authors: [computer], "#p": [me] }],
    {
      onEvent: (event) => {
        if (event.pubkey !== computer || !isRunEventFor(event, me)) return;
        void openRunAnswer(signer, event).then((a) => a?.to === request.id && answered(a));
      },
      onEose: listening,
    },
  );
  const timers: ReturnType<typeof setTimeout>[] = [];
  const after = (ms: number, what: () => void) => void timers.push(setTimeout(what, ms));
  try {
    after(3000, listening);
    await ready;
    // A new event each time: relays and the computer drop one they've seen before.
    const send = async () =>
      runtime.publish(relays, await sealRunRequest(signer, computer, request));
    await send();
    after(opts.resendMs ?? 5000, () => void send().catch(() => {}));
    after(opts.timeoutMs ?? 12_000, () => answered(null));
    return await answer;
  } finally {
    for (const timer of timers) clearTimeout(timer);
    handle.unsub();
  }
}
