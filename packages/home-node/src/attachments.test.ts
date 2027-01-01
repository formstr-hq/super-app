import { existsSync, mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { describe, expect, it } from "vitest";

import {
  attachmentName,
  hasPromptAttachments,
  MAX_ATTACHMENT_BYTES,
  savePromptAttachments,
} from "./attachments.js";
import { listDocs } from "./docs.js";

const blob = (text: string) => Buffer.from(text).toString("base64");

describe("chat attachments", () => {
  it("only sees embedded resources as files to save", () => {
    expect(hasPromptAttachments([{ type: "text", text: "hi" }])).toBe(false);
    expect(
      hasPromptAttachments([
        { type: "resource", resource: { uri: "file:///a.txt", blob: blob("hello") } },
      ]),
    ).toBe(true);
  });

  it("turns a file name into a plain name", () => {
    expect(attachmentName("../../etc/passwd")).toBe("passwd");
    expect(attachmentName("C:\\Users\\me\\notes.txt")).toBe("notes.txt");
    expect(attachmentName("file:///tmp/report%202.pdf")).toBe("report 2.pdf");
    expect(attachmentName("")).toBe("file");
  });

  it("saves embedded files under .karm/attachments and forwards links", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "karm-attach-"));
    const prompt = [
      { type: "text", text: "look at this" },
      { type: "image", data: blob("png"), mimeType: "image/png" },
      {
        type: "resource",
        resource: {
          uri: "file:///shot.png",
          name: "shot.png",
          mimeType: "image/png",
          blob: blob("png"),
        },
      },
      {
        type: "resource",
        resource: {
          uri: "file:///notes.txt",
          name: "notes.txt",
          mimeType: "text/plain",
          blob: blob("hello"),
        },
      },
    ];
    const out = await savePromptAttachments(cwd, prompt, "message-1");
    expect(out[0]).toEqual({ type: "text", text: "look at this" });
    expect(out[1]).toEqual({ type: "image", data: blob("png"), mimeType: "image/png" });
    const link = out[2] as { type: string; uri: string; name: string; size: number };
    expect(link).toMatchObject({
      type: "resource_link",
      name: "shot.png",
      mimeType: "image/png",
      size: 3,
    });
    const path = new URL(link.uri).pathname;
    expect(link.uri).toBe(pathToFileURL(path).href);
    expect(path).toBe(join(cwd, ".karm", "attachments", "message-1", "shot.png"));
    expect(readFileSync(path, "utf8")).toBe("png");
    const notes = out[3] as { type: string; uri: string; name: string };
    expect(notes).toMatchObject({ type: "resource_link", name: "notes.txt" });
    expect(readFileSync(new URL(notes.uri), "utf8")).toBe("hello");
  });

  it("encodes round brackets in the saved file link", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "karm-attach-"));
    const out = await savePromptAttachments(
      cwd,
      [
        {
          type: "resource",
          resource: { name: "smile :).txt", mimeType: "text/plain", blob: blob("hi") },
        },
        {
          type: "resource",
          resource: { name: "draft (1.txt", mimeType: "text/plain", blob: blob("hi") },
        },
      ],
      "m-brackets",
    );
    for (const block of out) {
      const uri = (block as { uri: string }).uri;
      expect(uri).not.toMatch(/[()]/);
      expect(uri).toMatch(/%28|%29/);
    }
  });

  it("hides attachments from git and doesn't list them as project docs", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "karm-attach-"));
    mkdirSync(join(cwd, ".git"));
    await savePromptAttachments(
      cwd,
      [
        {
          type: "resource",
          resource: { name: "plan.md", mimeType: "text/markdown", blob: blob("# Secret plan") },
        },
      ],
      "m-doc",
    );
    const ignore = join(cwd, ".karm", ".gitignore");
    expect(existsSync(ignore)).toBe(true);
    expect(readFileSync(ignore, "utf8")).toContain("*");
    expect(listDocs(cwd)).toEqual([]);
  });

  it("keeps duplicate names apart and refuses oversized files", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "karm-attach-"));
    const two = await savePromptAttachments(
      cwd,
      [
        { type: "resource", resource: { name: "a.txt", blob: blob("one") } },
        { type: "resource", resource: { name: "a.txt", blob: blob("two") } },
      ],
      "m2",
    );
    expect((two[0] as { name: string }).name).toBe("a.txt");
    expect((two[1] as { name: string }).name).toBe("a (2).txt");
    await expect(
      savePromptAttachments(
        cwd,
        [
          {
            type: "resource",
            resource: {
              name: "big.bin",
              blob: Buffer.alloc(MAX_ATTACHMENT_BYTES + 1).toString("base64"),
            },
          },
        ],
        "m3",
      ),
    ).rejects.toThrow(/too large/i);
  });
});
