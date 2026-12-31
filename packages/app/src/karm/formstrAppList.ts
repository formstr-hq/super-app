/** The person's Formstr apps: which there are, which they've used, and which agents may ask for. */
import { nostrRuntime, relayManager } from "@formstr/core";

import { karmRequest } from "./agentStore";

export type FormstrApp = "forms" | "calendar" | "pages" | "polls" | "drive";

/** `kinds`: what the app publishes under the person's own account, private things included. */
export const FORMSTR_APPS: ReadonlyArray<{
  id: FormstrApp;
  name: string;
  does: string;
  kinds: number[];
}> = [
  {
    ...{ id: "forms", name: "Formstr Forms", does: "Make forms and read their answers" },
    kinds: [30168, 14083],
  },
  {
    ...{ id: "calendar", name: "Formstr Calendar", does: "See and plan events" },
    kinds: [31922, 31923, 32678, 32123, 31925, 31927, 32680],
  },
  {
    ...{ id: "pages", name: "Formstr Pages", does: "Read and write your documents" },
    kinds: [33457, 34579],
  },
  {
    ...{ id: "polls", name: "Formstr Polls", does: "Make polls and see the votes" },
    kinds: [1068, 1018, 1070],
  },
  {
    ...{ id: "drive", name: "Formstr Drive", does: "Find, open and upload files" },
    kinds: [34578],
  },
];

type On = Partial<Record<FormstrApp, boolean>>;
const ask = async (what: string, params = {}): Promise<On | null> =>
  (await karmRequest<{ apps?: On }>(`apps/${what}`, params))?.apps ?? null;

/** Which are on, on the connected computer. */
export const listApps = () => ask("list");
export const saveApp = (app: FormstrApp, on: boolean) => ask("save", { app, on });

/**
 * Has this account used the app? Only says yes for something it published
 * itself; relays that don't answer look the same as no. Needs no unlocking.
 */
export async function hasUsed(app: FormstrApp, pubkey: string): Promise<boolean> {
  const { kinds } = FORMSTR_APPS.find((a) => a.id === app)!;
  const found = await nostrRuntime
    .querySync(relayManager.getRelaysForModule(app), { kinds, authors: [pubkey], limit: 1 })
    .catch(() => []);
  return found.length > 0;
}
