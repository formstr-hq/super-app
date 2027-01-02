import { afterEach, describe, expect, it, vi } from "vitest";

import type { ChatAttachment } from "../ai/acp/acpClient";

import { getAttachmentData, putAttachmentData, removeAttachmentData } from "./attachmentStore";
import { addUnsent, removeUnsent, unsentFor, type Unsent } from "./outbox";

const NODE = "npub-test-outbox";
const message = (id: string, data?: string): Unsent => ({
  id,
  node: NODE,
  sessionId: "s1",
  text: id,
  at: Date.now(),
  ...(data
    ? {
        attachments: [
          {
            id: `a-${id}`,
            name: `${id}.bin`,
            mime: "application/octet-stream",
            size: data.length,
            kind: "file",
            data,
          } satisfies ChatAttachment,
        ],
      }
    : {}),
});

afterEach(() => {
  for (const m of unsentFor(NODE)) removeUnsent(m.id);
  vi.restoreAllMocks();
});

describe("outbox", () => {
  it("keeps the message in localStorage without its bytes when they don't fit", () => {
    const original = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
      this: Storage,
      key: string,
      value: string,
    ) {
      if (value.length > 1000) throw new DOMException("QuotaExceededError");
      return original.call(this, key, value);
    });
    const big = "A".repeat(4000);
    addUnsent(message("large", big));
    const saved = JSON.parse(localStorage.getItem("karm:unsent") ?? "[]") as Unsent[];
    expect(saved.map((m) => m.text)).toContain("large");
    const stored = saved.find((m) => m.text === "large")!;
    expect(stored.attachments?.[0].data).toBeUndefined();
    // This session still has the bytes in memory.
    expect(unsentFor(NODE).find((m) => m.id === "large")?.attachments?.[0].data).toBe(big);
  });

  it("stores attachment bytes separately for after a reload", async () => {
    await putAttachmentData("test-attachment", "aGVsbG8=");
    expect(await getAttachmentData("test-attachment")).toBe("aGVsbG8=");
    await removeAttachmentData(["test-attachment"]);
  });
});
