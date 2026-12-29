import { relayManager } from "@formstr/core";
import type { Filter } from "nostr-tools";

/** One module's standing interest: what to keep warm, and where it lives. */
export interface AppScope {
  module: string;
  filters: Filter[];
  relays: string[];
  /**
   * Should a change here invalidate a store?
   *
   * False means the scope is kept warm but not watched — the module already runs
   * its own live subscription, and a second one would decode everything twice.
   */
  watch: boolean;
}

/**
 * The reads Karm fires on mount, hoisted to boot. The standalone app surfaces
 * are gone from this app, so only the profile and deletion tombstones remain.
 *
 * Deliberately narrow: each filter is pinned to the user, because a standing
 * interest on a whole kind would have the worker sync the relay's entire
 * history of it.
 */
export function scopesFor(pubkey: string): AppScope[] {
  return [
    {
      module: "profile",
      filters: [{ kinds: [0], authors: [pubkey] }],
      // Profile reads are not module-scoped: the agent's profile service reads
      // from the user's whole relay set, so the warm interest must too.
      relays: relayManager.getAllRelays(),
      watch: true,
    },
    {
      module: "deletions",
      /**
       * Every SDK read pairs itself with a deletion query. Left uncovered it
       * pays the full cold quiet window on every refetch.
       */
      filters: [{ kinds: [5], authors: [pubkey] }],
      relays: relayManager.getAllRelays(),
      // A tombstone the user wrote is already reflected by the store that wrote
      // it; what matters here is that the scope stays warm.
      watch: false,
    },
  ];
}
