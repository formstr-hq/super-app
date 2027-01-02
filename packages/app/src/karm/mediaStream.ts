/**
 * Seekable playback of encrypted recordings from Formstr Drive.
 *
 * Ported from formstr-drive's swMediaStream.ts / sw.js: the service worker
 * answers the media element's Range requests by asking this page for just the
 * plaintext slice, which `@formstr/drive-sdk` decrypts from the matching
 * Blossom ciphertext range. The key never leaves the page.
 */
import {
  createFetchBlossomTransport,
  downloadFile,
  readFileRange,
  type BlobFile,
} from "@formstr/drive-sdk";
import { Channel, invoke } from "@tauri-apps/api/core";

import type { DriveFileRef } from "./boards";
import { isDesktopApp } from "./platform";
import { base64 } from "./saveFile";

const transport = createFetchBlossomTransport();

function blobOf(drive: DriveFileRef): BlobFile {
  if (!drive.blobHash || !drive.chunkSize)
    throw new Error("This recording isn't in Formstr Drive's streaming format.");
  return {
    size: drive.size,
    chunkSize: drive.chunkSize,
    blobHash: drive.blobHash,
    encryptionKey: drive.encryptionKey,
    ...(drive.unencryptedFileHash ? { unencryptedFileHash: drive.unencryptedFileHash } : {}),
    servers: drive.servers?.length ? drive.servers : [drive.server],
    type: drive.type,
  };
}

const rangeSupport = new Map<string, boolean>();

/** Whether a Blossom server honors Range requests (206 rather than 200). */
async function probeRangeSupport(drive: DriveFileRef): Promise<boolean> {
  const server = drive.servers?.[0] ?? drive.server;
  if (rangeSupport.get(server) === true) return true;
  try {
    if (!drive.blobHash || !transport.downloadRange) throw new Error("No range support");
    const { satisfied } = await transport.downloadRange({
      server,
      hash: drive.blobHash,
      start: 0,
      end: 0,
    });
    // A transient failure mustn't disable streaming for this server until restart.
    if (satisfied) rangeSupport.set(server, true);
    return satisfied;
  } catch {
    return false;
  }
}

export function canStreamMedia(drive: DriveFileRef): boolean {
  return !!drive.blobHash && !!drive.chunkSize && canStream();
}

async function waitForServiceWorkerController(): Promise<ServiceWorker> {
  await new Promise<ServiceWorkerRegistration>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Service worker unavailable")), 3000);
    navigator.serviceWorker.ready.then(
      (registration) => {
        clearTimeout(timer);
        resolve(registration);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
  const existing = navigator.serviceWorker.controller;
  if (existing) return existing;
  return new Promise<ServiceWorker>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("Service worker isn't controlling this page yet.")),
      5000,
    );
    const onControllerChange = () => {
      const controller = navigator.serviceWorker.controller;
      if (!controller) return;
      clearTimeout(timer);
      navigator.serviceWorker.removeEventListener("controllerchange", onControllerChange);
      resolve(controller);
    };
    navigator.serviceWorker.addEventListener("controllerchange", onControllerChange);
  });
}

export interface MediaPlayback {
  /** Feed straight into a <video>/<audio> src. */
  url: string;
  /** The service-worker session id, when this is a streamed URL. */
  streamId?: string;
  release(): void;
}

async function readRange(drive: DriveFileRef, start: number, end: number): Promise<Uint8Array> {
  return readFileRange(blobOf(drive), start, end, { transport });
}

/** Something that can be played from any point. */
export interface MediaSource {
  size: number;
  type: string;
  /** The bytes from start up to and including end. */
  read(start: number, end: number): Promise<Uint8Array>;
  /** Ask for no more than this at once. It then reads ahead by itself. */
  atOnce?: number;
}

/** Stream a Drive recording with Range requests, decrypting only what is played. */
export const openMediaSession = (drive: DriveFileRef, sessionId?: string): Promise<MediaPlayback> =>
  openStream(
    {
      size: drive.size,
      type: drive.type,
      read: (start, end) => readRange(drive, start, end),
    },
    sessionId,
  );

/** Whether something can be played here while it's still being fetched. */
export const canStream = (): boolean =>
  typeof window !== "undefined" &&
  (isDesktopApp() || ("serviceWorker" in navigator && window.isSecureContext));

const READ_AHEAD_BYTES = 4 * 1024 * 1024;

/** Reads what the player asks for, and a bit further while it plays on. */
function readingAhead(source: MediaSource) {
  let ahead: { start: number; end: number; promise: Promise<Uint8Array> } | null = null;
  let lastServedEnd = -1;
  let released = false;
  const prefetchFrom = (start: number) => {
    if (released || source.atOnce || start >= source.size) {
      ahead = null;
      return;
    }
    const end = Math.min(start + READ_AHEAD_BYTES - 1, source.size - 1);
    const promise = source.read(start, end);
    const entry = { start, end, promise };
    ahead = entry;
    promise.catch(() => {
      if (ahead === entry) ahead = null;
    });
  };

  return {
    async read(start: number, end: number): Promise<Uint8Array> {
      const hit = ahead && ahead.start === start && ahead.end >= end ? ahead : null;
      let bytes: Uint8Array;
      if (hit) {
        try {
          bytes = (await hit.promise).subarray(0, end - start + 1);
        } catch {
          bytes = await source.read(start, end);
        }
      } else {
        bytes = await source.read(start, end);
      }
      const sequential = start === lastServedEnd + 1;
      lastServedEnd = end;
      if (sequential) prefetchFrom(end + 1);
      else ahead = null;
      return bytes;
    },
    stop() {
      released = true;
      ahead = null;
    },
  };
}

const LOOK_MS = 500;

/**
 * Tells the desktop app where its player is, because that would read all of the file
 * right away (see playing.rs).
 *
 * Also wakes the player up. WebKitGTK may wait for the whole file, both to begin and
 * after running out, although it has enough to go on.
 */
function followPlayer(id: string, url: string) {
  let before = -1;
  let told = "";
  let begun = false;
  let arrived = false;
  const look = () => {
    const el = [...document.querySelectorAll<HTMLMediaElement>("video, audio")].find(
      (e) => e.src === url,
    );
    if (!el) return;
    const at = el.currentTime;
    // It says paused until it has enough to begin by itself.
    const beginning = el.autoplay && el.paused && at === 0 && el.readyState < 4;
    let stuck = at === before && !el.ended && (!el.paused || el.seeking || beginning);
    before = at;
    if (!el.paused) begun = true;
    if (!stuck) arrived = false;
    // Only begins it once: after that it may be paused on purpose.
    const wake = beginning ? !begun && el.readyState >= 2 : arrived && !el.seeking;
    if (stuck && wake) {
      begun = true;
      arrived = false;
      stuck = false;
      // Playing alone doesn't do it when it isn't paused.
      el.pause();
      void el.play().catch(() => {});
    }
    const duration = Number.isFinite(el.duration) ? el.duration : null;
    const now = `${at} ${duration} ${stuck}`;
    if (now === told && !stuck) return;
    told = now;
    void invoke("play_at", { id, at, duration, stuck }).catch(() => {});
  };
  const timer = setInterval(look, LOOK_MS);
  return {
    arrived: () => void (arrived = true),
    stop: () => clearInterval(timer),
  };
}

/**
 * The desktop app has no service worker, so the app itself gives the player an
 * address on this computer, and asks here for each part (src-tauri/src/playing.rs).
 */
async function openDesktopStream(source: MediaSource, id: string): Promise<MediaPlayback> {
  const reader = readingAhead(source);
  let released = false;
  const ask = new Channel<{ n: number; start: number; end: number }>();
  ask.onmessage = ({ n, start, end }) => {
    if (released) return;
    void reader
      .read(start, end)
      .then(base64, () => null)
      .then(async (data) => {
        if (released) return;
        await invoke("play_answer", { id, n, data });
        if (data !== null) follow.arrived();
      })
      .catch(() => {});
  };
  const mime = source.type || "application/octet-stream";
  const url = await invoke<string>("play_begin", {
    ...{ id, size: source.size, mime, ask },
    atOnce: source.atOnce ?? null,
  });
  const follow = followPlayer(id, url);
  return {
    url,
    streamId: id,
    release() {
      if (released) return;
      released = true;
      follow.stop();
      reader.stop();
      void invoke("play_end", { id }).catch(() => {});
    },
  };
}

export async function openStream(source: MediaSource, sessionId?: string): Promise<MediaPlayback> {
  const id = sessionId ?? crypto.randomUUID();
  if (isDesktopApp()) return openDesktopStream(source, id);
  const controller = await waitForServiceWorkerController();
  const channel = new MessageChannel();
  const port = channel.port1;
  const reader = readingAhead(source);
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    reader.stop();
    try {
      port.postMessage({ type: "media-end" });
    } catch {
      /* the worker may already be gone */
    }
    port.onmessage = null;
    port.close();
  };

  port.onmessage = (event) => {
    const msg = event.data;
    if (!msg || msg.type !== "range") return;
    void (async () => {
      try {
        const bytes = await reader.read(msg.start, msg.end);
        const buffer = bytes.buffer.slice(
          bytes.byteOffset,
          bytes.byteOffset + bytes.byteLength,
        ) as ArrayBuffer;
        port.postMessage({ type: "range-data", reqId: msg.reqId, buffer }, [buffer]);
      } catch (e) {
        port.postMessage({
          type: "range-error",
          reqId: msg.reqId,
          message: e instanceof Error ? e.message : "Failed to decrypt range",
        });
      }
    })();
  };

  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(
      () => reject(new Error("Timed out starting the media service worker")),
      10_000,
    );
    const onReady = (event: MessageEvent) => {
      if (event.data?.type !== "media-ready") return;
      clearTimeout(timeout);
      port.removeEventListener("message", onReady);
      resolve();
    };
    port.addEventListener("message", onReady);
    port.start();
    controller.postMessage(
      {
        type: "media-start",
        id,
        size: source.size,
        mimeType: source.type || "application/octet-stream",
        ...(source.atOnce ? { maxRange: source.atOnce } : {}),
      },
      [channel.port2],
    );
  });

  return { url: `/__stream_media__/${encodeURIComponent(id)}`, streamId: id, release };
}

const blobUrls = new Map<string, Promise<string>>();

/** Whole-file fallback: decrypt with the SDK and return an object URL. */
export function downloadDriveBlobUrl(drive: DriveFileRef): Promise<string> {
  const key = `${drive.blobHash ?? drive.hash ?? ""}:${drive.server}`;
  const known = blobUrls.get(key);
  if (known) return known;
  const loading = (async () => {
    const blob = await downloadFile(blobOf(drive), { transport });
    return URL.createObjectURL(blob);
  })();
  blobUrls.set(key, loading);
  loading.catch(() => {
    if (blobUrls.get(key) === loading) blobUrls.delete(key);
  });
  return loading;
}

/** Open a Drive recording for inline playback: streamed video/audio, or a blob URL. */
export async function openDriveMedia(
  drive: DriveFileRef,
  kind: "video" | "image" | "audio",
): Promise<MediaPlayback> {
  if ((kind === "video" || kind === "audio") && canStreamMedia(drive)) {
    try {
      if (await probeRangeSupport(drive)) {
        const session = await openMediaSession(drive);
        return session;
      }
    } catch {
      /* fall back to decrypting the whole file */
    }
  }
  return { url: await downloadDriveBlobUrl(drive), release: () => {} };
}

/** Tests can forget blob URLs made for previous fixtures. */
export function clearMediaStreamCache(): void {
  rangeSupport.clear();
  blobUrls.clear();
}
