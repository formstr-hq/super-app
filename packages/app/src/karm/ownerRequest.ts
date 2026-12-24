/**
 * The desktop app asks the signed-in account to sign a short-lived event before
 * it asks the home node to add that account. The home node verifies this event
 * before waiting for a yes on the computer.
 */
import { signerManager } from "@formstr/core";
import { nip19, type EventTemplate, type VerifiedEvent } from "nostr-tools";

export const OWNER_EVENT_KIND = 27235;
export const OWNER_REQUEST_PATH = "/api/owner";
export const OWNER_REQUEST_ACTION = "set-owner";

/**
 * Build the add-account request event for a node. Keep in sync with
 * packages/home-node/src/owner.ts.
 */
export function ownerRequestTemplate(
  nodePubkey: string,
  createdAt = Math.floor(Date.now() / 1000),
): EventTemplate {
  return {
    kind: OWNER_EVENT_KIND,
    created_at: createdAt,
    tags: [
      ["u", OWNER_REQUEST_PATH],
      ["method", "POST"],
      ["action", OWNER_REQUEST_ACTION],
      ["p", nodePubkey],
    ],
    content: "",
  };
}

/** Sign an owner request with the active account (prompting unlock if needed). */
export async function signOwnerRequest(nodeNpub: string): Promise<VerifiedEvent> {
  const { type, data } = nip19.decode(nodeNpub);
  if (type !== "npub") throw new Error("Invalid home node public key");
  const signer = await signerManager.getSigner();
  return signer.signEvent(ownerRequestTemplate(data));
}
