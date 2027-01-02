/**
 * Looking at a photo, or playing a video or sound, that's on one of your
 * computers, without downloading it first.
 *
 * The computer hands out the file in numbered pieces, each encrypted with its
 * own key (`view` in home-node/src/homeFiles.ts). Only the pieces that are
 * played are fetched, straight from the computer. If this device can't reach
 * it, and you agreed, the computer puts a few pieces at a time on a Blossom
 * server, staying a little ahead, and deletes them once they're here. The key
 * comes through the tunnel, and nothing of the file goes over relays.
 */
import { create } from "zustand";

import { ask, direct, type HomeEntry } from "./homeFiles";
import { canStream, openStream, type MediaPlayback, type MediaSource } from "./mediaStream";

export type MediaKind = "image" | "video" | "audio";

/** Home nodes look up the same ones in messages: SHOWABLE in home-node/src/homeFiles.ts. */
export const TYPES: Record<string, string> = {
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

/** The computer can't be reached directly: ask before going by way of a server. */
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

/** The server didn't do its part; another one may. */
export class ServerTrouble extends Error {}

const LS_SERVERS = "karm:view-through";
const readServers = (): Record<string, string> => {
  try {
    return (JSON.parse(localStorage.getItem(LS_SERVERS) ?? "{}") as Record<string, string>) ?? {};
  } catch {
    return {};
  }
};
/** Computers whose files may be shown by way of a server without asking, and which server. */
export const useViewServers = create<Record<string, string>>(readServers);
export function rememberViewServer(npub: string, server: string | null): void {
  const { [npub]: _, ...rest } = useViewServers.getState();
  const next = server ? { ...rest, [npub]: server } : rest;
  localStorage.setItem(LS_SERVERS, JSON.stringify(next));
  useViewServers.setState(next, true);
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
const KEEP_PIECES = 16;
const AT_ONCE = 4;
/** By way of a server: pieces to be ahead of what's played, and when to ask for more. */
const AHEAD = 6;
const ASK_MORE = 3;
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

/** A file on a computer that can be read from any point. With a `server`, also from afar. */
export async function openHomeFile(npub: string, path: string, type: string, server?: string) {
  let over = false;
  /** Without a base it goes by way of the server. */
  let now: { view: Viewing; base: string | null; key: CryptoKey } | undefined;
  let trouble: Error | null = null;
  let renewing: Promise<unknown> | null = null;
  const finish = (id: string) => void ask(npub, "done", { id }).catch(() => {});

  const start = async () => {
    const view = await ask<Viewing>(npub, "view", { path });
    const base = await direct(view.addresses, view.id);
    if (over || (!base && !server)) {
      finish(view.id);
      throw over ? new Error("Closed.") : new NotNearby();
    }
    if (now && (now.view.size !== view.size || now.view.changedAt !== view.changedAt)) {
      finish(view.id);
      throw new FileChanged();
    }
    const raw = fromHex(view.key);
    const key = await crypto.subtle.importKey("raw", raw, "HKDF", false, ["deriveKey"]);
    return (now = { view, base, key });
  };
  const { size, pieceSize } = (await start()).view;

  /** The computer restarted, got another address, or forgot us after a long pause. */
  const renew = () => (renewing ??= start().finally(() => (renewing = null)));

  /** Asked for in the same moment: put on the server together, with one signature. */
  let wanted: Array<{
    n: number;
    view: Viewing;
    take(hash: string | null): void;
    fail(e: unknown): void;
  }> = [];
  /** On the server, and already here. */
  let got: string[] = [];
  const sendWanted = () => {
    // Opened anew since: these have to be asked for again, with the new key.
    for (const w of wanted) if (w.view !== now!.view) w.take(null);
    const all = wanted.filter((w) => w.view === now!.view);
    wanted = [];
    for (let i = 0; i < all.length; i += AT_ONCE) {
      const some = all.slice(i, i + AT_ONCE);
      const params = { id: now!.view.id, server, numbers: some.map((w) => w.n), got };
      got = [];
      ask<{ hashes?: string[]; changed?: true }>(npub, "pieces", params).then(
        ({ hashes, changed }) =>
          some.forEach((w, j) =>
            changed ? w.fail(new FileChanged()) : w.take(hashes?.[j] ?? null),
          ),
        (e) => some.forEach((w) => w.fail(e)),
      );
    }
  };
  /** A piece by way of the server. Null: the computer doesn't know this viewing any more. */
  const throughServer = async (
    n: number,
    view: Viewing,
  ): Promise<Uint8Array<ArrayBuffer> | null> => {
    const hash = await new Promise<string | null>((take, fail) => {
      if (!wanted.length) setTimeout(sendWanted);
      wanted.push({ n, view, take, fail });
    });
    if (!hash) return null;
    const res = await fetch(`${server}/${hash}`, { signal: AbortSignal.timeout(PIECE_MS) }).catch(
      () => null,
    );
    const bytes = res?.ok ? await res.arrayBuffer().catch(() => null) : null;
    got.push(hash);
    if (!bytes)
      throw new ServerTrouble(`${new URL(server!).host} didn’t give the file back. Try another.`);
    return new Uint8Array(bytes);
  };

  const fetchPiece = async (n: number, again = true): Promise<Uint8Array> => {
    if (over) throw new Error("Closed.");
    await renewing;
    const { view, base, key } = now!;
    let sealed: Uint8Array<ArrayBuffer> | null = null;
    if (base) {
      const res = await fetch(`${base}/${view.id}/${n}`, {
        signal: AbortSignal.timeout(PIECE_MS),
      }).catch(() => null);
      if (res?.status === 410) throw new FileChanged();
      if (res?.ok)
        sealed = await res.arrayBuffer().then(
          (b) => new Uint8Array(b),
          () => null,
        );
    } else
      sealed = await throughServer(n, view).catch((e: Error) => {
        // What the computer says about the server comes as an ordinary error.
        throw /another server/.test(e.message) ? new ServerTrouble(e.message) : e;
      });
    if (sealed) return openPiece(sealed, key, n);
    if (!again) throw new Error("The computer can’t be reached right now.");
    // Another piece may have renewed it already. By now it may have to go by way of the server.
    if (now!.view === view) await renew();
    return fetchPiece(n, false);
  };

  const pieces = new Map<number, Promise<Uint8Array>>();
  const piece = (n: number) => {
    const got = pieces.get(n) ?? fetchPiece(n);
    pieces.delete(n);
    pieces.set(n, got);
    got.then(
      () => {
        if (!(trouble instanceof FileChanged)) trouble = null;
      },
      (e: Error) => {
        if (!over && !(trouble instanceof FileChanged)) trouble = e;
        if (pieces.get(n) === got) pieces.delete(n);
      },
    );
    for (const old of pieces.keys()) {
      if (pieces.size <= KEEP_PIECES) break;
      pieces.delete(old);
    }
    return got;
  };

  const lastPiece = Math.ceil(size / pieceSize) - 1;
  const readAhead = (from: number) => {
    const more = Math.min(from + ASK_MORE, lastPiece);
    if (from > lastPiece || pieces.has(more)) return;
    for (let n = from; n <= Math.min(from + AHEAD - 1, lastPiece); n++)
      if (!pieces.has(n)) void piece(n).catch(() => {});
  };

  let lastRead = -2;
  const source: MediaSource = {
    size,
    type,
    ...(now!.base ? {} : { atOnce: pieceSize }),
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
      // Not before it's here, and not when jumping around: that would hold up what's waited for.
      if (!now!.base && !over && (first === lastRead || first === lastRead + 1))
        readAhead(last + 1);
      lastRead = last;
      return out;
    },
  };
  return {
    source,
    /** Why the last piece that failed did. */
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
  /** What went wrong with fetching it, if that's why it stopped. */
  trouble(): Error | null;
}

/** Something to give to an `<img>`, `<video>` or `<audio>`. */
export async function viewHomeFile(
  npub: string,
  path: string,
  media: { kind: MediaKind; type: string },
  server?: string,
): Promise<Showing> {
  const file = await openHomeFile(npub, path, media.type, server);
  const { trouble } = file;
  try {
    const { size } = file.source;
    if (!size) throw new Error("This file is empty.");
    if (media.kind !== "image" && canStream()) {
      // If it can't be fetched, the browser would only say it can't play it.
      await file.source.read(0, 0);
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

/** Shown in a conversation by themselves. Anything bigger waits for a tap. */
export const SMALL = 2 * 1000 * 1000;
const KEEP_SMALL = 40;
const SMALL_AT_ONCE = 2;
const small = new Map<string, Promise<Blob>>();
let loading = 0;
const queue: Array<() => void> = [];

/** A small file, whole. By way of a server only if you said not to ask for this computer. */
export function smallFile(npub: string, file: HomeEntry, type: string): Promise<Blob> {
  const key = `${npub} ${file.path} ${file.changedAt} ${file.size}`;
  const known = small.get(key);
  if (known) return known;
  const load = async () => {
    if (loading >= SMALL_AT_ONCE) await new Promise<void>((go) => queue.push(go));
    loading++;
    try {
      const open = await openHomeFile(npub, file.path, type, useViewServers.getState()[npub]);
      try {
        const { size } = open.source;
        // It may have grown since it was looked up.
        if (!size || size > SMALL) throw new Error("Not a small file.");
        const bytes = (await open.source.read(0, size - 1)) as Uint8Array<ArrayBuffer>;
        return new Blob([bytes], { type });
      } finally {
        open.close();
      }
    } finally {
      loading--;
      queue.shift()?.();
    }
  };
  const blob = load();
  small.set(key, blob);
  blob.catch(() => small.delete(key));
  for (const old of small.keys()) {
    if (small.size <= KEEP_SMALL) break;
    small.delete(old);
  }
  return blob;
}

const NAMED = new RegExp(`\\.(${Object.keys(TYPES).join("|")})(?![a-z0-9])`, "i");
const found = new Map<string, Promise<HomeEntry[]>>();

/** The lines of a message that may name a photo, video or sound. */
export const linesWithMedia = (text: string): string =>
  text
    .split("\n")
    .filter((line) => NAMED.test(line))
    .join("\n");

/** The files those lines name that are on the computer. */
export function findNamed(npub: string, sessionId: string, lines: string): Promise<HomeEntry[]> {
  const key = `${npub} ${sessionId} ${lines}`;
  const known = found.get(key);
  if (known) return known;
  const files = ask<{ files: HomeEntry[] }>(npub, "find", { sessionId, text: lines }).then((a) =>
    a.files.filter((f) => mediaOf(f.name)),
  );
  found.set(key, files);
  files.catch(() => found.delete(key));
  if (found.size > 200) found.delete(found.keys().next().value!);
  return files;
}
