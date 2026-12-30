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

import { connected, relay } from "./computer";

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

async function setUp(reachable: boolean) {
  const home = mkdtempSync(join(tmpdir(), "karm-app-files-"));
  cleanups.push(() => rmSync(home, { recursive: true, force: true }));
  const film = randomBytes(1_500_000);
  mkdirSync(join(home, "Films"));
  writeFileSync(join(home, "Films/holiday.mp4"), film);

  const store = new Map<string, Uint8Array>();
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
      upload: async ({ bytes }: { bytes: Uint8Array }) =>
        void store.set(createHash("sha256").update(bytes).digest("hex"), bytes),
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
  return { app, npub: computer.npub, film, store };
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
