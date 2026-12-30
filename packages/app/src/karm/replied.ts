/**
 * Conversations with a reply you haven't seen here, that aren't open as a tab.
 * (A tab keeps that itself: `unread`.) Remembered per computer.
 */
export interface Replied {
  sessionId: string;
  agent?: string;
}

const keyOf = (nodeNpub: string) => `karm:replied:${nodeNpub}`;
const MAX = 50;

export function loadReplied(nodeNpub: string | null | undefined): Replied[] {
  if (!nodeNpub) return [];
  try {
    const saved = JSON.parse(localStorage.getItem(keyOf(nodeNpub)) ?? "[]") as unknown;
    if (!Array.isArray(saved)) return [];
    return (saved as (Partial<Replied> | null)[]).flatMap((r) =>
      typeof r?.sessionId === "string"
        ? [{ sessionId: r.sessionId, ...(typeof r.agent === "string" ? { agent: r.agent } : {}) }]
        : [],
    );
  } catch {
    return [];
  }
}

export function saveReplied(nodeNpub: string | null | undefined, replied: Replied[]): void {
  if (!nodeNpub) return;
  try {
    if (replied.length) localStorage.setItem(keyOf(nodeNpub), JSON.stringify(replied));
    else localStorage.removeItem(keyOf(nodeNpub));
  } catch {
    /* storage unavailable: lasts for this run only */
  }
}

/** With this one as the latest. */
export const withReply = (all: Replied[], one: Replied): Replied[] =>
  [one, ...all.filter((r) => r.sessionId !== one.sessionId)].slice(0, MAX);
