import { generateSecretKey, getPublicKey, nip19 } from "nostr-tools";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { getSigner } = vi.hoisted(() => ({ getSigner: vi.fn() }));
vi.mock("@formstr/core", () => ({ signerManager: { getSigner } }));

import {
  OWNER_EVENT_KIND,
  OWNER_REQUEST_ACTION,
  OWNER_REQUEST_PATH,
  ownerRequestTemplate,
  signOwnerRequest,
} from "./ownerRequest";

const NODE_HEX = getPublicKey(generateSecretKey());
const NODE_NPUB = nip19.npubEncode(NODE_HEX);

beforeEach(() => {
  getSigner.mockReset();
});

describe("owner request", () => {
  it("binds the event to this node, action and path", () => {
    expect(ownerRequestTemplate(NODE_HEX, 123)).toEqual({
      kind: OWNER_EVENT_KIND,
      created_at: 123,
      tags: [
        ["u", OWNER_REQUEST_PATH],
        ["method", "POST"],
        ["action", OWNER_REQUEST_ACTION],
        ["p", NODE_HEX],
      ],
      content: "",
    });
  });

  it("signs with the active account via signerManager", async () => {
    const signEvent = vi.fn(async (template: unknown) => ({
      ...(template as object),
      id: "id",
      pubkey: "account",
      sig: "sig",
    }));
    getSigner.mockResolvedValue({ signEvent });

    const event = await signOwnerRequest(NODE_NPUB);
    expect(getSigner).toHaveBeenCalledOnce();
    expect(signEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: OWNER_EVENT_KIND,
        tags: [
          ["u", OWNER_REQUEST_PATH],
          ["method", "POST"],
          ["action", OWNER_REQUEST_ACTION],
          ["p", NODE_HEX],
        ],
      }),
    );
    expect(event.pubkey).toBe("account");
  });

  it("rejects a bad node key before asking for a signature", async () => {
    await expect(signOwnerRequest("npub1bad")).rejects.toThrow();
    expect(getSigner).not.toHaveBeenCalled();
  });
});
