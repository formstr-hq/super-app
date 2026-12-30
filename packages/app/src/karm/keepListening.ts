import type { Event, EventTemplate, Filter, VerifiedEvent } from "nostr-tools";
import type { SimplePool } from "nostr-tools/pool";

const RETRY_MS = [2_000, 5_000, 10_000, 30_000, 60_000];

/**
 * Listen to each relay, and again whenever its connection drops.
 *
 * Not the pool's `enableReconnect`: it then asks only for events dated after the
 * last one it saw. Private messages are dated back on purpose, and people's
 * clocks differ, so it would silently miss some.
 *
 * An event comes once from each relay that has it.
 */
export function keepListening(
  pool: Pick<SimplePool, "subscribeMany">,
  relays: string[],
  {
    filter,
    onEvent,
    onCaughtUp,
    onauth,
  }: {
    /** Asked for each time, so that it can go on from where that relay was. */
    filter: (relay: string) => Filter;
    onEvent: (event: Event) => void;
    /** The relay has given everything it had. */
    onCaughtUp?: (relay: string) => void;
    onauth?: (event: EventTemplate) => Promise<VerifiedEvent>;
  },
): () => void {
  let stopped = false;
  const again = new Map<string, () => void>();
  const closers = new Map<string, { close: (reason?: string) => void }>();

  const listen = (relay: string, failures: number) => {
    let answered = false;
    let over = false;
    const closer = pool.subscribeMany([relay], filter(relay), {
      onauth,
      onevent: (event) => {
        if (!stopped) onEvent(event);
      },
      oneose: () => {
        // A relay that couldn't be reached also counts as finished; it closes then too.
        setTimeout(() => {
          if (stopped || over) return;
          answered = true;
          onCaughtUp?.(relay);
        });
      },
      onclose: () => {
        over = true;
        if (stopped) return;
        const next = answered ? 0 : failures + 1;
        const retry = () => {
          clearTimeout(timer);
          again.delete(relay);
          if (!stopped) listen(relay, next);
        };
        const timer = setTimeout(retry, RETRY_MS[Math.min(next, RETRY_MS.length - 1)]);
        again.set(relay, retry);
      },
    });
    closers.set(relay, closer);
  };
  relays.forEach((relay) => listen(relay, 0));

  const online = () => [...again.values()].forEach((retry) => retry());
  globalThis.window?.addEventListener("online", online);
  return () => {
    stopped = true;
    globalThis.window?.removeEventListener("online", online);
    closers.forEach((c) => c.close());
  };
}
