/** Questions about what agents want to change in an organization. Filled by orgSync.ts. */
import { create } from "zustand";

import type { OrgRequest, Shown } from "./orgRequests";

export interface Ask extends Shown {
  projectId: string;
  project: string;
  org: string;
  request: OrgRequest;
  /** Allowed, but it couldn't be sent. */
  problem?: string;
}
export type AskAnswer = "once" | "card" | "deny";

export const useOrgAsks = create<{
  asks: Ask[];
  /** The card that's open: it shows its own. */
  openCard: string | null;
}>(() => ({ asks: [], openCard: null }));
