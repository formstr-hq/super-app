import { describe, expect, it } from "vitest";

import {
  attachmentFromFile,
  attachmentKind,
  attachmentSize,
  MAX_CHAT_ATTACHMENT_BYTES,
} from "./chatAttachments";

describe("chat attachments", () => {
  it("reads a file as base64 and tells images from other files", async () => {
    const file = new File(["hello"], "notes.txt", { type: "text/plain" });
    const attachment = await attachmentFromFile(file);
    expect(attachment).toMatchObject({
      name: "notes.txt",
      mime: "text/plain",
      size: 5,
      kind: "file",
      data: btoa("hello"),
    });
    expect(attachmentKind("image/png", "shot.png")).toBe("image");
    expect(attachmentKind("", "photo.jpg")).toBe("image");
    expect(attachmentKind("application/pdf", "report.pdf")).toBe("file");
  });

  it("refuses files that are too large", async () => {
    const big = new File([new Uint8Array(MAX_CHAT_ATTACHMENT_BYTES + 1)], "big.bin");
    await expect(attachmentFromFile(big)).rejects.toThrow(/too large/i);
  });

  it("shows readable sizes", () => {
    expect(attachmentSize(0)).toBe("0 bytes");
    expect(attachmentSize(512)).toBe("512 bytes");
    expect(attachmentSize(12_500)).toBe("12.5 KB");
    expect(attachmentSize(2_000_000)).toBe("2.0 MB");
  });
});
