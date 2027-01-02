/**
 * Files on your computers: looking through them, and downloading one here.
 *
 * The computer decides what may be seen (home-node/src/homeFiles.ts). A file is
 * fetched from the computer itself if this device can reach it, which stays on
 * your network. Otherwise the computer puts an encrypted copy on a storage
 * server first, which happens only after you agree. The key comes through the
 * tunnel either way.
 */
import { createFetchBlossomTransport, downloadFileStream } from "@formstr/drive-sdk";

import { usableAddresses } from "../ai/acp/homeNode";
import { JsonRpcError } from "../ai/acp/jsonrpc";

import { openSaver } from "./saveFile";
import { askComputer } from "./scheduled";

export interface HomeEntry {
  name: string;
  path: string;
  folder: boolean;
  size?: number;
  changedAt?: number;
}

export interface HomeListing {
  path: string;
  parent: string | null;
  entries: HomeEntry[];
  hidden: number;
  truncated?: boolean;
  shortcuts: Array<{ name: string; path: string }>;
}

interface Ready {
  id: string;
  key: string;
  size: number;
  name: string;
  chunkSize: number;
}

/** The computer can't be reached directly: ask before a copy goes on a server. */
export class NeedsCopy extends Error {
  constructor() {
    super("This device can’t reach the computer directly.");
  }
}

export interface DownloadOptions {
  /** Agreed: send it by way of this server. */
  server?: string;
  signal?: AbortSignal;
  onProgress?(received: number, size: number): void;
}

const FIND_MS = 2500;
const transport = createFetchBlossomTransport();

export async function ask<T>(
  npub: string,
  what: string,
  params: Record<string, unknown>,
): Promise<T> {
  try {
    return await askComputer<T>(npub, `files/${what}`, params);
  } catch (e) {
    // Older versions pass the question to the agent, which doesn't know it either.
    if (e instanceof JsonRpcError && e.code === -32601)
      throw new Error("Browsing files needs the latest Karm on that computer. Update it there.");
    throw e;
  }
}

export const listHomeFiles = (npub: string, path?: string) =>
  ask<HomeListing>(npub, "list", path ? { path } : {});

/** The first of the computer's addresses that has the file. */
export async function direct(addresses: string[], id: string): Promise<string | null> {
  const tries = usableAddresses(addresses).map(async (address) => {
    const res = await fetch(`${address}/files/${id}`, {
      method: "HEAD",
      signal: AbortSignal.timeout(FIND_MS),
    });
    if (!res.ok) throw new Error("Not there");
    return `${address}/files`;
  });
  return Promise.any(tries).catch(() => null);
}

/** Download a file to this device. Returns where it was saved. */
export async function downloadHomeFile(
  npub: string,
  path: string,
  opts: DownloadOptions = {},
): Promise<string> {
  let ready: Ready;
  let server: string;
  if (opts.server) {
    const copy = await ask<Ready & { server: string }>(npub, "copy", { path, server: opts.server });
    ready = copy;
    server = copy.server;
  } else {
    const offer = await ask<Ready & { addresses: string[]; copyable: boolean }>(npub, "offer", {
      path,
    });
    ready = offer;
    const found = await direct(offer.addresses, offer.id);
    if (!found) {
      void ask(npub, "done", { id: offer.id }).catch(() => {});
      if (offer.copyable) throw new NeedsCopy();
      throw new Error(
        "This file is over 100 MB, so it can only be downloaded with the Karm app on the same network as the computer.",
      );
    }
    server = found;
  }
  try {
    return await receive(ready, server, opts);
  } finally {
    // The computer deletes the copy. If it doesn't hear this, it does so within the hour.
    void ask(npub, "done", { id: ready.id }).catch(() => {});
  }
}

async function receive(file: Ready, server: string, opts: DownloadOptions): Promise<string> {
  opts.signal?.throwIfAborted();
  const saver = await openSaver(file.name);
  try {
    let received = 0;
    const pieces = downloadFileStream(
      {
        ...{ size: file.size, chunkSize: file.chunkSize, encryptionKey: file.key },
        ...{ blobHash: file.id, servers: [server], type: "application/octet-stream" },
      },
      { transport, signal: opts.signal },
    );
    for await (const piece of pieces) {
      opts.signal?.throwIfAborted();
      await saver.write(piece);
      received += piece.byteLength;
      opts.onProgress?.(received, file.size);
    }
    return await saver.finish();
  } catch (e) {
    await saver.cancel().catch(() => {});
    if (opts.signal?.aborted) throw e;
    throw new Error("The download stopped before it was complete. Nothing was saved. Try again.", {
      cause: e,
    });
  }
}
