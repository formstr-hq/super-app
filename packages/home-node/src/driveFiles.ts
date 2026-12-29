/**
 * The person's Formstr Drive, for agents they've allowed (driveTools.ts asks).
 *
 * This computer never has their account's key. The Karm app they said yes in is
 * asked for the two things that need it: opening the Drive Key and signing for
 * the file server. The Drive Key is here only while one request runs.
 */
import { createHash } from "node:crypto";

import {
  createDriveKeyStatusCache,
  createFetchBlossomTransport,
  createRelayPoolStore,
  downloadFile,
  fetchFiles,
  isBlobLive,
  normalizeFolderPath,
  uploadFile,
  type DriveKeyring,
  type FileEntry,
  type FileEventStore,
  type IdentitySigner,
  type RelayPoolStore,
} from "@formstr/drive-sdk";
import type { Event, EventTemplate } from "nostr-tools";
import WebSocket from "ws";

import type { DriveFileRef } from "./boards.js";

/** The same relays as drive.formstr.app (`drive` in @formstr/core of common-packages). */
export const DRIVE_RELAYS = [
  "wss://relay.formstr.app",
  "wss://relay.damus.io",
  "wss://relay.primal.net",
  "wss://nos.lol",
];

const SERVER_LIST_KIND = 10063; // BUD-03
const READ_TIMEOUT_MS = 15_000;
const CLIENT = "karm";

/** The signed-in Karm app on one device. It does only these three things. */
export interface DriveLogin {
  /** The account's public key. Asks the person to sign in or unlock if needed. */
  account(): Promise<string>;
  /** Open the account's own Drive Key event. */
  openKey(event: Event): Promise<string>;
  /** Permission from the account to store or fetch one encrypted file. */
  authorize(verb: "upload" | "get", hash: string): Promise<Event>;
}

/** What agents may know about a file: never its key or where it's stored. */
export interface DriveFileInfo {
  name: string;
  folder: string;
  size: number;
  type: string;
}

export interface DriveUpload {
  bytes: Uint8Array;
  name: string;
  type: string;
  folder: string;
  server?: string;
}

export interface DriveUploadResult {
  alreadyThere: boolean;
  server: string;
  /** Enough to play it inline on a card, when the file is in the single-blob format. */
  file?: DriveFileRef;
}

export interface Drive {
  list(login: DriveLogin): Promise<DriveFileInfo[]>;
  download(login: DriveLogin, name: string, folder?: string): Promise<Uint8Array>;
  upload(login: DriveLogin, file: DriveUpload): Promise<DriveUploadResult>;
}

const refOf = (f: FileEntry): DriveFileRef => ({
  ...(f.id ? { id: f.id } : {}),
  name: f.name,
  size: f.size,
  type: f.type,
  folder: folderOf(f),
  uploadedAt: f.uploadedAt,
  server: f.servers[0] ?? "",
  ...(f.servers.length ? { servers: f.servers } : {}),
  encryptionKey: f.encryptionKey,
  encryptionAlgorithm: f.encryptionAlgorithm,
  ...(f.blobHash ? { blobHash: f.blobHash } : {}),
  ...(f.chunkSize !== undefined ? { chunkSize: f.chunkSize } : {}),
  ...(f.unencryptedFileHash ? { unencryptedFileHash: f.unencryptedFileHash } : {}),
  ...(f.previewHash ? { previewHash: f.previewHash } : {}),
});

const trimSlash = (url: string) => url.replace(/\/+$/, "");
const folderOf = (f: FileEntry) => normalizeFolderPath(f.folderPath ?? "/");

interface Opened {
  pubkey: string;
  store: RelayPoolStore;
  signer: IdentitySigner;
  keyring: DriveKeyring;
}

export class FormstrDrive implements Drive {
  constructor(private readonly relays: readonly string[] = DRIVE_RELAYS) {}

  async list(login: DriveLogin): Promise<DriveFileInfo[]> {
    return this.with(login, async (d) =>
      (await listFiles(d)).map((f) => ({
        name: f.name,
        folder: folderOf(f),
        size: f.size,
        type: f.type,
      })),
    );
  }

  async download(login: DriveLogin, name: string, folder?: string): Promise<Uint8Array> {
    return this.with(login, async (d) => {
      const wanted = folder === undefined ? undefined : normalizeFolderPath(folder);
      const found = (await listFiles(d)).filter(
        (f) => f.name === name && (wanted === undefined || folderOf(f) === wanted),
      );
      if (!found.length) throw new Error(`There's no file named "${name}" in the Drive.`);
      if (found.length > 1)
        throw new Error(
          `Several files are named "${name}", in: ${found.map(folderOf).join(", ")}. Say which "folder".`,
        );
      const blob = await downloadFile(found[0], {
        transport: createFetchBlossomTransport(),
        signer: d.signer,
      });
      return new Uint8Array(await blob.arrayBuffer());
    });
  }

  async upload(login: DriveLogin, file: DriveUpload) {
    return this.with(login, async (d) => {
      const transport = createFetchBlossomTransport();
      const folder = normalizeFolderPath(file.folder);
      const there = (await listFiles(d)).filter((f) => folderOf(f) === folder);
      const hash = createHash("sha256").update(file.bytes).digest("hex");
      const same = there.find(
        (f) =>
          f.unencryptedFileHash === hash &&
          (!file.server || f.servers.some((s) => trimSlash(s) === trimSlash(file.server!))),
      );
      if (same && (await isBlobLive(same, transport)))
        return { alreadyThere: true, server: same.servers[0] ?? "", file: refOf(same) };
      if (there.some((f) => f.name === file.name))
        throw new Error(
          `A different file named "${file.name}" is already in ${folder}. Use another name or folder.`,
        );
      // One server and no fallback, as in the Drive app: which one is the person's choice.
      const server = file.server ? trimSlash(file.server) : await preferredServer(d);
      if (!server)
        throw new Error(
          "This account hasn't chosen a storage server. The person can choose one in https://drive.formstr.app, " +
            'or tell you which to use: pass it as "server".',
        );
      const done = await uploadFile(
        file.bytes,
        { name: file.name, type: file.type, parent: "", folder, servers: [server], client: CLIENT },
        { store: d.store, keyring: d.keyring, signer: d.signer, transport },
      );
      if (!done.publishResult.accepted)
        throw new Error("The file was stored, but no relay would list it in the Drive.");
      const created = done.metadata.file;
      return {
        alreadyThere: false,
        server,
        file: {
          ...(created.id ? { id: created.id } : {}),
          name: created.name,
          size: created.size,
          type: created.type,
          folder: created.folder ?? folder,
          uploadedAt: created.uploadedAt,
          server: created.server ?? created.servers[0] ?? server,
          servers: created.servers,
          encryptionKey: created.encryptionKey,
          encryptionAlgorithm: created.encryptionAlgorithm,
          blobHash: created.blobHash,
          chunkSize: created.chunkSize,
          unencryptedFileHash: created.unencryptedFileHash,
          ...(created.previewHash ? { previewHash: created.previewHash } : {}),
        },
      };
    });
  }

  /** Open the Drive for one request, and forget its key and connections after. */
  private async with<T>(login: DriveLogin, run: (d: Opened) => Promise<T>): Promise<T> {
    const pubkey = await login.account();
    const store = createRelayPoolStore({ relays: this.relays, webSocket: WebSocket });
    try {
      const { signer, watched, refusal } = signerFor(login, pubkey, store);
      const status = await createDriveKeyStatusCache({
        store: watched,
        signer,
        settleMs: 200,
        timeoutMs: 10_000,
      }).get();
      // Never make a Drive Key: a second one replaces the first, and its files are lost.
      if (status.kind === "empty-confirmed")
        throw new Error(
          "This account has no Formstr Drive yet. The person can set it up by opening https://drive.formstr.app once.",
        );
      if (status.kind !== "ready")
        throw refusal() ?? new Error(`Couldn't open the Drive: ${status.reason}`);
      return await run({ pubkey, store, signer, keyring: status.keyring });
    } finally {
      store.close();
    }
  }
}

/**
 * The SDK's idea of a signer, answered by the app. The SDK asks to decrypt some
 * text; the app only opens a Drive Key event it can check itself, so remember
 * which event the text came from.
 */
function signerFor(login: DriveLogin, pubkey: string, store: RelayPoolStore) {
  const keyEvents = new Map<string, Event>();
  let refused: Error | undefined;
  const watched: FileEventStore = {
    relays: store.relays,
    seenOn: (id) => store.seenOn(id),
    publishEvent: (event, options) => store.publishEvent(event, options),
    observe: (filters, handlers, options) =>
      store.observe(
        filters,
        {
          ...handlers,
          onEvent(event) {
            if (event.pubkey === pubkey) keyEvents.set(event.content, event);
            handlers.onEvent(event);
          },
        },
        options,
      ),
  };
  const signer: IdentitySigner = {
    getPublicKey: async () => pubkey,
    async signEvent(template: EventTemplate) {
      const verb = template.tags.find((t) => t[0] === "t")?.[1];
      const hash = template.tags.find((t) => t[0] === "x")?.[1];
      if (template.kind !== 24242 || (verb !== "upload" && verb !== "get") || !hash)
        throw new Error("Karm doesn't sign that for agents.");
      return (await login.authorize(verb, hash)) as Awaited<
        ReturnType<IdentitySigner["signEvent"]>
      >;
    },
    nip44Encrypt: async () => {
      throw new Error("Karm doesn't encrypt with the account for agents.");
    },
    async nip44Decrypt(_from, content) {
      const event = keyEvents.get(content);
      if (!event) throw new Error("Not a Drive Key.");
      try {
        return await login.openKey(event);
      } catch (e) {
        refused = e as Error; // the SDK only says that it couldn't be read
        throw e;
      }
    },
  };
  return { signer, watched, refusal: () => refused };
}

function listFiles(d: Opened): Promise<FileEntry[]> {
  return new Promise((done, fail) => {
    let files: FileEntry[] = [];
    const stop = () => {
      clearTimeout(timer);
      queueMicrotask(() => handle.stop());
    };
    const timer = setTimeout(() => {
      stop();
      fail(new Error("The relays didn't answer in time."));
    }, READ_TIMEOUT_MS);
    const handle = fetchFiles({
      store: d.store,
      keyring: d.keyring,
      onFiles: (next) => (files = next),
      onEose: () => {
        stop();
        done(files);
      },
    });
  });
}

/** The first server in the account's published list, if it has one. */
function preferredServer(d: Opened): Promise<string | undefined> {
  return new Promise((done) => {
    let newest: Event | undefined;
    const finish = () => {
      clearTimeout(timer);
      queueMicrotask(() => handle.unobserve());
      const url = newest?.tags.find(
        (t) => t[0] === "server" && /^https?:\/\/\S+$/.test(t[1] ?? ""),
      )?.[1];
      done(url && trimSlash(url));
    };
    const timer = setTimeout(finish, READ_TIMEOUT_MS);
    const handle = d.store.observe([{ kinds: [SERVER_LIST_KIND], authors: [d.pubkey] }], {
      onEvent: (e) => {
        if (!newest || e.created_at > newest.created_at) newest = e;
      },
      onEose: finish,
    });
  });
}
