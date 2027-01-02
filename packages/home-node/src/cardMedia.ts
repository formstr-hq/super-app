/**
 * Recordings named in card comments (review videos, screenshots, sounds).
 *
 * Reviewers save them in the project's folder and give their paths in the
 * comment. Once a recording is saved to Formstr Drive, its reference is kept on
 * the comment so every connected device can play it straight from Blossom.
 */
import { existsSync, realpathSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, extname, isAbsolute, relative, resolve, sep } from "node:path";

import type { Card, CardComment, CardMedia, CardRecording } from "./boards.js";

const MIME: Record<string, { kind: CardMedia["kind"]; mime: string }> = {
  ".mp4": { kind: "video", mime: "video/mp4" },
  ".m4v": { kind: "video", mime: "video/x-m4v" },
  ".mov": { kind: "video", mime: "video/quicktime" },
  ".webm": { kind: "video", mime: "video/webm" },
  ".ogv": { kind: "video", mime: "video/ogg" },
  ".png": { kind: "image", mime: "image/png" },
  ".jpg": { kind: "image", mime: "image/jpeg" },
  ".jpeg": { kind: "image", mime: "image/jpeg" },
  ".gif": { kind: "image", mime: "image/gif" },
  ".webp": { kind: "image", mime: "image/webp" },
  ".mp3": { kind: "audio", mime: "audio/mpeg" },
  ".m4a": { kind: "audio", mime: "audio/mp4" },
  ".wav": { kind: "audio", mime: "audio/wav" },
  ".ogg": { kind: "audio", mime: "audio/ogg" },
};

const EXTENSIONS = Object.keys(MIME).map((e) => e.slice(1));

const patterns = (extensions: string[]) => {
  const any = extensions.join("|");
  return {
    /** A path-like token ending in a media extension. Brackets and quotes end it, so markdown links stay clean. */
    plain: new RegExp(
      `(?:file:\\/\\/)?[^\\s\`"'<>|()\\[\\]{}\\u0000]+?\\.(?:${any})(?![A-Za-z0-9])`,
      "gi",
    ),
    /** Absolute or folder paths may have spaces; they start after a delimiter and end at the extension. */
    spaced: new RegExp(
      `(?:^|[\\s\`'":(\\[])((?:~?\\/|\\.{1,2}\\/|[A-Za-z]:[\\\\/]|(?:[\\w.-]+\\/)+)[^\\n\`"'<>|]+?\\.(?:${any}))(?=$|[\\s.,;:!?()\\[\\]{}'"\`<>])`,
      "gi",
    ),
  };
};

/** Same limit as the Drive tools on this computer. */
export const MAX_MEDIA_BYTES = 100 * 1024 * 1024;

const inside = (root: string, path: string) =>
  path.startsWith(root.endsWith(sep) ? root : root + sep);

/** Paths in a comment or message that look like local recordings, as written. */
export function extractMediaPaths(text: string, extensions = EXTENSIONS): string[] {
  const { plain, spaced: withSpaces } = patterns(extensions);
  const out: string[] = [];
  const add = (value: string) => {
    let raw = value.trim().replace(/[.,;:!?]+$/, "");
    if (!raw || raw.startsWith("//")) return;
    if (raw.startsWith("file://")) {
      try {
        raw = decodeURIComponent(new URL(raw).pathname);
      } catch {
        return;
      }
    } else if (/^[a-z][a-z\d+.-]*:/i.test(raw)) {
      return; // http(s) and other schemes aren't files on this computer
    }
    if (!out.includes(raw)) out.push(raw);
  };
  const found: Array<{ raw: string; start: number }> = [];
  const spaced: Array<[number, number]> = [];
  for (const match of text.matchAll(withSpaces)) {
    const raw = match[1] ?? "";
    const start = match.index! + match[0].length - raw.length;
    found.push({ raw, start });
    spaced.push([match.index!, match.index! + match[0].length]);
  }
  for (const match of text.matchAll(plain)) {
    const start = match.index!;
    const end = start + match[0].length;
    // A fragment of a path with spaces ("space.mp4") isn't a path of its own.
    if (spaced.some(([from, to]) => start >= from && end <= to)) continue;
    found.push({ raw: match[0], start });
  }
  found.sort((a, b) => a.start - b.start);
  for (const { raw } of found) add(raw);
  return out;
}

function localMedia(
  folder: string,
  path: string,
): { real: string; size: number; modifiedAt: number; info: (typeof MIME)[string] } | null {
  let wanted = path;
  if (wanted === "~" || wanted.startsWith("~/")) wanted = resolve(homedir(), `.${wanted.slice(1)}`);
  let root: string;
  try {
    root = realpathSync(folder);
  } catch {
    return null;
  }
  const candidate = isAbsolute(wanted) ? wanted : resolve(root, wanted);
  if (!existsSync(candidate)) return null;
  let real: string;
  try {
    real = realpathSync(candidate);
  } catch {
    return null;
  }
  if (!inside(root, real)) return null;
  let size: number;
  let modifiedAt: number;
  try {
    const stat = statSync(real);
    if (!stat.isFile()) return null;
    size = stat.size;
    modifiedAt = stat.mtimeMs;
  } catch {
    return null;
  }
  const info = MIME[extname(real).toLowerCase()];
  if (!info) return null;
  return { real, size, modifiedAt, info };
}

/** The media files a comment names that are really in the project's folder. */
export function mediaFromText(text: string, folder: string): CardMedia[] {
  const out: CardMedia[] = [];
  const seen = new Set<string>();
  for (const raw of extractMediaPaths(text)) {
    const found = localMedia(folder, raw);
    if (!found) continue;
    const path = relative(realpathSync(folder), found.real).split(sep).join("/");
    if (seen.has(path)) continue;
    seen.add(path);
    out.push({
      name: basename(found.real),
      kind: found.info.kind,
      mime: found.info.mime,
      path,
      size: found.size,
      modifiedAt: found.modifiedAt,
    });
  }
  return out;
}

const sameFile = (saved: CardMedia, local: CardMedia): boolean => {
  if (saved.modifiedAt !== undefined && local.modifiedAt !== undefined)
    return (
      saved.modifiedAt === local.modifiedAt &&
      (saved.size === undefined || local.size === undefined || saved.size === local.size)
    );
  return saved.size === undefined || local.size === undefined || saved.size === local.size;
};

/** A comment with its local media found, plus Drive copies saved on it. */
export function withCommentMedia(
  comment: CardComment,
  folder: string | undefined,
  recordings: CardRecording[] = [],
): CardComment {
  const local = folder ? mediaFromText(comment.text, folder) : [];
  const saved = recordings.filter((r) => r.commentId === comment.id);
  if (!local.length && !saved.length) return comment;
  const used = new Set<CardRecording>();
  const merged: CardMedia[] = local.map((m) => {
    // Match by the file's path, never just its name (a comment can name two clip.webm files).
    const match = saved.find((s) => s.path !== undefined && s.path === m.path && sameFile(s, m));
    if (match) {
      used.add(match);
      return { ...m, drive: match.drive };
    }
    return m;
  });
  for (const s of saved) {
    if (used.has(s)) continue;
    // Still on disk at the same path but changed: it needs a fresh Save to Drive.
    if (s.path && local.some((m) => m.path === s.path)) continue;
    const { commentId: _commentId, ...media } = s;
    merged.push(media);
  }
  return { ...comment, media: merged };
}

export function withCardMedia(card: Card, folder: string | undefined): Card {
  let changed = false;
  const recordings = card.recordings ?? [];
  const comments = card.comments.map((c) => {
    const next = withCommentMedia(c, folder, recordings);
    if (next !== c) changed = true;
    return next;
  });
  return changed ? { ...card, comments } : card;
}

export function withBoardMedia(cards: Card[], folder: string | undefined): Card[] {
  return cards.map((c) => withCardMedia(c, folder));
}

/** A recording from the project's folder, read for uploading to Formstr Drive. */
export async function readLocalMedia(
  folder: string | undefined,
  path: unknown,
): Promise<{
  bytes: Uint8Array;
  name: string;
  mime: string;
  size: number;
  modifiedAt: number;
}> {
  if (!folder) throw new Error("This project has no folder.");
  if (typeof path !== "string" || !path.trim()) throw new Error("Which recording?");
  const found = localMedia(folder, path);
  if (!found) throw new Error("That recording isn't in this project's folder.");
  if (found.size > MAX_MEDIA_BYTES)
    throw new Error("That recording is too big to upload from here (100 MB at most).");
  const bytes = new Uint8Array(await readFile(found.real));
  return {
    bytes,
    name: basename(found.real),
    mime: found.info.mime,
    size: found.size,
    modifiedAt: found.modifiedAt,
  };
}
