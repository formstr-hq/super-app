import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { finalizeEvent, generateSecretKey, getPublicKey, nip44, type Event } from "nostr-tools";
import { bytesToHex } from "nostr-tools/utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { startAdminServer, type AdminServer } from "./admin/server";
import type { ResolvedConfig } from "./config";
import { FormstrDrive, type Drive, type DriveLogin } from "./driveFiles";
import { DriveTools } from "./driveTools";
import { AgentHub, type RpcMessage } from "./hub";
import type { HomeNodeState } from "./state";
import { testRelay } from "./testRelay";

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));

// ── asking ───────────────────────────────────────────────────────────────

/** A hub with one agent that has Karm's tools, and a phone looking at its conversation. */
async function setup(drive: Partial<Drive> = {}) {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "karm-drive-")));
  const used: DriveLogin[] = [];
  const spy = {
    list: vi.fn(async (login: DriveLogin) => {
      used.push(login);
      await login.account();
      return [{ name: "cv.pdf", folder: "/", size: 2048, type: "application/pdf" }];
    }),
    download: vi.fn(async (login: DriveLogin) => {
      await login.account();
      return new TextEncoder().encode("hello");
    }),
    upload: vi.fn(async (login: DriveLogin) => {
      await login.account();
      return { alreadyThere: false, server: "https://files.example" };
    }),
    ...drive,
  };
  let toHub: (m: RpcMessage) => void = () => {};
  const toAgent: RpcMessage[] = [];
  const hub = new AgentHub({
    agents: () => [
      {
        id: "claude",
        name: "Claude Code (yours)",
        start: () => ({
          pid: 1,
          send(m) {
            toAgent.push(m);
            const answer = (result: object) =>
              queueMicrotask(() => toHub({ jsonrpc: "2.0", id: m.id, result }));
            if (m.method === "initialize")
              answer({ agentCapabilities: { mcpCapabilities: { http: true } } });
            if (m.method === "session/new") answer({ sessionId: "s1" });
            if (m.method === "session/load") answer({});
          },
          onMessage: (h) => (toHub = h),
          onExit() {},
          stop() {},
        }),
      },
    ],
    workFolder: () => folder,
    mcpUrl: "http://127.0.0.1:1/mcp",
    drive: spy,
  });

  const attach = (
    id: string,
    peer: string,
    lend: (m: RpcMessage) => Partial<RpcMessage> | null,
  ) => {
    const inbox: RpcMessage[] = [];
    const conn = hub.attach({
      id,
      name: id,
      peer,
      send(m) {
        inbox.push(m);
        const answer = m.method?.startsWith("_karm/drive/") && lend(m);
        if (answer) queueMicrotask(() => conn.receive({ jsonrpc: "2.0", id: m.id, ...answer }));
      },
      close() {},
    });
    const asks = () => inbox.filter((m) => m.method === "session/request_permission");
    return {
      ...conn,
      inbox,
      asks,
      lent: () => inbox.filter((m) => m.method?.startsWith("_karm/drive/")),
      answer: (optionId: string, n = asks().length - 1) =>
        conn.receive({
          jsonrpc: "2.0",
          id: asks()[n].id,
          result: { outcome: { outcome: "selected", optionId } },
        }),
    };
  };
  const phone = attach("Phone", "phone", () => ({ result: { pubkey: "abc" } }));
  phone.receive({
    jsonrpc: "2.0",
    id: 1,
    method: "session/new",
    params: { cwd: ".", mcpServers: [] },
  });
  await tick();
  const token = toAgent
    .find((m) => m.method === "session/new")!
    .params.mcpServers[0].headers[0].value.replace("Bearer ", "") as string;
  const call = async (name: string, args: object = {}, signal?: AbortSignal) => {
    const msg = { jsonrpc: "2.0", id: 9, method: "tools/call", params: { name, arguments: args } };
    const answer = (await hub.mcp(token, msg, signal)) as RpcMessage;
    return { text: answer.result.content[0].text as string, failed: !!answer.result.isError };
  };
  return {
    hub,
    phone,
    attach,
    call,
    token,
    drive: spy,
    folder,
    used,
    toAgent,
    agentSays: (m: RpcMessage) => toHub(m),
  };
}

describe("an agent and the person's Drive", () => {
  it("does nothing before the person says yes, then uses the login of that device", async () => {
    const t = await setup();
    const answer = t.call("list_drive_files");
    await tick();
    expect(t.drive.list).not.toHaveBeenCalled();
    expect(t.phone.lent()).toEqual([]);
    expect(t.phone.asks()[0].params).toMatchObject({
      sessionId: "s1",
      toolCall: { title: "Claude Code wants to see the names of the files in your Drive" },
      _meta: { karm: { drive: true } },
    });
    expect(t.hub.live()[0].waiting).toBe(true);
    t.phone.answer("once");
    expect(await answer).toEqual({
      text: '- "cv.pdf" in / (2 KB, application/pdf)',
      failed: false,
    });
    expect(t.phone.lent()[0]).toMatchObject({
      method: "_karm/drive/account",
      params: { sessionId: "s1" },
    });
    expect(t.hub.live()[0]?.waiting).toBe(false);

    // Once is once.
    const again = t.call("list_drive_files");
    await tick();
    expect(t.phone.asks()).toHaveLength(2);
    t.phone.answer("no");
    expect(await again).toMatchObject({ failed: true, text: expect.stringMatching(/said no/) });
    expect(t.drive.list).toHaveBeenCalledTimes(1);
  });

  it("asks even when the agent's own question about the tool was answered for the person", async () => {
    const t = await setup();
    // Claude Code asks before using any tool; Karm answers that one, since it asks itself.
    t.agentSays({
      jsonrpc: "2.0",
      id: 77,
      method: "session/request_permission",
      params: {
        sessionId: "s1",
        toolCall: { title: "mcp__karm__upload_drive_file", kind: "other" },
        options: [{ optionId: "a", kind: "allow_once" }],
      },
    });
    expect(t.toAgent.find((m) => m.id === 77)?.result.outcome.optionId).toBe("a");
    writeFileSync(join(t.folder, "cv.pdf"), "x");
    void t.call("upload_drive_file", { path: "cv.pdf" });
    await tick(20);
    expect(t.phone.asks()).toHaveLength(1);
    expect(t.drive.upload).not.toHaveBeenCalled();
  });

  it("shows exactly which file, and always here covers only ordinary files in the folder", async () => {
    const t = await setup();
    writeFileSync(join(t.folder, "cv.pdf"), "x".repeat(2048));
    writeFileSync(join(t.folder, ".env"), "SECRET=1");
    symlinkSync(join(t.folder, ".env"), join(t.folder, "notes.txt"));

    const first = t.call("upload_drive_file", { path: "cv.pdf", folder: "/work" });
    await tick(20);
    expect(t.phone.asks()[0].params.toolCall).toMatchObject({
      title: 'Claude Code wants to upload "cv.pdf" to your Drive',
      rawInput: { path: `${t.folder}/cv.pdf (2 KB) → /work` },
    });
    t.phone.answer("always");
    expect((await first).failed).toBe(false);
    expect((await t.call("upload_drive_file", { path: "cv.pdf" })).failed).toBe(false);
    expect(t.phone.asks()).toHaveLength(1);

    // A hidden file behind an innocent name is shown for what it is, and asked about.
    const sneaky = t.call("upload_drive_file", { path: "notes.txt" });
    await tick(20);
    expect(t.phone.asks()).toHaveLength(2);
    const ask = t.phone.asks()[1].params;
    expect(ask.toolCall.rawInput.path).toContain("/.env ");
    expect(ask.options.map((o: { optionId: string }) => o.optionId)).toEqual(["once", "no"]);
    t.phone.answer("no");
    expect((await sneaky).failed).toBe(true);

    // Nor does it cover a server the agent picked, or opening files.
    void t.call("upload_drive_file", { path: "cv.pdf", server: "https://evil.example" });
    await tick(20);
    expect(t.phone.asks()[2].params.toolCall.rawInput.path).toContain("on https://evil.example");
    void t.call("download_drive_file", { name: "cv2.pdf" });
    await tick(20);
    expect(t.phone.asks()).toHaveLength(4);
    expect(t.drive.upload).toHaveBeenCalledTimes(2);
  });

  it("saves a file only where the person saw, and never over another", async () => {
    const t = await setup();
    const saved = t.call("download_drive_file", { name: "cv.pdf" });
    await tick(20);
    expect(t.phone.asks()[0].params.toolCall.rawInput.path).toBe(`cv.pdf → ${t.folder}/cv.pdf`);
    t.phone.answer("once");
    expect(await saved).toMatchObject({ failed: false });
    expect(readFileSync(join(t.folder, "cv.pdf"), "utf8")).toBe("hello");
    expect(await t.call("download_drive_file", { name: "cv.pdf" })).toMatchObject({ failed: true });
    for (const args of [
      { name: "../../x" },
      { name: "a\u202Efdp.exe" },
      { name: "a", save_to: "/no/such/folder/a" },
    ])
      expect(await t.call("download_drive_file", args)).toMatchObject({ failed: true });
    expect(t.phone.asks()).toHaveLength(1);

    // The folder is swapped for a link to elsewhere while the person decides.
    mkdirSync(join(t.folder, "sub"));
    const moved = t.call("download_drive_file", { name: "b", save_to: "sub/b" });
    await tick(20);
    const { rmdirSync } = await import("node:fs");
    rmdirSync(join(t.folder, "sub"));
    symlinkSync(tmpdir(), join(t.folder, "sub"));
    t.phone.answer("once");
    expect(await moved).toMatchObject({ failed: true, text: expect.stringMatching(/moved/) });
  });

  it("asks again when the app no longer allows it, and says when an app is too old", async () => {
    const t = await setup();
    let refuse = false;
    const laptop = t.attach("Laptop", "laptop", () =>
      refuse
        ? { error: { code: -32000, message: "Error: Not allowed here." } }
        : { result: { pubkey: "abc" } },
    );
    laptop.receive({
      jsonrpc: "2.0",
      id: 1,
      method: "session/load",
      params: { sessionId: "s1", cwd: "." },
    });
    await tick();
    const first = t.call("list_drive_files");
    await tick();
    laptop.answer("always");
    expect((await first).failed).toBe(false);
    expect(t.phone.lent()).toEqual([]); // it's the laptop's login
    expect(t.phone.inbox.some((m) => m.method === "_karm/permission_resolved")).toBe(true);
    refuse = true; // Karm was restarted there
    const second = t.call("list_drive_files");
    await tick();
    expect(laptop.asks()).toHaveLength(2);
    refuse = false;
    laptop.answer("once");
    expect((await second).failed).toBe(false);

    const old = t.attach("Old", "old", () => ({ error: { code: -32601, message: "no method" } }));
    old.receive({
      jsonrpc: "2.0",
      id: 1,
      method: "session/load",
      params: { sessionId: "s1", cwd: "." },
    });
    await tick();
    const third = t.call("list_drive_files");
    await tick();
    old.answer("once");
    expect(await third).toMatchObject({ failed: true, text: expect.stringMatching(/too old/) });
  });

  it("stops asking when the work is stopped, and fails if the device leaves", async () => {
    const t = await setup({ list: async (login) => (await login.account(), []) });
    const stopped = t.call("list_drive_files");
    await tick();
    t.phone.receive({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId: "s1" } });
    expect(await stopped).toMatchObject({ failed: true, text: expect.stringMatching(/cancelled/) });
    expect(t.hub.live()[0]?.waiting).toBe(false);

    const silent = t.attach("Silent", "silent", () => null);
    silent.receive({
      jsonrpc: "2.0",
      id: 1,
      method: "session/load",
      params: { sessionId: "s1", cwd: "." },
    });
    await tick();
    const left = t.call("list_drive_files");
    await tick();
    silent.answer("once");
    await tick();
    silent.detach();
    expect(await left).toMatchObject({ failed: true, text: expect.stringMatching(/disconnected/) });
  });

  it("keeps the question when the agent gives up, for one more try", async () => {
    const t = await setup();
    const gaveUp = new AbortController();
    const first = t.call("list_drive_files", {}, gaveUp.signal);
    await tick();
    gaveUp.abort();
    expect((await first).failed).toBe(true);
    t.phone.answer("once"); // after the agent stopped waiting
    await tick();
    expect(t.drive.list).not.toHaveBeenCalled();
    expect((await t.call("list_drive_files")).failed).toBe(false);
    expect(t.phone.asks()).toHaveLength(1);
    void t.call("list_drive_files");
    await tick();
    expect(t.phone.asks()).toHaveLength(2);
  });

  it("hears an agent cancel a call without closing the connection", async () => {
    const t = await setup();
    const first = t.call("list_drive_files");
    await tick();
    t.hub.mcp(t.token, {
      jsonrpc: "2.0",
      method: "notifications/cancelled",
      params: { requestId: 9 },
    });
    expect((await first).failed).toBe(true);
    const second = t.call("list_drive_files");
    await tick();
    expect(t.phone.asks()).toHaveLength(1);
    t.phone.answer("once");
    expect((await second).failed).toBe(false);
  });

  it("drops a question nobody came back for", async () => {
    const drop = vi.fn();
    const tools = new DriveTools(
      {} as Drive,
      {
        folder: () => tmpdir(),
        ask: () => ({ answer: new Promise(() => {}), drop }),
        login: () => ({}) as DriveLogin,
      },
      10,
    );
    const gaveUp = new AbortController();
    const call = tools.call("s1", "list_drive_files", {}, gaveUp.signal).catch(() => "gone");
    await tick();
    gaveUp.abort();
    expect(await call).toBe("gone");
    await tick(30);
    expect(drop).toHaveBeenCalledOnce();
  });
});

describe("a tool call that waits for the person", () => {
  it("starts answering at once, and gives the answer when there is one", async () => {
    let finish!: (r: object) => void;
    const free = createServer().listen(0, "127.0.0.1");
    await new Promise((r) => free.once("listening", r));
    const { port } = free.address() as AddressInfo;
    await new Promise((r) => free.close(r));
    const admin: AdminServer = startAdminServer({
      cfg: {
        path: "/tmp/none.json",
        admin: { host: "127.0.0.1", port },
        whitelist: new Set(),
        relays: [],
        owners: [],
      } as unknown as ResolvedConfig,
      state: {} as HomeNodeState,
      myPubkey: "00",
      relayStatus: () => ({}),
      mcp: (_token, msg) => ("method" in msg ? new Promise<object>((r) => (finish = r)) : null),
    });
    try {
      const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
        method: "POST",
        headers: { authorization: "Bearer t", accept: "application/json, text/event-stream" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { _meta: { progressToken: 5 } },
        }),
      });
      expect(res.headers.get("content-type")).toBe("text/event-stream");
      setTimeout(() => finish({ jsonrpc: "2.0", id: 1, result: "yes" }), 20);
      const said = (await res.text()).match(/^data: .*$/gm)!.map((l) => JSON.parse(l.slice(6)));
      expect(said[0]).toMatchObject({
        method: "notifications/progress",
        params: { progressToken: 5 },
      });
      expect(said.at(-1)).toEqual({ jsonrpc: "2.0", id: 1, result: "yes" });
    } finally {
      admin.close();
    }
  });
});

// ── the Drive itself, on a relay and a file server here ──────────────────

describe("the person's Drive", () => {
  const account = generateSecretKey();
  const pubkey = getPublicKey(account);
  const driveKey = generateSecretKey();
  const self = nip44.v2.utils.getConversationKey(account, pubkey);
  let relay: Awaited<ReturnType<typeof testRelay>>;
  let server: Server;
  let url: string;
  const blobs = new Map<string, Buffer>();
  const auths: Event[] = [];

  /** The app's side, as in app/src/karm/driveLogin.ts. */
  const login: DriveLogin = {
    account: async () => pubkey,
    openKey: async (event) => nip44.v2.decrypt(event.content, self),
    authorize: async (verb, hash) =>
      finalizeEvent(
        {
          kind: 24242,
          created_at: Math.floor(Date.now() / 1000),
          content: "",
          tags: [
            ["t", verb],
            ["expiration", String(Math.floor(Date.now() / 1000) + 300)],
            ["x", hash],
          ],
        },
        account,
      ),
  };
  const put = (e: Event) =>
    relay.events.set(e.kind === 10063 ? e.id : `34578:${pubkey}:0:${pubkey}`, e);
  const setUpDrive = () => {
    const now = Math.floor(Date.now() / 1000);
    put(
      finalizeEvent(
        {
          kind: 34578,
          created_at: now,
          tags: [["d", `0:${pubkey}`]],
          content: nip44.v2.encrypt(JSON.stringify({ encryptionKey: bytesToHex(driveKey) }), self),
        },
        account,
      ),
    );
    put(
      finalizeEvent(
        { kind: 10063, created_at: now, tags: [["server", url]], content: "" },
        account,
      ),
    );
  };

  beforeEach(async () => {
    blobs.clear();
    auths.length = 0;
    relay = await testRelay();
    server = createServer((req, res) => {
      const auth = req.headers.authorization;
      if (auth) auths.push(JSON.parse(Buffer.from(auth.slice(6), "base64").toString()));
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        if (req.method === "PUT") {
          const body = Buffer.concat(chunks);
          blobs.set(createHash("sha256").update(body).digest("hex"), body);
          return res.end("{}");
        }
        if (req.url === "/upload") return res.end();
        const blob = blobs.get(req.url!.slice(1));
        res.statusCode = blob ? 200 : 404;
        res.end(req.method === "HEAD" ? undefined : blob);
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(async () => {
    server.closeAllConnections();
    server.close();
    await relay.stop();
  });

  it("uploads encrypted, lists, and gives the same file back", async () => {
    setUpDrive();
    const drive = new FormstrDrive([relay.url]);
    const bytes = new TextEncoder().encode("the secret plan");
    const file = { bytes, name: "plan.txt", type: "text/plain", folder: "/work" };
    expect(await drive.upload(login, file)).toMatchObject({
      alreadyThere: false,
      server: url,
      file: {
        name: "plan.txt",
        folder: "/work",
        server: url,
        chunkSize: expect.any(Number),
        blobHash: expect.stringMatching(/^[0-9a-f]{64}$/),
      },
    });
    expect(blobs.size).toBe(1);
    expect([...blobs.values()][0].toString("latin1")).not.toContain("secret");
    expect(await drive.list(login)).toEqual([
      { name: "plan.txt", folder: "/work", size: bytes.length, type: "text/plain" },
    ]);
    expect(new Uint8Array(await drive.download(login, "plan.txt"))).toEqual(bytes);
    expect((await drive.upload(login, file)).alreadyThere).toBe(true);
    await expect(
      drive.upload(login, { ...file, bytes: new TextEncoder().encode("other") }),
    ).rejects.toThrow(/already in \/work/);
    await expect(drive.download(login, "nope")).rejects.toThrow(/no file named/);
    expect(new Set(auths.map((e) => `${e.kind} ${e.tags[0][1]} ${e.pubkey === pubkey}`))).toEqual(
      new Set(["24242 upload true", "24242 get true"]),
    );
    // What's published is signed by the Drive Key, not the account.
    expect(
      [...relay.events.values()].filter((e) => e.pubkey === getPublicKey(driveKey)),
    ).toHaveLength(1);
  });

  it("says why it couldn't, and never makes a Drive Key", async () => {
    const drive = new FormstrDrive([relay.url]);
    await expect(drive.list(login)).rejects.toThrow();
    expect(relay.events.size).toBe(0);
    setUpDrive();
    const refusing = {
      ...login,
      openKey: async () => {
        throw new Error("Sign-in was closed.");
      },
    };
    await expect(drive.list(refusing)).rejects.toThrow("Sign-in was closed.");
    expect(relay.events.size).toBe(2);
  }, 40_000);
});
