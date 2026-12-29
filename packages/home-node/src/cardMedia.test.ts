import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import type { Card, CardComment, DriveFileRef } from "./boards";
import {
  extractMediaPaths,
  mediaFromText,
  readLocalMedia,
  withBoardMedia,
  withCommentMedia,
} from "./cardMedia";

const scratch = () => mkdtempSync(join(tmpdir(), "karm-media-"));

const drive: DriveFileRef = {
  id: "d1",
  name: "demo.mp4",
  size: 12,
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
      },
    ]);
  });

  it("adds saved Drive copies to the local media, and keeps Drive-only ones", () => {
    const dir = scratch();
    mkdirSync(join(dir, ".karm"));
    writeFileSync(join(dir, ".karm", "demo.mp4"), "123456");
    const comment: CardComment = {
      id: "c",
      by: "agent",
      name: "Claude (review)",
      text: "Video: .karm/demo.mp4",
      at: "",
      media: [
        { name: "demo.mp4", kind: "video", mime: "video/mp4", path: ".karm/demo.mp4", drive },
      ],
    };
    expect(withCommentMedia(comment, dir).media).toEqual([
      expect.objectContaining({ name: "demo.mp4", path: ".karm/demo.mp4", drive }),
    ]);

    const card: Card = {
      id: "card",
      title: "Card",
      description: "",
      column: "review",
      links: [],
      comments: [
        {
          id: "c1",
          by: "agent",
          name: "Claude",
          text: "No local file now",
          at: "",
          media: [{ name: "clip.mp4", kind: "video", mime: "video/mp4", drive }],
        },
      ],
      createdAt: "",
      updatedAt: "",
    };
    expect(withBoardMedia([card], dir)[0].comments[0].media).toEqual([
      { name: "clip.mp4", kind: "video", mime: "video/mp4", drive },
    ]);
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
