/**
 * Browsing this computer's files from the person's other devices, and
 * downloading them.
 *
 * Only paired devices get here: requests come through the hub. File names go
 * through the tunnel. Files don't, because every frame of the tunnel is also
 * sent over the public relays. Instead a file is made ready under a random
 * address, encrypted with a key made for that one download, and only the key
 * goes through the tunnel. The bytes then travel one of two ways:
 *
 * - directly, from this computer's own port (relay.ts), when the device can
 *   reach it. A backup route or a mesh is one more address for the same thing;
 * - as an encrypted copy on a Blossom server, which is deleted again.
 *
 * To look at a photo or play a video without downloading it, the file is fetched
 * in numbered pieces instead (`view`), in any order and as often as needed. A
 * device that can't reach this computer gets the same pieces by way of a Blossom
 * server (`pieces`), a few at a time, each deleted once it's been fetched.
 *
 * What's shown is the home folder, the work folder and projects' folders,
 * without hidden files and those that usually hold secrets. A paired device can
 * have an agent read those anyway; this keeps them from being opened or copied
 * to a server by accident.
 */
import { createCipheriv, createHash, hkdfSync, randomBytes } from "node:crypto";
import { constants, readFileSync, renameSync, writeFileSync } from "node:fs";
import { open, readdir, realpath, stat, type FileHandle } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import {
  createBlossomAuthorization,
  createFetchBlossomTransport,
  deriveBlobKey,
  encryptFile,
  encryptSegment,
  segmentCount,
  uploadEncryptedFile,
  type BlossomTransport,
} from "@formstr/drive-sdk";
import { finalizeEvent, generateSecretKey, getPublicKey, type EventTemplate } from "nostr-tools";

import { extractMediaPaths } from "./cardMedia.js";

const MAX_LISTED = 500;
/** Photos and videos looked up for one message. */
const MAX_FOUND = 12;
/** What the app can show: TYPES in app/src/karm/viewFile.ts. */
const SHOWABLE = [
  ...["jpg", "jpeg", "png", "gif", "webp", "avif", "bmp", "svg"],
  ...["mp4", "m4v", "mov", "webm", "mkv", "ogv"],
  ...["mp3", "m4a", "aac", "wav", "ogg", "oga", "opus", "flac"],
];
/** Copies are encrypted in memory. */
const MAX_COPY = 100 * 1024 * 1024;
const CHUNK = 256 * 1024;
/** A file made ready has to be fetched within this long. */
const OFFER_MS = 10 * 60_000;
const MAX_OFFERS = 50;
/** What's being looked at is fetched in pieces this big. */
const PIECE = 1024 * 1024;
/** Looking at a file ends when nothing was fetched for this long (a paused video). */
const VIEW_MS = 60 * 60_000;
const MAX_VIEWS = 20;
/** How many pieces may be asked for at once by way of a server. */
const MAX_PIECES = 4;
const UPLOAD_MS = 60_000;
/** A copy on a server is deleted after this long, also if the device never said it's done. */
const COPY_MS = 60 * 60_000;
/** Give up on deleting a copy the server keeps refusing to delete. */
const GIVE_UP_MS = 7 * 24 * 60 * 60_000;
const SWEEP_MS = 5 * 60_000;

export interface HomeEntry {
  name: string;
  path: string;
  folder: boolean;
  size?: number;
  changedAt?: number;
}

export interface HomeListing {
  path: string;
  /** Null at the top of what can be browsed. */
  parent: string | null;
  entries: HomeEntry[];
  /** How many hidden and private ones aren't shown. */
  hidden: number;
  truncated?: boolean;
  shortcuts: Array<{ name: string; path: string }>;
}

interface Offer {
  key: string;
  path: string;
  size: number;
  mtimeMs: number;
  until: number;
}

interface View {
  key: Buffer;
  path: string;
  size: number;
  mtimeMs: number;
  until: number;
  /** Signs its copies on servers. Made for this one viewing. */
  secret?: Uint8Array;
}

interface Rules {
  home: string;
  /** The work folder and projects' folders. */
  folders: string[];
  /** Karm's own data. */
  own: string[];
}

interface Copy {
  hash: string;
  server: string;
  /** Made for this one copy or viewing, so servers can't tell whose it is. Hex. */
  secret: string;
  at: number;
}

export interface HomeFilesOptions {
  /** Folders that may be browsed besides the home folder. */
  folders(): Array<{ name: string; path: string }>;
  /** Addresses other devices can fetch from, e.g. http://192.168.0.5:4578. */
  addresses(): string[];
  /** Remembers copies that still have to be deleted. */
  copiesFile?: string;
  /** Never shown, whatever they're called: Karm's own data. */
  private?: string[];
  home?: string;
  transport?: BlossomTransport;
  log?: (line: string) => void;
}

const PRIVATE_NAME =
  /(^id_(rsa|dsa|ecdsa|ed25519)|\.(pem|p12|pfx|ppk|kdbx?|jks|keystore|ovpn|env)$|^wallet\.dat$|^credentials(\.\w+)?$|^secrets?(\.\w+)?$|(^|[^a-z])nsec|private.?key|recovery.?(key|code|phrase)|seed.?phrase)/i;
/** In the home folder: where programs keep passwords and sign-ins on macOS and Windows. */
const PROGRAM_DATA = /^(library|appdata|application data)$/i;

const isPrivateName = (name: string) => name.startsWith(".") || PRIVATE_NAME.test(name);

/** Keynote presentations end in .key too, but they're zip files. */
async function isKeyFile(path: string): Promise<boolean> {
  if (!/\.key$/i.test(path)) return false;
  const file = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0)).catch(() => null);
  if (!file) return true;
  try {
    const head = Buffer.alloc(4);
    await file.read(head, 0, 4, 0);
    return head.toString("latin1") !== "PK\x03\x04";
  } catch {
    return true;
  } finally {
    await file.close();
  }
}

const inside = (root: string, path: string) => {
  const rest = relative(root, path);
  return rest === "" || (rest !== ".." && !rest.startsWith(`..${sep}`) && !isAbsolute(rest));
};

export class HomeFiles {
  private readonly offers = new Map<string, Offer>();
  /** Least recently used first. */
  private readonly views = new Map<string, View>();
  private copies: Copy[] = [];
  private readonly home: string;
  private readonly transport: BlossomTransport;
  private readonly timer: ReturnType<typeof setInterval>;

  constructor(private readonly opts: HomeFilesOptions) {
    this.home = opts.home ?? homedir();
    this.transport = opts.transport ?? createFetchBlossomTransport();
    if (opts.copiesFile)
      try {
        const kept = JSON.parse(readFileSync(opts.copiesFile, "utf8")) as Copy[];
        if (Array.isArray(kept)) this.copies = kept;
      } catch {
        /* none yet */
      }
    this.timer = setInterval(() => void this.sweep(), SWEEP_MS);
    this.timer.unref?.();
    void this.sweep();
  }

  close(): void {
    clearInterval(this.timer);
  }

  /** `_karm/files/*`, from a paired device. */
  async request(method: string, params: Record<string, unknown>): Promise<unknown> {
    switch (method) {
      case "_karm/files/list":
        return this.list(params.path);
      case "_karm/files/find":
        return this.find(params.text, params.folder);
      case "_karm/files/offer":
        return this.offer(params.path);
      case "_karm/files/view":
        return this.view(params.path);
      case "_karm/files/pieces":
        return this.pieces(params);
      case "_karm/files/copy":
        return this.copy(params.path, params.server);
      case "_karm/files/done":
        await this.done(String(params.id ?? ""));
        return {};
      default:
        throw new Error("Update Karm on this computer first.");
    }
  }

  async list(input: unknown): Promise<HomeListing> {
    const asked = typeof input === "string" && input.trim() ? input.trim() : "~";
    const rules = await this.rules();
    const { path } = await this.allowed(asked, rules);
    const found = await readdir(path, { withFileTypes: true }).catch(
      (e: NodeJS.ErrnoException): never => {
        if (e.code === "ENOTDIR") throw new Error("That's a file, not a folder.");
        throw new Error("This computer doesn't let Karm open that folder.");
      },
    );
    const shown: HomeEntry[] = [];
    let hidden = 0;
    for (const { name } of found) {
      const full = join(path, name);
      try {
        // Follows links, and refuses those that lead somewhere that isn't shown.
        const real = (await this.allowed(full, rules)).path;
        const info = await stat(real);
        if (info.isDirectory()) shown.push({ name, path: this.short(full), folder: true });
        else if (info.isFile())
          shown.push({
            ...{ name, path: this.short(full), folder: false },
            ...{ size: info.size, changedAt: Math.round(info.mtimeMs) },
          });
      } catch {
        hidden++;
      }
    }
    shown.sort(
      (a, b) =>
        Number(b.folder) - Number(a.folder) ||
        a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true }),
    );
    return {
      path: this.short(path),
      parent: await this.allowed(dirname(path), rules).then(
        (up) => (up.path === path ? null : this.short(up.path)),
        () => null,
      ),
      entries: shown.slice(0, MAX_LISTED),
      hidden,
      ...(shown.length > MAX_LISTED ? { truncated: true } : {}),
      shortcuts: [{ name: "Home", path: "~" }, ...this.opts.folders()].map((s) => ({
        name: s.name,
        path: this.short(resolve(this.expand(s.path))),
      })),
    };
  }

  /** The photos, videos and sounds a message names that are here and may be shown. */
  async find(text: unknown, folder: unknown): Promise<{ files: HomeEntry[] }> {
    if (typeof text !== "string" || typeof folder !== "string") return { files: [] };
    const rules = await this.rules();
    const files = new Map<string, HomeEntry>();
    for (const named of extractMediaPaths(text.slice(0, 20_000), SHOWABLE).slice(0, MAX_FOUND))
      try {
        const { path } = await this.allowed(
          resolve(this.expand(folder), this.expand(named)),
          rules,
        );
        const info = await stat(path);
        if (!info.isFile()) continue;
        files.set(path, {
          ...{ name: basename(path), path: this.short(path), folder: false },
          ...{ size: info.size, changedAt: Math.round(info.mtimeMs) },
        });
      } catch {
        /* Not here, or not shown. */
      }
    return { files: [...files.values()] };
  }

  /** Make a file ready to be fetched from this computer, once. */
  async offer(input: unknown) {
    const { path, size, mtimeMs } = await this.file(input);
    for (const [id, o] of this.offers) if (o.until < Date.now()) this.offers.delete(id);
    if (this.offers.size >= MAX_OFFERS)
      throw new Error("Too many downloads at once. Try again in a few minutes.");
    const id = randomBytes(32).toString("hex");
    const key = Buffer.from(generateSecretKey()).toString("hex");
    this.offers.set(id, { key, path, size, mtimeMs, until: Date.now() + OFFER_MS });
    return {
      ...{ id, key, size, name: basename(path), chunkSize: CHUNK },
      addresses: this.opts.addresses(),
      /** Whether it can go through a server instead. */
      copyable: size <= MAX_COPY,
    };
  }

  /** Let a file be looked at: fetched from this computer in pieces, until `done`. */
  async view(input: unknown) {
    const { path, size, mtimeMs } = await this.file(input);
    for (const [id, v] of this.views) if (v.until < Date.now()) this.views.delete(id);
    // A device that left without a word doesn't keep others from looking.
    for (const id of this.views.keys()) {
      if (this.views.size < MAX_VIEWS) break;
      this.views.delete(id);
    }
    const id = randomBytes(32).toString("hex");
    const key = randomBytes(32);
    this.views.set(id, { key, path, size, mtimeMs, until: Date.now() + VIEW_MS });
    return {
      ...{ id, key: key.toString("hex"), size, changedAt: mtimeMs, pieceSize: PIECE },
      addresses: this.opts.addresses(),
    };
  }

  /**
   * Put some pieces of a file that's being looked at on a server. One signature covers them
   * all. `got` are earlier ones the device has, which are deleted.
   */
  async pieces(
    params: Record<string, unknown>,
  ): Promise<{ hashes: string[] } | { gone: true } | { changed: true }> {
    const { id, numbers, got } = params;
    const view = this.views.get(String(id));
    if (!view || view.until < Date.now()) return { gone: true };
    const server = serverUrl(params.server);
    const last = Math.ceil(view.size / PIECE) - 1;
    if (
      !Array.isArray(numbers) ||
      !numbers.length ||
      numbers.length > MAX_PIECES ||
      !numbers.every((n) => Number.isInteger(n) && n >= 0 && n <= last)
    )
      throw new Error("Those pieces aren't in the file.");
    this.keep(String(id), view);
    view.secret ??= generateSecretKey();
    const secret = Buffer.from(view.secret).toString("hex");
    if (Array.isArray(got))
      for (const c of this.copies.filter((c) => c.secret === secret && got.includes(c.hash)))
        void this.remove(c);

    const sealed = await Promise.all(numbers.map((n: number) => this.readPiece(view, n))).catch(
      (e: Error) => this.opts.log?.(`showing a file stopped: ${e.message}`),
    );
    // Or moved or deleted. Like the 410 when it's fetched directly.
    if (!sealed) return { changed: true };
    const hashes = sealed.map((bytes) => createHash("sha256").update(bytes).digest("hex"));
    const authorization = await createBlossomAuthorization(
      signerOf(view.secret),
      "upload",
      hashes,
      "Upload encrypted file",
      3600,
      () => Math.floor(Date.now() / 1000),
    );
    const copies = hashes.map((hash): Copy => ({ hash, server, secret, at: Date.now() }));
    // Before they're sent, as in copy().
    this.save([...this.copies, ...copies]);
    const sent = await Promise.allSettled(
      sealed.map((bytes) =>
        this.transport.upload({
          ...{ server, bytes: new Uint8Array(bytes), authorization },
          signal: AbortSignal.timeout(UPLOAD_MS),
        }),
      ),
    );
    const refused = sent.find((s) => s.status === "rejected");
    // The device may have closed it meanwhile.
    if (refused || this.views.get(String(id)) !== view)
      copies.forEach((c, i) => {
        const s = sent[i];
        if (s.status === "rejected" && saidNo(s.reason)) this.forget(c);
        else void this.remove(c);
      });
    if (refused) throw notTaken(server, refused.reason as Error);
    return this.views.get(String(id)) === view ? { hashes } : { gone: true };
  }

  /** Put an encrypted copy on a server, for a device that can't reach this computer directly. */
  async copy(input: unknown, server: unknown) {
    const to = serverUrl(server);
    const { path, size, mtimeMs } = await this.file(input);
    if (size > MAX_COPY)
      throw new Error("Files over 100 MB can only be downloaded on the same network.");
    const file = await this.openSame(path, size, mtimeMs);
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await file.readFile());
    } finally {
      await file.close();
    }
    const sealed = await encryptFile(bytes, { chunkSize: CHUNK });
    const secret = generateSecretKey();
    const copy: Copy = {
      hash: sealed.blobHash,
      server: to,
      secret: Buffer.from(secret).toString("hex"),
      at: Date.now(),
    };
    // Before it's sent: if Karm stops halfway, the copy is still deleted later.
    this.save([...this.copies, copy]);
    try {
      await uploadEncryptedFile(sealed, {
        signer: signerOf(secret),
        transport: this.transport,
        servers: [copy.server],
        authorizationContent: "Upload encrypted file",
        authorizationExpiresIn: 3600,
      });
    } catch (e) {
      const why = (e as { failures?: Array<{ error?: Error }> }).failures?.[0]?.error;
      if (saidNo(why)) this.forget(copy);
      else void this.remove(copy);
      throw notTaken(to, why);
    }
    return {
      ...{ id: copy.hash, key: sealed.encryptionKey, size: sealed.size },
      ...{ name: basename(path), chunkSize: sealed.chunkSize, server: copy.server },
    };
  }

  /** The device has the file, or gave up. */
  async done(id: string): Promise<void> {
    this.offers.delete(id);
    const viewed = this.views.get(id)?.secret;
    this.views.delete(id);
    const secret = viewed && Buffer.from(viewed).toString("hex");
    await Promise.all(
      this.copies.filter((c) => c.hash === id || c.secret === secret).map((c) => this.remove(c)),
    );
  }

  /**
   * `GET /files/<id>`: the encrypted file, or `/files/<id>/<n>`: a piece of one that's
   * being looked at. HEAD without a number says whether this is the right computer.
   */
  serve = (req: IncomingMessage, res: ServerResponse): boolean => {
    const [, id, piece] = /^\/files\/([0-9a-f]{64})(?:\/(\d{1,9}))?$/.exec(req.url ?? "") ?? [];
    if (!id) return false;
    // Any page may ask: without the address there's nothing to find, and without the key nothing to read.
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Private-Network", "true");
    res.setHeader("Cache-Control", "no-store");
    if (req.method === "OPTIONS") {
      res.writeHead(204, { "Access-Control-Allow-Methods": "GET, HEAD" }).end();
      return true;
    }
    const view = this.views.get(id);
    if (view && view.until >= Date.now()) {
      if (req.method === "HEAD" && piece === undefined) res.writeHead(200).end();
      else if (req.method === "GET" && piece !== undefined && +piece * PIECE < view.size)
        void this.sendPiece(id, view, +piece, res).catch((e: Error) => {
          this.opts.log?.(`a piece wasn't sent: ${e.message}`);
          // Gone: the file was changed, moved or deleted.
          if (!res.headersSent) res.writeHead(410).end();
          else res.destroy();
        });
      else res.writeHead(404).end();
      return true;
    }
    const offer = piece === undefined ? this.offers.get(id) : undefined;
    if ((req.method !== "GET" && req.method !== "HEAD") || !offer || offer.until < Date.now()) {
      res.writeHead(404).end();
      return true;
    }
    const length = offer.size + 16 * segmentCount(offer.size, CHUNK);
    const headers = { "Content-Type": "application/octet-stream", "Content-Length": length };
    if (req.method === "HEAD") {
      res.writeHead(200, headers).end();
      return true;
    }
    // Once only. A second time, a file changed in between would be encrypted with the
    // same key and nonces, which gives away what's in both.
    this.offers.delete(id);
    void this.send(offer, res, headers).catch((e: Error) => {
      this.opts.log?.(`a download stopped: ${e.message}`);
      if (res.headersSent) res.destroy();
      else res.writeHead(410).end();
    });
    return true;
  };

  /** It's in use: the hour starts again, and it's the last to make room for others. */
  private keep(id: string, view: View): void {
    view.until = Date.now() + VIEW_MS;
    this.views.delete(id);
    this.views.set(id, view);
  }

  private async sendPiece(id: string, view: View, n: number, res: ServerResponse) {
    this.keep(id, view);
    const sealed = await this.readPiece(view, n);
    res.writeHead(200, {
      "Content-Type": "application/octet-stream",
      "Content-Length": sealed.length,
    });
    res.end(sealed);
  }

  /** A piece, encrypted. */
  private async readPiece(view: View, n: number): Promise<Buffer> {
    const plain = Buffer.alloc(Math.min(PIECE, view.size - n * PIECE));
    const file = await this.openSame(view.path, view.size, view.mtimeMs);
    try {
      for (let got = 0; got < plain.length; ) {
        const { bytesRead } = await file.read(plain, got, plain.length - got, n * PIECE + got);
        if (!bytesRead) throw new Error("the file got shorter");
        got += bytesRead;
      }
      await same(file, view.size, view.mtimeMs);
    } finally {
      await file.close();
    }
    return sealPiece(plain, view.key, n);
  }

  private async send(offer: Offer, res: ServerResponse, headers: Record<string, string | number>) {
    const file = await this.openSame(offer.path, offer.size, offer.mtimeMs);
    try {
      res.writeHead(200, headers);
      const key = deriveBlobKey(offer.key);
      const total = segmentCount(offer.size, CHUNK);
      for (let i = 0; i < total; i++) {
        const at = i * CHUNK;
        const plain = new Uint8Array(Math.min(CHUNK, offer.size - at));
        for (let got = 0; got < plain.length; ) {
          const { bytesRead } = await file.read(plain, got, plain.length - got, at + got);
          if (!bytesRead) throw new Error("the file got shorter");
          got += bytesRead;
        }
        // Before the last piece: without that one the device throws the rest away.
        if (i === total - 1) await same(file, offer.size, offer.mtimeMs);
        const sealed = await encryptSegment(plain, key, i, i === total - 1);
        if (res.destroyed) throw new Error("the device left");
        if (!res.write(sealed))
          await new Promise<void>((go) => {
            const next = () => {
              res.off("drain", next);
              res.off("close", next);
              go();
            };
            res.on("drain", next);
            res.on("close", next);
          });
      }
      res.end();
    } finally {
      await file.close();
    }
  }

  private expand(path: string): string {
    if (path === "~") return this.home;
    return /^~[/\\]/.test(path) ? join(this.home, path.slice(2)) : path;
  }

  private short(path: string): string {
    if (path === this.home) return "~";
    return inside(this.home, path) ? `~/${relative(this.home, path).split(sep).join("/")}` : path;
  }

  /** What may be browsed right now, links followed. */
  private async rules(): Promise<Rules> {
    const real = (path: string) => realpath(path).catch(() => null);
    const home = (await real(this.home)) ?? this.home;
    const folders = await Promise.all(this.opts.folders().map((f) => real(this.expand(f.path))));
    const own = await Promise.all(
      (this.opts.private ?? []).map(async (p) => (await real(p)) ?? resolve(p)),
    );
    return { home, folders: folders.filter((f): f is string => !!f), own };
  }

  /** Where a path really leads, if that may be shown. */
  private async allowed(input: string, rules?: Rules): Promise<{ path: string }> {
    const { home, folders, own } = rules ?? (await this.rules());
    const no = new Error("Karm doesn't show that. It's hidden, private or outside your folders.");
    const asked = this.expand(input);
    if (!isAbsolute(asked)) throw new Error("Use the full path, or start it with ~/");
    const path = await realpath(asked).catch(() => {
      throw new Error("That isn't on this computer any more.");
    });
    if (own.some((o) => inside(o, path))) throw no;
    // A project's folder was chosen on purpose, even if it's hidden. Otherwise the name
    // it's asked for by counts too: a link called ".ssh" stays hidden.
    if (folders.includes(path)) return { path };
    if (path !== home && isPrivateName(basename(asked))) throw no;
    for (const root of [home, ...folders]) {
      if (!inside(root, path)) continue;
      const parts = relative(root, path).split(sep).filter(Boolean);
      // Agents keep their screenshots and recordings in a project's .karm.
      if (root !== home && parts.length > 1 && parts[0] === ".karm") parts.shift();
      if (parts.some(isPrivateName)) continue;
      if (root === home && PROGRAM_DATA.test(parts[0] ?? "")) continue;
      return { path };
    }
    throw no;
  }

  private async file(input: unknown) {
    if (typeof input !== "string" || !input) throw new Error("Which file?");
    const { path } = await this.allowed(input);
    const info = await stat(path);
    if (!info.isFile()) throw new Error("Only files can be downloaded, one at a time.");
    if (await isKeyFile(path))
      throw new Error("That looks like a private key, so Karm doesn't send it.");
    return { path, size: info.size, mtimeMs: info.mtimeMs };
  }

  /** Open the file that was checked: not a link put in its place, and not changed since. */
  private async openSame(path: string, size: number, mtimeMs: number): Promise<FileHandle> {
    if ((await this.allowed(path)).path !== path) throw new Error("The file was moved. Try again.");
    const file = await open(
      path,
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
    ).catch(() => {
      throw new Error("This computer doesn't let Karm read that file.");
    });
    try {
      await same(file, size, mtimeMs);
      return file;
    } catch (e) {
      await file.close();
      throw e;
    }
  }

  private save(copies: Copy[]): void {
    this.copies = copies;
    const file = this.opts.copiesFile;
    if (!file) return;
    try {
      writeFileSync(`${file}.tmp`, JSON.stringify(copies), { mode: 0o600 });
      renameSync(`${file}.tmp`, file);
    } catch (e) {
      this.opts.log?.(`can't remember copies to delete: ${(e as Error).message}`);
    }
  }

  private async sweep(): Promise<void> {
    await Promise.all(
      this.copies.filter((c) => c.at + COPY_MS < Date.now()).map((c) => this.remove(c)),
    );
  }

  /** Delete a copy from its server. If that fails it's tried again later. */
  private async remove(copy: Copy): Promise<void> {
    try {
      const authorization = await createBlossomAuthorization(
        signerOf(Uint8Array.from(Buffer.from(copy.secret, "hex"))),
        "delete",
        [copy.hash],
        "Delete encrypted file",
        300,
        () => Math.floor(Date.now() / 1000),
      );
      await this.transport.delete!({ server: copy.server, hash: copy.hash, authorization });
    } catch (e) {
      this.opts.log?.(`a copy on ${copy.server} isn't deleted yet: ${(e as Error).message}`);
      // Due from now on, whenever it was made.
      copy.at = Math.min(copy.at, Date.now() - COPY_MS - 1);
      if (Date.now() - copy.at < GIVE_UP_MS) return this.save(this.copies);
    }
    this.forget(copy);
  }

  private forget(copy: Copy): void {
    this.save(this.copies.filter((c) => c !== copy));
  }
}

/**
 * `salt (32) | AES-256-GCM ciphertext | tag (16)`. Every piece sent gets its own key, made
 * from a new salt and its number: the same piece can be sent again, also if the file
 * changed unnoticed, and can't be passed off as another one. The app opens it in viewFile.ts.
 */
function sealPiece(plain: Buffer, key: Buffer, n: number): Buffer {
  const salt = randomBytes(32);
  const own = Buffer.from(hkdfSync("sha256", key, salt, `karm-file-piece:${n}`, 32));
  // A key is used once, so the nonce can be fixed.
  const cipher = createCipheriv("aes-256-gcm", own, Buffer.alloc(12));
  return Buffer.concat([salt, cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
}

async function same(file: FileHandle, size: number, mtimeMs: number): Promise<void> {
  const now = await file.stat();
  if (!now.isFile() || now.size !== size || now.mtimeMs !== mtimeMs)
    throw new Error("The file changed while it was being sent. Try again.");
}

/** The server refused it, so there's nothing there to delete. */
const saidNo = (e: unknown): boolean => {
  const status = (e as { status?: number } | undefined)?.status ?? 0;
  return status >= 400 && status < 500;
};

function serverUrl(server: unknown): string {
  if (typeof server !== "string" || !/^https:\/\/[^\s/]+/.test(server))
    throw new Error("Choose a storage server first.");
  return server.replace(/\/+$/, "");
}

const notTaken = (server: string, why?: Error) =>
  new Error(
    `${new URL(server).host} didn't take the file${why?.message ? ` (${why.message})` : ""}. Try another server.`,
  );

const signerOf = (secret: Uint8Array) => ({
  getPublicKey: async () => getPublicKey(secret),
  signEvent: async (event: EventTemplate) => finalizeEvent(event, secret),
});
