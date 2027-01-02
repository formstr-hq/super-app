/**
 * Reading images and files picked in a chat for sending with a message.
 * They travel with the prompt as base64, so keep them small enough for the
 * relay tunnel and for this device's outbox.
 */
import type { ChatAttachment, IncomingAttachment } from "../ai/acp/acpClient";
import { uuid } from "../lib/uuid";

export const MAX_CHAT_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export const MAX_CHAT_ATTACHMENTS = 10;
export const MAX_CHAT_ATTACHMENT_TOTAL = 20 * 1024 * 1024;

const IMAGE_EXTENSION = /\.(png|jpe?g|gif|webp|bmp|avif|heic|svg)$/i;

export const attachmentKind = (mime: string, name: string): ChatAttachment["kind"] =>
  /^image\//i.test(mime) || IMAGE_EXTENSION.test(name) ? "image" : "file";

/** Human size for an attachment chip. */
export function attachmentSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 bytes";
  if (bytes < 1000) return `${bytes} bytes`;
  const units = ["KB", "MB", "GB"];
  let value = bytes;
  let i = -1;
  do {
    value /= 1000;
    i++;
  } while (value >= 999.5 && i < units.length - 1);
  return `${value < 100 ? value.toFixed(1) : Math.round(value)} ${units[i]}`;
}

function base64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk)
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return btoa(binary);
}

const MIME_BY_EXTENSION: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  txt: "text/plain",
  md: "text/markdown",
  json: "application/json",
  pdf: "application/pdf",
};

const mimeForName = (name: string) =>
  MIME_BY_EXTENSION[/\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? ""] ??
  "application/octet-stream";

/** Index of the bracket/paren matching the one at `open`, honoring nesting and escapes. */
function matching(text: string, open: number, opener: string, closer: string): number {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const ch = text[i];
    if (ch === "\\") {
      i++;
      continue;
    }
    if (ch === opener) depth++;
    else if (ch === closer && --depth === 0) return i;
  }
  return -1;
}

const isChatAttachmentUrl = (url: string): boolean => {
  if (!/^file:/i.test(url)) return false;
  let path = url;
  try {
    path = decodeURIComponent(url);
  } catch {
    /* check the raw URL below */
  }
  return /(?:^|[\\/])\.karm[\\/]attachments[\\/]/.test(path);
};

/**
 * Real agents replay file attachments as markdown links to the saved copy.
 * Pull links to saved chat attachments out of the message so they show as
 * attachments, leaving every other markdown link exactly as written.
 */
export function splitFileLinks(text: string): {
  text: string;
  links: IncomingAttachment[];
} {
  const links: IncomingAttachment[] = [];
  let out = "";
  let at = 0;
  for (let i = 0; i < text.length; ) {
    const open = text.indexOf("[", i);
    if (open === -1) break;
    const labelEnd = matching(text, open, "[", "]");
    if (labelEnd === -1 || text[labelEnd + 1] !== "(") {
      i = open + 1;
      continue;
    }
    const urlEnd = matching(text, labelEnd + 1, "(", ")");
    if (urlEnd === -1) {
      i = open + 1;
      continue;
    }
    const rawUrl = text.slice(labelEnd + 2, urlEnd).trim();
    if (!isChatAttachmentUrl(rawUrl)) {
      i = urlEnd + 1;
      continue;
    }
    out += text.slice(at, open);
    const rawLabel = text.slice(open + 1, labelEnd);
    let name = rawLabel.startsWith("@") ? rawLabel.slice(1) : rawLabel;
    try {
      name = decodeURIComponent(name);
    } catch {
      /* keep the raw name */
    }
    if (!name) {
      try {
        name = decodeURIComponent(rawUrl.split("/").pop() ?? "file");
      } catch {
        name = "file";
      }
    }
    const mime = mimeForName(name);
    links.push({
      name,
      mime,
      size: 0,
      kind: /^image\//i.test(mime) ? "image" : "file",
      uri: rawUrl,
    });
    at = urlEnd + 1;
    i = urlEnd + 1;
  }
  if (!links.length) return { text, links };
  out += text.slice(at);
  return { text: out.replace(/[ \t]+$/gm, "").trimEnd(), links };
}

function readBytes(file: File): Promise<Uint8Array> {
  if (typeof file.arrayBuffer === "function")
    return file.arrayBuffer().then((buffer) => new Uint8Array(buffer));
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = () => reject(reader.error ?? new Error("That file couldn't be read."));
    reader.readAsArrayBuffer(file);
  });
}

/** Read one picked file into an attachment ready for `send`. */
export async function attachmentFromFile(file: File): Promise<ChatAttachment> {
  const name = file.name.trim().slice(0, 200) || "file";
  if (file.size > MAX_CHAT_ATTACHMENT_BYTES)
    throw new Error(`"${name}" is too large. Attach files up to 10 MB each.`);
  const bytes = await readBytes(file);
  const mime = file.type || "application/octet-stream";
  return {
    id: uuid(),
    name,
    mime,
    size: bytes.byteLength,
    kind: attachmentKind(mime, name),
    data: base64(bytes),
  };
}
