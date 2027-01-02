/**
 * Looking at a photo, or playing a video or sound, that's on one of your
 * computers, without downloading it first.
 *
 * The computer hands out the file in numbered pieces, each encrypted with its
 * own key (`view` in home-node/src/homeFiles.ts). Only the pieces that are
 * played are fetched, straight from the computer. The key comes through the
 * tunnel, and nothing of the file goes over relays or a server.
 */
import { ask, direct } from "./homeFiles";
import { canStream, openStream, type MediaPlayback, type MediaSource } from "./mediaStream";

export type MediaKind = "image" | "video" | "audio";

const TYPES: Record<string, string> = {
  ...{ jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", gif: "image/gif" },
  ...{ webp: "image/webp", avif: "image/avif", bmp: "image/bmp", svg: "image/svg+xml" },
  ...{ mp4: "video/mp4", m4v: "video/mp4", mov: "video/quicktime", webm: "video/webm" },
  ...{ mkv: "video/x-matroska", ogv: "video/ogg" },
  ...{ mp3: "audio/mpeg", m4a: "audio/mp4", aac: "audio/aac", wav: "audio/wav" },
  ...{ ogg: "audio/ogg", oga: "audio/ogg", opus: "audio/ogg", flac: "audio/flac" },
};

/** What a file can be shown as, going by its name. */
export function mediaOf(name: string): { kind: MediaKind; type: string } | null {
  const ending = /\.(\w+)$/.exec(name)?.[1]?.toLowerCase() ?? "";
  const type = Object.hasOwn(TYPES, ending) ? TYPES[ending] : undefined;
  return type ? { kind: type.split("/")[0] as MediaKind, type } : null;
}

/** The computer can't be reached directly, so the file can't be shown here yet. */
export class NotNearby extends Error {
  constructor() {
    super("This device can’t reach the computer directly.");
  }
}

/** Going on would mix two versions of it. */
export class FileChanged extends Error {
  constructor() {
    super("The file changed. Open it again.");
  }
}

interface Viewing {
  id: string;
  key: string;
  size: number;
  changedAt: number;
  pieceSize: number;
  addresses: string[];
}

/** What has to be in memory at once: photos, and videos where they can't be streamed. */
const MAX_WHOLE = 100 * 1024 * 1024;
const KEEP_PIECES = 12;
const AT_ONCE = 4;
const PIECE_MS = 25_000;
const SALT = 32;

/** Undo sealPiece in home-node/src/homeFiles.ts. */
async function openPiece(sealed: Uint8Array<ArrayBuffer>, key: CryptoKey, n: number) {
  const own = await crypto.subtle.deriveKey(
    {
      ...{ name: "HKDF", hash: "SHA-256", salt: sealed.slice(0, SALT) },
      info: new TextEncoder().encode(`karm-file-piece:${n}`),
    },
    key,
    { name: "AES-GCM", length: 256 },
    false,
    ["decrypt"],
  );
  const iv = new Uint8Array(12);
  return new Uint8Array(
    await crypto.subtle.decrypt({ name: "AES-GCM", iv }, own, sealed.slice(SALT)),
  );
}

const fromHex = (hex: string) => Uint8Array.from(hex.match(/../g) ?? [], (b) => parseInt(b, 16));

/** A file on a computer that can be read from any point. */
export async function openHomeFile(npub: string, path: string, type: string) {
  let over = false;
  let trouble: Error | null = null;
  let now: { view: Viewing; base: string; key: CryptoKey } | undefined;
  let renewing: Promise<unknown> | null = null;
  const finish = (id: string) => void ask(npub, "done", { id }).catch(() => {});

  const start = async () => {
    const view = await ask<Viewing>(npub, "view", { path });
    const base = await direct(view.addresses, view.id);
    if (!base || over) {
      finish(view.id);
      throw base ? new Error("Closed.") : new NotNearby();
    }
    if (now && (now.view.size !== view.size || now.view.changedAt !== view.changedAt)) {
      finish(view.id);
      throw (trouble = new FileChanged());
    }
    const raw = fromHex(view.key);
    const key = await crypto.subtle.importKey("raw", raw, "HKDF", false, ["deriveKey"]);
    return (now = { view, base, key });
  };
  const { size, pieceSize } = (await start()).view;

  /** The computer restarted, got another address, or forgot us after a long pause. */
  const renew = () => (renewing ??= start().finally(() => (renewing = null)));

  const fetchPiece = async (n: number, again = true): Promise<Uint8Array> => {
    if (over) throw new Error("Closed.");
    await renewing;
    const { view, base, key } = now!;
    const res = await fetch(`${base}/${view.id}/${n}`, {
      signal: AbortSignal.timeout(PIECE_MS),
    }).catch(() => null);
    if (res?.status === 410) throw (trouble = new FileChanged());
    if (!res?.ok) {
      if (!again) throw new Error("The computer can’t be reached right now.");
      // Another piece may have renewed it already.
      if (now!.view === view) await renew();
      return fetchPiece(n, false);
    }
    return openPiece(new Uint8Array(await res.arrayBuffer()), key, n);
  };

  const pieces = new Map<number, Promise<Uint8Array>>();
  const piece = (n: number) => {
    const got = pieces.get(n) ?? fetchPiece(n);
    pieces.delete(n);
    pieces.set(n, got);
    got.catch(() => pieces.get(n) === got && pieces.delete(n));
    for (const old of pieces.keys()) {
      if (pieces.size <= KEEP_PIECES) break;
      pieces.delete(old);
    }
    return got;
  };

  const source: MediaSource = {
    size,
    type,
    async read(start, end) {
      const first = Math.floor(start / pieceSize);
      const last = Math.floor(end / pieceSize);
      const out = new Uint8Array(end - start + 1);
      for (let from = first; from <= last; from += AT_ONCE) {
        const numbers = Array.from(
          { length: Math.min(AT_ONCE, last - from + 1) },
          (_, i) => from + i,
        );
        const found = await Promise.all(numbers.map(piece));
        found.forEach((bytes, i) => {
          const at = numbers[i] * pieceSize;
          const part = bytes.subarray(Math.max(0, start - at), end + 1 - at);
          out.set(part, Math.max(0, at - start));
        });
      }
      return out;
    },
  };
  return {
    source,
    /** What went wrong, if opening it again by itself wouldn't be right. */
    trouble: () => trouble,
    close() {
      if (over) return;
      over = true;
      pieces.clear();
      finish(now!.view.id);
    },
  };
}

export interface Showing extends MediaPlayback {
  trouble(): Error | null;
}

/** Something to give to an `<img>`, `<video>` or `<audio>`. */
export async function viewHomeFile(
  npub: string,
  path: string,
  media: { kind: MediaKind; type: string },
): Promise<Showing> {
  const file = await openHomeFile(npub, path, media.type);
  const { trouble } = file;
  try {
    const { size } = file.source;
    if (!size) throw new Error("This file is empty.");
    if (media.kind !== "image" && canStream()) {
      const stream = await openStream(file.source).catch(() => null);
      if (stream)
        return {
          ...stream,
          trouble,
          release() {
            stream.release();
            file.close();
          },
        };
    }
    if (size > MAX_WHOLE)
      throw new Error("This file is too big to show on this device. You can download it instead.");
    const bytes = (await file.source.read(0, size - 1)) as Uint8Array<ArrayBuffer>;
    const url = URL.createObjectURL(new Blob([bytes], { type: media.type }));
    file.close();
    return { url, trouble, release: () => URL.revokeObjectURL(url) };
  } catch (e) {
    file.close();
    throw e;
  }
}
