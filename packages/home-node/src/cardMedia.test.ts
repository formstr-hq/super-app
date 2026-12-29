import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import type { Card, CardComment, DriveFileRef } from "./boards";
import { extractMediaPaths, mediaFromText, readLocalMedia, withCardMedia } from "./cardMedia";

const scratch = () => mkdtempSync(join(tmpdir(), "karm-media-"));

const drive: DriveFileRef = {
  id: "d1",
  name: "demo.mp4",
  size: 6,
  type: "video/mp4",
  folder: "/",
  uploadedAt: 1,
  server: "https://blossom.example",
  servers: ["https://blossom.example"],
  encryptionKey: "b".repeat(64),
  blobHash: "a".repeat(64),
  chunkSize: 65536,
};

describe("recordings named in comments", () => {
  it("finds local paths written plainly, in backticks, markdown links or file URLs", () => {
    const text = [
      "Video (39 s): /home/me/project/.karm/demo.mp4",
      "- Screenshot: `.karm/shot.png`",
      "[clip](./recordings/clip.webm) and https://example.com/other.mp4",
      `Audio: file:///home/me/project/voice%20note.m4a.`,
      "Spaced: /home/me/My Project/.karm/with space.mp4",
      "Relative: `.karm/My Video.mp4`",
    ].join("\n");
    expect(extractMediaPaths(text)).toEqual([
      "/home/me/project/.karm/demo.mp4",
      ".karm/shot.png",
      "./recordings/clip.webm",
      "/home/me/project/voice note.m4a",
      "/home/me/My Project/.karm/with space.mp4",
      ".karm/My Video.mp4",
    ]);
  });

  it("keeps only media files inside the project's folder", () => {
    const outside = scratch();
    writeFileSync(join(outside, "secret.mp4"), "x");
    const dir = scratch();
    mkdirSync(join(dir, ".karm"));
    writeFileSync(join(dir, ".karm", "demo.mp4"), "123456");
    writeFileSync(join(dir, "code.ts"), "no");
    symlinkSync(join(outside, "secret.mp4"), join(dir, "link.mp4"));
    const media = mediaFromText(
      [
        `Video: ${join(dir, ".karm", "demo.mp4")}`,
        "Also `.karm/demo.mp4`",
        `Secret: ${join(outside, "secret.mp4")}`,
        "Linked: link.mp4",
        "Code: code.ts",
        "Missing: .karm/nope.mp4",
      ].join("\n"),
      dir,
    );
    expect(media).toEqual([
      {
        name: "demo.mp4",
        kind: "video",
        mime: "video/mp4",
        path: ".karm/demo.mp4",
        size: 6,
        modifiedAt: expect.any(Number),
      },
    ]);
  });

  it("adds saved Drive copies to the local media, and keeps Drive-only ones", () => {
    const dir = scratch();
    mkdirSync(join(dir, ".karm"));
    writeFileSync(join(dir, ".karm", "demo.mp4"), "123456");
    const local = mediaFromText("Video: .karm/demo.mp4", dir)[0];
    const comment: CardComment = {
      id: "c",
      by: "agent",
      name: "Claude (review)",
      text: "Video: .karm/demo.mp4",
      at: "",
    };
    const card: Card = {
      id: "card",
      title: "Card",
      description: "",
      column: "review",
      links: [],
      comments: [comment],
      recordings: [
        { commentId: "c", ...local, drive },
        { commentId: "c1", name: "clip.mp4", kind: "video", mime: "video/mp4", drive },
      ],
      createdAt: "",
      updatedAt: "",
    };
    expect(withCardMedia(card, dir).comments[0].media).toEqual([
      expect.objectContaining({ name: "demo.mp4", path: ".karm/demo.mp4", drive }),
    ]);

    // The local file is gone, while the comment still names another one there.
    const deleted: Card = {
      ...card,
      comments: [{ ...comment, text: "Video: .karm/demo.mp4\nAlso: .karm/other.mp4" }],
      recordings: [{ commentId: "c", ...local, drive }],
    };
    writeFileSync(join(dir, ".karm", "other.mp4"), "abc");
    const shown = withCardMedia(deleted, dir).comments[0].media ?? [];
    expect(shown.map((m) => m.name).sort()).toEqual(["demo.mp4", "other.mp4"]);
    expect(shown.find((m) => m.name === "demo.mp4")?.drive).toEqual(drive);
    expect(shown.find((m) => m.name === "other.mp4")?.drive).toBeUndefined();
  });

  it("matches saved copies by path, not just name, and notices re-recorded files", () => {
    const dir = scratch();
    mkdirSync(join(dir, ".karm/a"), { recursive: true });
    mkdirSync(join(dir, ".karm/b"), { recursive: true });
    writeFileSync(join(dir, ".karm/a/clip.webm"), "aaa");
    writeFileSync(join(dir, ".karm/b/clip.webm"), "bbb");
    const local = mediaFromText("Video: .karm/a/clip.webm and .karm/b/clip.webm", dir);
    const comment: CardComment = {
      id: "c",
      by: "agent",
      name: "Claude",
      text: "Video: .karm/a/clip.webm and .karm/b/clip.webm",
      at: "",
    };
    const card: Card = {
      id: "card",
      title: "Card",
      description: "",
      column: "review",
      links: [],
      comments: [comment],
      recordings: [
        { commentId: "c", ...local.find((m) => m.path === ".karm/a/clip.webm")!, drive },
      ],
      createdAt: "",
      updatedAt: "",
    };
    const shown = withCardMedia(card, dir).comments[0].media ?? [];
    expect(shown.find((m) => m.path === ".karm/a/clip.webm")?.drive).toEqual(drive);
    expect(shown.find((m) => m.path === ".karm/b/clip.webm")?.drive).toBeUndefined();

    // Re-recording the same path invalidates the old Drive copy until saved again.
    writeFileSync(join(dir, ".karm/a/clip.webm"), "changed!");
    const again = withCardMedia(card, dir).comments[0].media ?? [];
    expect(again.find((m) => m.path === ".karm/a/clip.webm")?.drive).toBeUndefined();
  });

  it("reads a local recording for Drive upload, and refuses paths outside", async () => {
    const outside = scratch();
    writeFileSync(join(outside, "secret.mp4"), "no");
    const dir = scratch();
    mkdirSync(join(dir, ".karm"));
    writeFileSync(join(dir, ".karm", "demo.mp4"), "a tiny review recording");
    const file = await readLocalMedia(dir, ".karm/demo.mp4");
    expect(file).toMatchObject({ name: "demo.mp4", mime: "video/mp4", size: 23 });
    expect(new TextDecoder().decode(file.bytes)).toBe("a tiny review recording");
    await expect(readLocalMedia(dir, join(outside, "secret.mp4"))).rejects.toThrow(
      /isn't in this project/,
    );
    await expect(readLocalMedia(dir, ".karm/nope.mp4")).rejects.toThrow(/isn't in this project/);
  });
});
