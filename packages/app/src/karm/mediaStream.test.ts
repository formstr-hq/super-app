import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  readFileRange: vi.fn(),
  downloadFile: vi.fn(),
  downloadRange: vi.fn(),
}));

vi.mock("@formstr/drive-sdk", () => ({
  createFetchBlossomTransport: vi.fn(() => ({
    downloadRange: mocks.downloadRange,
    download: vi.fn(),
  })),
  readFileRange: mocks.readFileRange,
  downloadFile: mocks.downloadFile,
}));

import type { DriveFileRef } from "./boards";
import { clearMediaStreamCache, openDriveMedia } from "./mediaStream";

const drive: DriveFileRef = {
  id: "d1",
  name: "demo.mp4",
  size: 10,
  type: "video/mp4",
  folder: "/",
  uploadedAt: 1,
  server: "https://my.server",
  servers: ["https://my.server"],
  encryptionKey: "b".repeat(64),
  blobHash: "e".repeat(64),
  chunkSize: 4,
  unencryptedFileHash: "f".repeat(64),
};

const originalSW = Object.getOwnPropertyDescriptor(navigator, "serviceWorker");
const originalSecure = Object.getOwnPropertyDescriptor(window, "isSecureContext");

beforeEach(() => {
  vi.clearAllMocks();
  clearMediaStreamCache();
  mocks.downloadRange.mockResolvedValue({ bytes: new Uint8Array([0]), satisfied: true });
  mocks.readFileRange.mockResolvedValue(new Uint8Array([9, 8, 7, 6]));
});

afterEach(() => {
  if (originalSW) Object.defineProperty(navigator, "serviceWorker", originalSW);
  else Reflect.deleteProperty(navigator, "serviceWorker");
  if (originalSecure) Object.defineProperty(window, "isSecureContext", originalSecure);
  else Reflect.deleteProperty(window, "isSecureContext");
});

describe("streaming a Drive recording", () => {
  it("answers media Range requests by decrypting only that slice", async () => {
    let workerPort: MessagePort | null = null;
    let ended = false;
    const controller = {
      postMessage(msg: { type: string }, transfer: MessagePort[] = []) {
        if (msg.type !== "media-start") return;
        workerPort = transfer[0];
        workerPort.onmessage = (event) => {
          if (event.data?.type === "media-end") ended = true;
        };
        workerPort.start();
        workerPort.postMessage({ type: "media-ready" });
      },
      addEventListener() {},
      removeEventListener() {},
    };
    Object.defineProperty(window, "isSecureContext", { value: true, configurable: true });
    Object.defineProperty(navigator, "serviceWorker", {
      value: {
        ready: Promise.resolve({}),
        controller,
      },
      configurable: true,
    });

    const playback = await openDriveMedia(drive, "video");
    expect(playback.url).toMatch(/^\/__stream_media__\//);
    expect(mocks.readFileRange).not.toHaveBeenCalled();
    expect(workerPort).toBeTruthy();

    const got = new Promise<{ reqId: number; bytes: number[] }>((resolve) => {
      workerPort!.onmessage = (event) => {
        const msg = event.data;
        if (msg?.type === "media-end") ended = true;
        if (msg?.type === "range-data")
          resolve({ reqId: msg.reqId, bytes: [...new Uint8Array(msg.buffer)] });
      };
    });
    workerPort!.postMessage({ type: "range", reqId: 7, start: 0, end: 3 });
    await expect(got).resolves.toEqual({ reqId: 7, bytes: [9, 8, 7, 6] });
    expect(mocks.readFileRange).toHaveBeenCalledWith(
      expect.objectContaining({ blobHash: drive.blobHash, chunkSize: drive.chunkSize }),
      0,
      3,
      expect.objectContaining({ transport: expect.any(Object) }),
    );
    playback.release();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(ended).toBe(true);
  });

  it("retries a failed range probe on the next open, instead of disabling streaming", async () => {
    Object.defineProperty(window, "isSecureContext", { value: true, configurable: true });
    const controller = {
      postMessage(msg: { type: string }, transfer: MessagePort[] = []) {
        if (msg.type !== "media-start") return;
        const port = transfer[0];
        port.postMessage({ type: "media-ready" });
      },
      addEventListener() {},
      removeEventListener() {},
    };
    Object.defineProperty(navigator, "serviceWorker", {
      value: { ready: Promise.resolve({}), controller },
      configurable: true,
    });
    mocks.downloadRange
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue({ bytes: new Uint8Array([0]), satisfied: true });
    mocks.downloadFile.mockResolvedValue(new Blob([new Uint8Array([1])]));
    const originalCreate = URL.createObjectURL;
    URL.createObjectURL = vi.fn(() => "blob:fallback");
    try {
      const first = await openDriveMedia(drive, "video");
      expect(first.url).toBe("blob:fallback");
      const second = await openDriveMedia(drive, "video");
      expect(second.url).toMatch(/^\/__stream_media__\//);
      second.release();
    } finally {
      URL.createObjectURL = originalCreate;
    }
  });

  it("falls back to decrypting the whole file when Range isn't supported", async () => {
    Object.defineProperty(window, "isSecureContext", { value: true, configurable: true });
    Object.defineProperty(navigator, "serviceWorker", {
      value: { ready: Promise.resolve({}), controller: null },
      configurable: true,
    });
    mocks.downloadRange.mockResolvedValue({ bytes: new Uint8Array([0]), satisfied: false });
    mocks.downloadFile.mockResolvedValue(new Blob([new Uint8Array([1, 2, 3])]));
    const originalCreate = URL.createObjectURL;
    URL.createObjectURL = vi.fn(() => "blob:fallback");
    try {
      const playback = await openDriveMedia(drive, "video");
      expect(playback.url).toBe("blob:fallback");
      expect(mocks.downloadFile).toHaveBeenCalled();
    } finally {
      URL.createObjectURL = originalCreate;
    }
  });
});
