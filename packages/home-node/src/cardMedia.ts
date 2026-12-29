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

import type { Card, CardComment, CardMedia } from "./boards.js";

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

const EXTENSIONS = Object.keys(MIME)
  .map((e) => e.slice(1))
  .join("|");
/** A path-like token ending in a media extension. Brackets and quotes end it, so markdown links stay clean. */
const PATH_RE = new RegExp(
  `(?:file:\\/\\/)?[^\\s\`"'<>|()\\[\\]{}\\u0000]+?\\.(?:${EXTENSIONS})(?![A-Za-z0-9])`,
  "gi",
);
/** Absolute or folder paths may have spaces; they start after a delimiter and end at the extension. */
const SPACED_PATH_RE = new RegExp(
  `(?:^|[\\s\`'":(\\[])((?:~?\\/|\\.{1,2}\\/|[A-Za-z]:[\\\\/]|(?:[\\w.-]+\\/)+)[^\\n\`"'<>|]+?\\.(?:${EXTENSIONS}))(?=$|[\\s.,;:!?()\\[\\]{}'"\`<>])`,
  "gi",
);

/** Same limit as the Drive tools on this computer. */
export const MAX_MEDIA_BYTES = 100 * 1024 * 1024;

const inside = (root: string, path: string) =>
  path.startsWith(root.endsWith(sep) ? root : root + sep);

/** Paths in a comment that look like local recordings, as written. */
export function extractMediaPaths(text: string): string[] {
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
  for (const match of text.matchAll(SPACED_PATH_RE)) {
    const raw = match[1] ?? "";
    const start = match.index! + match[0].length - raw.length;
    found.push({ raw, start });
    spaced.push([match.index!, match.index! + match[0].length]);
  }
  for (const match of text.matchAll(PATH_RE)) {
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
): { real: string; size: number; info: (typeof MIME)[string] } | null {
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
  try {
    const stat = statSync(real);
    if (!stat.isFile()) return null;
    size = stat.size;
  } catch {
    return null;
  }
  const info = MIME[extname(real).toLowerCase()];
  if (!info) return null;
  return { real, size, info };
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
    });
  }
  return out;
}

/** A comment with its local media found, plus Drive copies saved on it. */
export function withCommentMedia(comment: CardComment, folder: string | undefined): CardComment {
  const local = folder ? mediaFromText(comment.text, folder) : [];
  const saved = comment.media ?? [];
  if (!local.length && !saved.length) return comment;
  const merged: CardMedia[] = local.map((m) => {
    const match = saved.find((s) => (!!s.path && s.path === m.path) || s.name === m.name);
    return match?.drive ? { ...m, drive: match.drive } : m;
  });
  for (const s of saved) {
    if (s.drive && !merged.some((m) => m.drive?.hash === s.drive?.hash || m.name === s.name))
      merged.push(s);
  }
  return { ...comment, media: merged };
}

export function withCardMedia(card: Card, folder: string | undefined): Card {
  if (!folder) return card;
  let changed = false;
  const comments = card.comments.map((c) => {
    const next = withCommentMedia(c, folder);
    if (next !== c) changed = true;
    return next;
  });
  return changed ? { ...card, comments } : card;
}

export function withBoardMedia(cards: Card[], folder: string | undefined): Card[] {
  return folder ? cards.map((c) => withCardMedia(c, folder)) : cards;
}

/** A recording from the project's folder, read for uploading to Formstr Drive. */
export async function readLocalMedia(
  folder: string | undefined,
  path: unknown,
): Promise<{ bytes: Uint8Array; name: string; mime: string; size: number }> {
  if (!folder) throw new Error("This project has no folder.");
  if (typeof path !== "string" || !path.trim()) throw new Error("Which recording?");
  const found = localMedia(folder, path);
  if (!found) throw new Error("That recording isn't in this project's folder.");
  if (found.size > MAX_MEDIA_BYTES)
    throw new Error("That recording is too big to upload from here (100 MB at most).");
  const bytes = new Uint8Array(await readFile(found.real));
  return { bytes, name: basename(found.real), mime: found.info.mime, size: found.size };
}
