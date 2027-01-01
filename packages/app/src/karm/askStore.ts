/** Questions about what agents want to change in an organization. Filled by orgSync.ts. */
import { create } from "zustand";

import type { Account } from "./accounts";
import type { OrgRequest, Shown } from "./orgRequests";

export interface Ask extends Shown {
  projectId: string;
  project: string;
  org: string;
  request: OrgRequest;
  /** Allowed, but it couldn't be sent. */
  problem?: string;
}
/** Something somebody asked this account's bot to do (home-node/src/botRequests.ts). */
export interface BotAsk {
  id: string;
  projectId: string;
  project: string;
  cardId: string;
  card: string;
  from: Account;
  /** Somebody's bot wrote it: whose. */
  botOf?: string;
  /** This account's own, from while the computer was off. */
  late?: boolean;
  text: string;
  /** In seconds. */
  at: number;
  account: string;
}
export type AskAnswer = "once" | "card" | "deny";

export const useOrgAsks = create<{
  asks: Ask[];
  /** For whichever accounts the computer has. */
  botAsks: BotAsk[];
  /** The card that's open: it shows its own. */
  openCard: string | null;
}>(() => ({ asks: [], botAsks: [], openCard: null }));
