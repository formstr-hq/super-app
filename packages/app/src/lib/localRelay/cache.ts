import type { EventCache } from "@formstr/core";
import type { DataLayer } from "@formstr/local-relay";
import type { Event, Filter } from "nostr-tools";

type Store = Pick<DataLayer, "observe" | "addEvents">;

/** How long the store may take to be read from disk after the worker starts. */
const LOADING_MS = 800;
const GIVE_UP_MS = 2000;

/** `loaded` settles when something was read, as it all loads at once, or after `LOADING_MS`. */
let store: { layer: Store; loaded: Promise<void>; seen: () => void } | null = null;

export function setCacheStore(layer: Store | null): void {
  if (!layer) {
    store = null;
    return;
  }
  let seen = () => {};
  const loaded = new Promise<void>((resolve) => {
    seen = resolve;
    setTimeout(resolve, LOADING_MS);
  });
  store = { layer, loaded, seen };
}

/**
 * The signed-in account's local relay as a plain cache: reads never touch the
 * network. For code that has to know which relays really answered, and so does
 * its own networking (karm/sharing.ts). Empty while signed out.
 */
export const localCache: EventCache = {
  read(filter: Filter): Promise<Event[]> {
    if (!store) return Promise.resolve([]);
    const { layer, loaded, seen } = store;
    return new Promise((resolve) => {
      const found = new Map<string, Event>();
      let settle: ReturnType<typeof setTimeout> | undefined;
      const finish = () => {
        clearTimeout(settle);
        clearTimeout(giveUp);
        handle.unobserve();
        resolve([...found.values()]);
      };
      const finishIn = (ms: number) => {
        clearTimeout(settle);
        settle = setTimeout(finish, ms);
      };
      const giveUp = setTimeout(finish, GIVE_UP_MS);
      const handle = layer.observe(
        [filter],
        {
          onEvent: (event) => {
            seen();
            found.set(event.id, event);
            finishIn(30);
          },
          onEose: () =>
            // Right after starting, "nothing" may only mean "not loaded yet".
            found.size > 0 ? finishIn(0) : void loaded.then(() => finishIn(30)),
        },
        { localOnly: true },
      );
    });
  },
  write(events: Event[]): void {
    store?.layer.addEvents(events);
  },
};
