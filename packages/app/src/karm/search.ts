/** Finding words in cards and messages. The computer looks (home-node/src/search.ts). */
import { useEffect, useState } from "react";

import { JsonRpcError } from "../ai/acp/jsonrpc";

import { karmRequest } from "./agentStore";

interface Found {
  cards: Array<{ projectId: string; cardId: string; title: string; text?: string }>;
  /** The latest message with the words, by conversation. */
  messages: Array<{ sessionId: string; agent?: string; cwd?: string; text: string }>;
}

const NOTHING: Found = { cards: [], messages: [] };
/** Typing goes on for a bit. */
const PAUSE_MS = 250;

export function useSearch(query: string) {
  const q = query.trim();
  const wanted = q.length >= 2;
  const [answer, setAnswer] = useState<{ to: string; found: Found; problem?: string }>();

  useEffect(() => {
    if (!wanted) return setAnswer(undefined);
    let current = true;
    const timer = setTimeout(() => {
      karmRequest<Found>("search", { query: q }).then(
        (res) => current && setAnswer({ to: q, found: { ...NOTHING, ...res } }),
        (e: unknown) =>
          current &&
          setAnswer({
            to: q,
            found: NOTHING,
            problem:
              e instanceof JsonRpcError
                ? "Finding cards and messages needs the latest Karm on your computer."
                : "Your computer isn’t connected, so cards and messages can’t be searched.",
          }),
      );
    }, PAUSE_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [q, wanted]);

  return {
    /** The last answer stays while you type on. */
    found: (wanted && answer?.found) || NOTHING,
    searching: wanted && answer?.to !== q,
    problem: wanted ? answer?.problem : undefined,
  };
}
