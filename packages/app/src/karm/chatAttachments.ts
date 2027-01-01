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

/**
 * Real agents replay file attachments as markdown links to the saved copy.
 * Pull them out of the message so they show as attachments instead of raw URLs.
 */
export function splitFileLinks(text: string): {
  text: string;
  links: IncomingAttachment[];
} {
  const links: IncomingAttachment[] = [];
  if (!text.includes("](file://")) return { text, links };
  const cleaned = text.replace(
    /\[@?([^\]]+)\]\((file:\/\/[^)]+)\)/g,
    (_all, raw: string, uri: string) => {
      let name = raw;
      try {
        name = decodeURIComponent(raw);
      } catch {
        /* keep the raw name */
      }
      const mime = mimeForName(name);
      links.push({
        name,
        mime,
        size: 0,
        kind: /^image\//i.test(mime) ? "image" : "file",
        uri,
      });
      return "";
    },
  );
  return { text: links.length ? cleaned.replace(/[ \t]+$/gm, "").trimEnd() : text, links };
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
