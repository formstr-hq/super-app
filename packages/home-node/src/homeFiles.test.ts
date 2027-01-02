import { createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  createFetchBlossomTransport,
  downloadFileStream,
  type BlobFile,
  type BlossomTransport,
} from "@formstr/drive-sdk";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { HomeFiles, type HomeFilesOptions } from "./homeFiles.js";

let dir: string;
let home: string;
let server: Server;
let files: HomeFiles;
const make = (opts: Partial<HomeFilesOptions> = {}) => {
  files?.close();
  files = new HomeFiles({
    home,
    folders: () => [{ name: "Site", path: join(dir, ".sites/shop") }],
    addresses: () => [`http://127.0.0.1:${(server.address() as AddressInfo).port}`],
    private: [join(home, "karm-data")],
    ...opts,
  });
  return files;
};

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "karm-files-"));
  home = join(dir, "home");
  for (const d of [
    "home/Photos",
    "home/.ssh",
    "home/karm-data",
    "home/Library",
    ".sites/shop",
    "other",
  ])
    mkdirSync(join(dir, d), { recursive: true });
  for (const f of [
    "home/cv.pdf",
    "home/.ssh/config",
    "home/id_ed25519",
    "home/.env",
    "home/insecure.txt",
  ])
    writeFileSync(join(dir, f), "x");
  for (const f of [
    "home/karm-data/a.txt",
    "home/Library/a.txt",
    "other/a.txt",
    ".sites/shop/index.html",
  ])
    writeFileSync(join(dir, f), "x");
  server = createServer((req, res) => void (files.serve(req, res) || res.writeHead(426).end()));
  await new Promise<void>((go) => server.listen(0, "127.0.0.1", go));
  make();
});
afterEach(() => {
  files.close();
  server.closeAllConnections();
  server.close();
  rmSync(dir, { recursive: true, force: true });
});

type Offer = Awaited<ReturnType<HomeFiles["offer"]>>;
async function fetchOffer(o: Offer, change?: () => void): Promise<Buffer> {
  const parts: Uint8Array[] = [];
  const res = await fetch(`${o.addresses[0]}/files/${o.id}`);
  if (!res.ok) throw new Error(String(res.status));
  change?.();
  const body = new Uint8Array(await res.arrayBuffer());
  const file: BlobFile = {
    ...{ size: o.size, chunkSize: o.chunkSize, encryptionKey: o.key, blobHash: o.id },
    ...{ servers: ["https://x"], type: "application/octet-stream" },
  };
  let sent = false;
  const transport = {
    downloadStream: async () => ({
      read: async () =>
        sent ? { done: true, value: undefined } : ((sent = true), { done: false, value: body }),
      cancel: async () => {},
      releaseLock() {},
    }),
  } as unknown as BlossomTransport;
  for await (const p of downloadFileStream(file, { transport })) parts.push(p);
  return Buffer.concat(parts);
}

it("shows ordinary files, and says how many it leaves out", async () => {
  const home = await files.list(undefined);
  expect(home.entries.map((e) => e.name)).toEqual(["Photos", "cv.pdf", "insecure.txt"]);
  expect(home).toMatchObject({ path: "~", parent: null, hidden: 5 });
  expect(await files.list("~/Photos")).toMatchObject({
    path: "~/Photos",
    parent: "~",
    entries: [],
  });
  // A project's folder was chosen, so it's there even inside a hidden one.
  const shop = await files.list(join(dir, ".sites/shop"));
  expect(shop.entries.map((e) => e.name)).toEqual(["index.html"]);
  expect(shop.parent).toBeNull();
});

it("refuses hidden, private and outside paths, also through links", async () => {
  symlinkSync(join(home, ".ssh"), join(home, "Photos/keys"));
  symlinkSync(join(dir, "other"), join(home, "Photos/other"));
  symlinkSync(join(home, "cv.pdf"), join(home, "Photos/cv"));
  expect(await files.list("~/Photos")).toMatchObject({ entries: [{ name: "cv" }], hidden: 2 });
  for (const path of [
    ...["~/.ssh", "~/.ssh/config", "~/Photos/keys/config", "~/Photos/../.env", "~/id_ed25519"],
    ...["~/karm-data/a.txt", "~/Library/a.txt", "~/Photos/other/a.txt", join(dir, "other"), "/etc"],
  ]) {
    await expect(files.list(path), path).rejects.toThrow(/doesn't show/);
    await expect(files.offer(path), path).rejects.toThrow(/doesn't show/);
    await expect(files.copy(path, "https://b.example"), path).rejects.toThrow(/doesn't show/);
  }
  await expect(files.offer("~/Photos")).rejects.toThrow(/Only files/);
});

it("doesn't send private keys, but does send Keynote presentations", async () => {
  writeFileSync(join(home, "server.key"), "-----BEGIN PRIVATE KEY-----");
  writeFileSync(join(home, "talk.key"), "PK\x03\x04rest");
  await expect(files.offer("~/server.key")).rejects.toThrow(/private key/);
  expect((await files.offer("~/talk.key")).name).toBe("talk.key");
});

it.each([0, 1, 256 * 1024, 3_000_001])("sends %i bytes whole, encrypted, and once", async (n) => {
  const bytes = randomBytes(n);
  writeFileSync(join(home, "film.mp4"), bytes);
  const offer = await files.offer("~/film.mp4");
  const url = `${offer.addresses[0]}/files/${offer.id}`;
  expect((await fetch(url, { method: "HEAD" })).status).toBe(200);
  expect(Buffer.compare(await fetchOffer(offer), bytes)).toBe(0);
  expect((await fetch(url)).status).toBe(404);
});

it("doesn't send a file that changed, before or while it's sent", async () => {
  const path = join(home, "log.txt");
  writeFileSync(path, "one");
  const offer = await files.offer("~/log.txt");
  appendFileSync(path, "two");
  await expect(fetchOffer(offer)).rejects.toThrow("410");
  writeFileSync(path, randomBytes(60_000_000));
  await expect(
    fetchOffer(await files.offer("~/log.txt"), () => appendFileSync(path, "x")),
  ).rejects.toThrow();
});

it("answers nothing without the right address", async () => {
  const offer = await files.offer("~/cv.pdf");
  const [base] = offer.addresses;
  expect((await fetch(`${base}/files/${"0".repeat(64)}`)).status).toBe(404);
  expect((await fetch(`${base}/files/../home/cv.pdf`)).status).toBe(426);
  await files.done(offer.id);
  expect((await fetch(`${base}/files/${offer.id}`)).status).toBe(404);
});

type View = Awaited<ReturnType<HomeFiles["view"]>>;
const pieceUrl = (v: View, n: number | string) => `${v.addresses[0]}/files/${v.id}/${n}`;
async function fetchPiece(v: View, n: number, as = n) {
  const res = await fetch(pieceUrl(v, n));
  if (!res.ok) throw new Error(String(res.status));
  const sealed = Buffer.from(await res.arrayBuffer());
  const key = hkdfSync(
    "sha256",
    Buffer.from(v.key, "hex"),
    sealed.subarray(0, 32),
    `karm-file-piece:${as}`,
    32,
  );
  const d = createDecipheriv("aes-256-gcm", Buffer.from(key), Buffer.alloc(12));
  d.setAuthTag(sealed.subarray(-16));
  return { sealed, plain: Buffer.concat([d.update(sealed.subarray(32, -16)), d.final()]) };
}

it("gives pieces of a file being looked at, in any order, again and again", async () => {
  const bytes = randomBytes(2_500_000);
  writeFileSync(join(home, "film.mp4"), bytes);
  const view = await files.view("~/film.mp4");
  const M = view.pieceSize;
  expect((await fetch(`${view.addresses[0]}/files/${view.id}`, { method: "HEAD" })).status).toBe(
    200,
  );
  const last = await fetchPiece(view, 2);
  expect(last.plain.equals(bytes.subarray(2 * M))).toBe(true);
  const once = await fetchPiece(view, 0);
  const twice = await fetchPiece(view, 0);
  expect(twice.plain.equals(bytes.subarray(0, M))).toBe(true);
  // Never the same key twice.
  expect(once.sealed.subarray(0, 32).equals(twice.sealed.subarray(0, 32))).toBe(false);
  await expect(fetchPiece(view, 1, 0)).rejects.toThrow(); // one can't pass for another
  for (const n of [3, 999999999, "x", "-1"])
    expect((await fetch(pieceUrl(view, n))).ok, String(n)).toBe(false);
  await files.done(view.id);
  await expect(fetchPiece(view, 0)).rejects.toThrow("404");
});

it("stops showing a file that changed, was replaced by a private one, or was left open", async () => {
  const path = join(home, "a.png");
  writeFileSync(path, "one");
  const view = await files.view("~/a.png");
  rmSync(path);
  symlinkSync(join(home, ".env"), path);
  await expect(fetchPiece(view, 0)).rejects.toThrow("410");
  await expect(files.view("~/.env")).rejects.toThrow(/doesn't show/);
  const pdf = await files.view("~/cv.pdf");
  appendFileSync(join(home, "cv.pdf"), "more");
  await expect(fetchPiece(pdf, 0)).rejects.toThrow("410");
  const left = await files.view("~/cv.pdf");
  const later = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 61 * 60_000);
  await expect(fetchPiece(left, 0)).rejects.toThrow("404");
  later.mockRestore();
});

function blossom() {
  const blobs = new Map<string, Uint8Array>();
  const by: string[] = [];
  const who = (a?: string) =>
    (JSON.parse(Buffer.from(a!.replace("Nostr ", ""), "base64").toString()) as { pubkey: string })
      .pubkey;
  const transport = {
    upload: vi.fn(async ({ bytes, authorization }) => {
      const { createHash } = await import("node:crypto");
      blobs.set(createHash("sha256").update(bytes).digest("hex"), bytes);
      by.push(who(authorization));
    }),
    delete: vi.fn(async ({ hash, authorization }) => {
      by.push(who(authorization));
      blobs.delete(hash);
    }),
  };
  return { blobs, by, transport: transport as unknown as BlossomTransport & typeof transport };
}

it("puts an encrypted copy on a server and deletes it when the device is done", async () => {
  const b = blossom();
  const copiesFile = join(dir, "copies.json");
  make({ transport: b.transport, copiesFile });
  writeFileSync(join(home, "cv.pdf"), "my whole career");
  const copy = await files.copy("~/cv.pdf", "https://b.example/");
  expect(copy).toMatchObject({ name: "cv.pdf", size: 15, server: "https://b.example" });
  expect(Buffer.from(b.blobs.get(copy.id)!).toString("latin1")).not.toContain("career");
  expect(readFileSync(copiesFile, "utf8")).not.toContain(copy.key);
  const second = await files.copy("~/cv.pdf", "https://b.example");
  expect(b.by[1]).not.toBe(b.by[0]); // a server can't tell they're the same person's
  await files.done(copy.id);
  expect([...b.blobs.keys()]).toEqual([second.id]);
  expect(b.by[2]).toBe(b.by[0]);
});

it("deletes forgotten copies after an hour, also if Karm was restarted", async () => {
  const b = blossom();
  const opts = { transport: b.transport, copiesFile: join(dir, "copies.json") };
  await make(opts).copy("~/cv.pdf", "https://b.example");
  make(opts);
  await new Promise((r) => setTimeout(r, 20));
  expect(b.blobs.size).toBe(1);
  const later = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 61 * 60_000);
  b.transport.delete.mockRejectedValueOnce(new Error("503"));
  make(opts);
  await vi.waitFor(() => expect(b.transport.delete).toHaveBeenCalledTimes(1));
  await new Promise((r) => setTimeout(r, 20));
  expect(b.blobs.size).toBe(1);
  make(opts); // the server is back
  await vi.waitFor(() => expect(b.blobs.size).toBe(0));
  later.mockRestore();
});

it("says why a server refused", async () => {
  const transport = createFetchBlossomTransport(
    (async () => new Response("not for you", { status: 403 })) as typeof fetch,
  );
  await expect(make({ transport }).copy("~/cv.pdf", "https://b.example")).rejects.toThrow(
    /b\.example didn't take the file/,
  );
  await expect(files.copy("~/cv.pdf", "http://192.168.0.1")).rejects.toThrow(/storage server/);
});
