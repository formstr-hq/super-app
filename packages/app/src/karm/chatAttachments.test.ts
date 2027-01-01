import { describe, expect, it } from "vitest";

import {
  attachmentFromFile,
  attachmentKind,
  attachmentSize,
  MAX_CHAT_ATTACHMENT_BYTES,
  splitFileLinks,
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

  it("turns replayed attachment links back into attachments", () => {
    const replayed =
      "What colour is it?[@orange%20one.png](file:///work/.karm/attachments/m/orange%20one.png)" +
      "[@photo%20(1).png](file:///work/.karm/attachments/m/photo%20(1).png)" +
      "[@notes.txt](file:///work/.karm/attachments/m/notes.txt)";
    const { text, links } = splitFileLinks(replayed);
    expect(text).toBe("What colour is it?");
    expect(links).toEqual([
      {
        name: "orange one.png",
        mime: "image/png",
        size: 0,
        kind: "image",
        uri: "file:///work/.karm/attachments/m/orange%20one.png",
      },
      {
        name: "photo (1).png",
        mime: "image/png",
        size: 0,
        kind: "image",
        uri: "file:///work/.karm/attachments/m/photo%20(1).png",
      },
      {
        name: "notes.txt",
        mime: "text/plain",
        size: 0,
        kind: "file",
        uri: "file:///work/.karm/attachments/m/notes.txt",
      },
    ]);
    expect(splitFileLinks("No links here")).toEqual({ text: "No links here", links: [] });
  });

  it("leaves user-written file links and other markdown alone", () => {
    const typed =
      "Please read [the spec](file:///home/me/spec.md) and [docs](https://example.com/a_(b)) before";
    expect(splitFileLinks(typed)).toEqual({ text: typed, links: [] });
    const mixed =
      "See [the spec](file:///home/me/spec.md) and [@a.png](file:///w/.karm/attachments/1/a.png) now";
    expect(splitFileLinks(mixed)).toMatchObject({
      text: "See [the spec](file:///home/me/spec.md) and  now",
      links: [{ name: "a.png", kind: "image" }],
    });
  });
});
