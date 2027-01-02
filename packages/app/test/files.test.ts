/** Downloading a file from the computer: directly, and by way of a server. */
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { BlossomTransport } from "@formstr/drive-sdk";
import { afterEach, expect, it, vi } from "vitest";

import { HomeFiles } from "../../home-node/src/homeFiles";
import { until } from "../../transport/test/localRelay";

import { connected, relay, state } from "./computer";

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const c of cleanups.splice(0).reverse()) c();
  vi.unstubAllGlobals();
});

async function serve(answer: (req: IncomingMessage, res: ServerResponse) => void) {
  const server = createServer((req, res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    answer(req, res);
  });
  await new Promise<void>((go) => server.listen(0, "127.0.0.1", go));
  cleanups.push(() => (server.closeAllConnections(), server.close()));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/** What the browser was given to save. */
function saved() {
  const blobs: Blob[] = [];
  // jsdom has neither.
  URL.createObjectURL = (b) => (blobs.push(b as Blob), "blob:x");
  URL.revokeObjectURL = () => {};
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  return blobs;
}
const read = (blob: Blob) =>
  new Promise<Buffer>((done) => {
    const r = new FileReader();
    r.onload = () => done(Buffer.from(r.result as ArrayBuffer));
    r.readAsArrayBuffer(blob);
  });

async function setUp(reachable: boolean, size = 1_500_000) {
  const home = mkdtempSync(join(tmpdir(), "karm-app-files-"));
  cleanups.push(() => rmSync(home, { recursive: true, force: true }));
  const film = randomBytes(size);
  mkdirSync(join(home, "Films"));
  writeFileSync(join(home, "Films/holiday.mp4"), film);

  const store = new Map<string, Uint8Array>();
  const uploads: string[] = [];
  const blossom = await serve((req, res) => {
    const blob = store.get(req.url!.slice(1));
    if (blob) res.end(Buffer.from(blob));
    else res.writeHead(404).end();
  });
  const there: { files?: HomeFiles } = {};
  const node = await serve(
    (req, res) => void (there.files!.serve(req, res) || res.writeHead(426).end()),
  );
  const files = (there.files = new HomeFiles({
    home,
    folders: () => [],
    addresses: () => [reachable ? node : "http://127.0.0.1:1"],
    transport: {
      upload: async ({ bytes, authorization }: { bytes: Uint8Array; authorization: string }) => {
        uploads.push(authorization);
        store.set(createHash("sha256").update(bytes).digest("hex"), bytes);
      },
      delete: async ({ hash }: { hash: string }) => void store.delete(hash),
    } as unknown as BlossomTransport,
  }));
  cleanups.push(() => files.close());
  // The app is told an https address; here that leads to the test's own server.
  const real = globalThis.fetch;
  vi.stubGlobal("fetch", ((url: string, init?: RequestInit) =>
    // Node doesn't take jsdom's signals.
    real(String(url).replace("https://b.example", blossom), {
      ...init,
      signal: undefined,
    })) as typeof fetch);
  const { computer } = await connected(undefined, files);
  const app = await import("../src/karm/homeFiles");
  const viewer = await import("../src/karm/viewFile");
  return { app, viewer, npub: computer.npub, film, store, uploads, files, home };
}

it("browses, and fetches a file straight from the computer", async () => {
  const { app, npub, film, store } = await setUp(true);
  const blobs = saved();
  expect((await app.listHomeFiles(npub)).entries).toMatchObject([{ name: "Films", folder: true }]);
  const { entries } = await app.listHomeFiles(npub, "~/Films");
  const progress: number[] = [];
  const before = relay.received.length;
  await app.downloadHomeFile(npub, entries[0].path, { onProgress: (n) => progress.push(n) });
  expect(Buffer.compare(await read(blobs[0]), film)).toBe(0);
  expect(progress.at(-1)).toBe(film.length);
  expect(store.size).toBe(0);
  // None of the file went over the relays.
  expect(relay.received.length - before).toBeLessThan(12);
}, 20_000);

it("asks before using a server, and leaves nothing on it", async () => {
  const { app, npub, film, store } = await setUp(false);
  const blobs = saved();
  await expect(app.downloadHomeFile(npub, "~/Films/holiday.mp4")).rejects.toThrow(app.NeedsCopy);
  expect(store.size).toBe(0);
  await app.downloadHomeFile(npub, "~/Films/holiday.mp4", { server: "https://b.example" });
  expect(Buffer.compare(await read(blobs[0]), film)).toBe(0);
  await until(() => store.size === 0);
}, 20_000);

it("saves nothing if the copy was tampered with", async () => {
  const { app, npub, store } = await setUp(false);
  const blobs = saved();
  const set = store.set.bind(store);
  store.set = (hash, bytes) => {
    const bad = bytes.slice();
    bad[700_000] ^= 1;
    return set(hash, bad);
  };
  await expect(
    app.downloadHomeFile(npub, "~/Films/holiday.mp4", { server: "https://b.example" }),
  ).rejects.toThrow(/Nothing was saved/);
  expect(blobs).toHaveLength(0);
}, 20_000);

it("reads any part of a video straight from the computer, also after Karm restarted there", async () => {
  const { viewer, npub, film, files } = await setUp(true);
  const before = relay.received.length;
  const file = await viewer.openHomeFile(npub, "~/Films/holiday.mp4", "video/mp4");
  const part = async (from: number, to: number) =>
    Buffer.compare(Buffer.from(await file.source.read(from, to)), film.subarray(from, to + 1));
  expect(await part(1_400_000, film.length - 1)).toBe(0);
  expect(relay.received.length - before).toBeLessThan(12);
  (files as unknown as { views: Map<string, unknown> }).views.clear();
  expect(await part(1_048_000, 1_049_000)).toBe(0);
  expect(await part(0, film.length - 1)).toBe(0);
  file.close();
  await expect(file.source.read(0, 1)).rejects.toThrow("Closed");
  await until(() => (files as unknown as { views: Map<string, unknown> }).views.size === 0);
}, 20_000);

it("never mixes in a file that changed", async () => {
  const { viewer, npub, film, files, home } = await setUp(true);
  const file = await viewer.openHomeFile(npub, "~/Films/holiday.mp4", "video/mp4");
  await file.source.read(0, 10);
  writeFileSync(join(home, "Films/holiday.mp4"), Buffer.concat([film, film]));
  await expect(file.source.read(1_400_000, 1_400_010)).rejects.toThrow(/changed/);
  (files as unknown as { views: Map<string, unknown> }).views.clear();
  await expect(file.source.read(1_400_000, 1_400_010)).rejects.toThrow(/changed/);
  await expect(file.source.read(1_400_000, 1_400_010)).rejects.toThrow(/changed/);
  expect(file.trouble()).toBeInstanceOf(viewer.FileChanged);
  file.close();
}, 20_000);

it("says so when the computer isn't nearby, and sends nothing anywhere", async () => {
  const { viewer, npub, store } = await setUp(false);
  await expect(
    viewer.viewHomeFile(npub, "~/Films/holiday.mp4", { kind: "video", type: "video/mp4" }),
  ).rejects.toThrow(viewer.NotNearby);
  expect(store.size).toBe(0);
}, 20_000);

it("plays from afar by way of a server, staying a little ahead, and leaves nothing on it", async () => {
  const { viewer, npub, film, store, uploads, files } = await setUp(false, 12_000_000);
  const before = relay.received.length;
  const server = "https://b.example";
  const file = await viewer.openHomeFile(npub, "~/Films/holiday.mp4", "video/mp4", server);
  const M = file.source.atOnce!;
  const part = async (n: number) =>
    Buffer.compare(
      Buffer.from(await file.source.read(n * M, Math.min((n + 1) * M, film.length) - 1)),
      film.subarray(n * M, (n + 1) * M),
    );
  // A look at the start and the end, as players do, fetches just that.
  expect(await part(0)).toBe(0);
  expect(await part(11)).toBe(0);
  expect(uploads).toHaveLength(2);
  for (let n = 0; n < 6; n++) expect(await part(n)).toBe(0);
  await until(() => uploads.length >= 8);
  expect(uploads.length).toBeLessThan(12);
  expect(new Set(uploads).size).toBeLessThan(uploads.length); // signed together
  // The computer forgot it: goes on by itself.
  (files as unknown as { views: Map<string, unknown> }).views.clear();
  for (let n = 6; n < 12; n++) expect(await part(n)).toBe(0);
  expect(relay.received.length - before).toBeLessThan(60);
  const left = [...store.keys()].length;
  file.close();
  await until(() => store.size < left);
}, 20_000);

it("says it's the server when that doesn't work", async () => {
  const { viewer, npub, store } = await setUp(false);
  store.set = () => store; // takes it, and loses it
  const media = { kind: "image", type: "image/png" } as const;
  await expect(
    viewer.viewHomeFile(npub, "~/Films/holiday.mp4", media, "https://b.example"),
  ).rejects.toThrow(viewer.ServerTrouble);
}, 20_000);

it("doesn't go on by way of a server with a file that changed", async () => {
  const { viewer, npub, home } = await setUp(false, 12_000_000);
  const server = "https://b.example";
  const file = await viewer.openHomeFile(npub, "~/Films/holiday.mp4", "video/mp4", server);
  const M = file.source.atOnce!;
  await file.source.read(0, M - 1);
  writeFileSync(join(home, "Films/holiday.mp4"), randomBytes(12_000_000));
  await expect(file.source.read(5 * M, 6 * M - 1)).rejects.toThrow(viewer.FileChanged);
  await file.source.read(0, M - 1); // still here from before
  expect(file.trouble()).toBeInstanceOf(viewer.FileChanged);
  file.close();
}, 20_000);

it("shows small files an agent named, and not a big one by itself", async () => {
  const { viewer, npub, home, film, store } = await setUp(true, 3_000_000);
  const cat = randomBytes(300_000);
  writeFileSync(join(home, "Films/cat.png"), cat);
  const text = "Done.\nSee ~/Films/cat.png and ~/Films/holiday.mp4\nBye";
  const lines = viewer.linesWithMedia(text);
  expect(lines).not.toContain("Done");
  const files = await viewer.findNamed(npub, state().sessionId!, lines);
  expect(files).toMatchObject([
    { name: "cat.png", size: cat.length },
    { name: "holiday.mp4", size: film.length },
  ]);
  const blob = await viewer.smallFile(npub, files[0], "image/png");
  expect(Buffer.compare(await read(blob), cat)).toBe(0);
  expect(viewer.smallFile(npub, files[0], "image/png")).toBe(
    viewer.smallFile(npub, files[0], "image/png"),
  );
  await expect(viewer.smallFile(npub, files[1], "video/mp4")).rejects.toThrow();
  expect(store.size).toBe(0);
}, 20_000);

it("finds every kind of file the app can show", async () => {
  const { viewer, npub, home } = await setUp(true);
  for (const ending of Object.keys(viewer.TYPES)) {
    writeFileSync(join(home, `one.${ending}`), "x");
    const files = await viewer.findNamed(npub, state().sessionId!, `See ~/one.${ending}`);
    expect(files.map((f) => f.name)).toEqual([`one.${ending}`]);
  }
}, 20_000);

it("sends nothing by itself through a server you didn't agree to", async () => {
  const { viewer, npub, home, uploads } = await setUp(false);
  writeFileSync(join(home, "cat.png"), "cat");
  const file = { name: "cat.png", path: "~/cat.png", folder: false, size: 3, changedAt: 1 };
  await expect(viewer.smallFile(npub, file, "image/png")).rejects.toThrow(viewer.NotNearby);
  expect(uploads).toHaveLength(0);
  viewer.rememberViewServer(npub, "https://b.example");
  expect((await viewer.smallFile(npub, file, "image/png")).size).toBe(3);
  expect(uploads).toHaveLength(1);
}, 20_000);
