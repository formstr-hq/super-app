/**
 * Files and images attached to a chat message.
 *
 * A device can only read its own files; the agent runs here, in its folder on
 * this computer. Attachment bytes arrive in the ACP prompt as embedded
 * resources (`resource.blob`) and are saved under this conversation's folder
 * before the prompt goes on. The agent then gets a `resource_link` to the saved
 * file, and images also stay inline so the model can see them straight away.
 *
 * The saved path isn't trusted from the device: only a plain file name is used,
 * always under `.karm/attachments/`.
 */
import { randomUUID } from "node:crypto";
import { mkdir, readdir, rm, stat, writeFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { pathToFileURL } from "node:url";

import { ensureKarmDir } from "./docs.js";

export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
const OLD_ATTACHMENT_MS = 30 * 24 * 60 * 60_000;
export const MAX_ATTACHMENT_TOTAL = 20 * 1024 * 1024;
export const MAX_ATTACHMENTS = 10;

type Block = Record<string, unknown>;

/** Whether a prompt has an embedded file that belongs on disk. */
export function hasPromptAttachments(prompt: unknown): boolean {
  return (
    Array.isArray(prompt) &&
    prompt.some(
      (block) =>
        !!block &&
        typeof block === "object" &&
        (block as Block).type === "resource" &&
        !!resourceOf(block as Block) &&
        typeof resourceOf(block as Block)!.blob === "string",
    )
  );
}

function resourceOf(block: Block): Block | undefined {
  const resource = block.resource;
  return resource && typeof resource === "object" ? (resource as Block) : undefined;
}

/** A plain file name from whatever the device sent, without folders or control characters. */
export function attachmentName(value: unknown): string {
  let raw = typeof value === "string" ? value : "";
  if (/^file:/i.test(raw)) {
    try {
      raw = decodeURIComponent(new URL(raw).pathname);
    } catch {
      /* keep it, the sanitising below handles it */
    }
  }
  raw = raw.replace(/\\/g, "/");
  const last = raw.slice(raw.lastIndexOf("/") + 1);
  const clean = last
    .replace(/[\p{Cc}\p{Zl}\p{Zp}\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu, " ")
    .trim()
    .slice(0, 200);
  return clean && clean !== "." && clean !== ".." ? clean : "file";
}

const safeDir = (tag: string | undefined) =>
  tag && /^[\w-]{1,100}$/.test(tag) ? tag : randomUUID();

function uniqueName(used: Set<string>, wanted: string): string {
  if (!used.has(wanted)) {
    used.add(wanted);
    return wanted;
  }
  const ext = extname(wanted);
  const stem = ext ? wanted.slice(0, -ext.length) : wanted;
  for (let i = 2; ; i++) {
    const next = `${stem} (${i})${ext}`;
    if (!used.has(next)) {
      used.add(next);
      return next;
    }
  }
}

/**
 * Save the prompt's embedded files and swap them for `resource_link`s to the
 * copies here. Other blocks (text, inline images) pass through untouched.
 */
export async function savePromptAttachments(
  cwd: string,
  prompt: unknown,
  tag?: string,
): Promise<Block[]> {
  if (!Array.isArray(prompt)) return [];
  const out: Block[] = [];
  const used = new Set<string>();
  let count = 0;
  let total = 0;
  const attachments = join(ensureKarmDir(cwd), "attachments");
  const dir = join(attachments, safeDir(tag));
  for (const raw of prompt as unknown[]) {
    if (!raw || typeof raw !== "object") {
      out.push(raw as Block);
      continue;
    }
    const block = raw as Block;
    const resource = block.type === "resource" ? resourceOf(block) : undefined;
    if (!resource || typeof resource.blob !== "string") {
      out.push(block);
      continue;
    }
    count++;
    if (count > MAX_ATTACHMENTS)
      throw new Error(`Attach at most ${MAX_ATTACHMENTS} files in one message.`);
    const name = uniqueName(used, attachmentName(resource.name ?? resource.uri));
    // Reject clearly malformed base64 instead of silently saving something else.
    const compact = resource.blob.replace(/\s+/g, "");
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(compact) || compact.length % 4 === 1)
      throw new Error(`"${name}" couldn't be read. Try attaching it again.`);
    const bytes = Buffer.from(compact, "base64");
    if (bytes.byteLength > MAX_ATTACHMENT_BYTES)
      throw new Error(`"${name}" is too large. Attach files up to 10 MB each.`);
    total += bytes.byteLength;
    if (total > MAX_ATTACHMENT_TOTAL)
      throw new Error("Those files are too large together. Attach up to 20 MB at once.");
    await mkdir(dir, { recursive: true });
    const path = join(dir, name);
    await writeFile(path, bytes, { mode: 0o600 });
    out.push({
      type: "resource_link",
      // Encode round brackets too, so a name like "draft (1.txt" or "smile :).txt"
      // can't break a markdown link when an agent replays it.
      uri: pathToFileURL(path).href.replace(/\(/g, "%28").replace(/\)/g, "%29"),
      name,
      mimeType:
        typeof resource.mimeType === "string" && resource.mimeType.trim()
          ? resource.mimeType
          : "application/octet-stream",
      size: bytes.byteLength,
    });
  }
  if (count) void pruneAttachments(cwd).catch(() => {});
  return out;
}

/** Remove saved attachment folders nobody has used for a while. */
export async function pruneAttachments(cwd: string, maxAgeMs = OLD_ATTACHMENT_MS): Promise<void> {
  const root = join(cwd, ".karm", "attachments");
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch {
    return;
  }
  const cutoff = Date.now() - maxAgeMs;
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const path = join(root, entry.name);
    try {
      const info = await stat(path);
      if (info.mtimeMs < cutoff) await rm(path, { recursive: true, force: true });
    } catch {
      /* gone or busy: try again next time */
    }
  }
}
