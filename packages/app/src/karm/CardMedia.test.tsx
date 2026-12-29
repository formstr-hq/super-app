import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  karmRequest: vi.fn(),
  driveDownload: vi.fn(),
  readFileRange: vi.fn(),
  fetchBlossomServers: vi.fn(),
  legacyDownload: vi.fn(),
}));

vi.mock("./agentStore", () => ({ karmRequest: mocks.karmRequest }));
vi.mock("@formstr/drive-sdk", () => ({
  createFetchBlossomTransport: vi.fn(() => ({ downloadRange: vi.fn(), download: vi.fn() })),
  downloadFile: mocks.driveDownload,
  readFileRange: mocks.readFileRange,
}));
vi.mock("@formstr/agent/services/drive/service", () => ({
  fetchFileIndex: vi.fn(() => Promise.resolve([])),
  uploadFile: vi.fn(),
  deleteFile: vi.fn(),
  downloadFile: mocks.legacyDownload,
  downloadPreview: vi.fn(),
  renameFile: vi.fn(),
  moveFile: vi.fn(),
  extractFolders: vi.fn(() => ["/"]),
  fetchBlossomServers: mocks.fetchBlossomServers,
}));

if (typeof globalThis.localStorage === "undefined") {
  const store = new Map<string, string>();
  globalThis.localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, String(v)),
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
    key: (i: number) => [...store.keys()][i] ?? null,
    get length() {
      return store.size;
    },
  } as Storage;
}

import { useDriveStore } from "../stores/driveStore";

import type { CardMedia, DriveFileRef } from "./boards";
import { CardMediaList } from "./CardMedia";
import { clearMediaStreamCache } from "./mediaStream";

const local: CardMedia = {
  name: "demo.mp4",
  kind: "video",
  mime: "video/mp4",
  path: ".karm/demo.mp4",
  size: 5,
};

const drive: DriveFileRef = {
  id: "d1",
  name: "demo.mp4",
  size: 5,
  type: "video/mp4",
  folder: "/",
  uploadedAt: 1,
  server: "https://my.server",
  servers: ["https://my.server"],
  encryptionKey: "b".repeat(64),
  encryptionAlgorithm: "aes-gcm",
  blobHash: "e".repeat(64),
  chunkSize: 65536,
  unencryptedFileHash: "f".repeat(64),
};

let blob = 0;

beforeEach(() => {
  vi.clearAllMocks();
  clearMediaStreamCache();
  localStorage.clear();
  blob = 0;
  if (typeof URL.createObjectURL !== "function") URL.createObjectURL = vi.fn();
  vi.spyOn(URL, "createObjectURL").mockImplementation(() => `blob:test-${++blob}`);
  mocks.fetchBlossomServers.mockResolvedValue([
    { url: "https://my.server", source: "default" },
    { url: "https://other.server", source: "relay" },
  ]);
  mocks.driveDownload.mockResolvedValue(
    new Blob([new Uint8Array([1, 2, 3])], { type: "video/mp4" }),
  );
  mocks.legacyDownload.mockResolvedValue(new Uint8Array([1, 2, 3]));
  mocks.karmRequest.mockImplementation(async (method: string) => {
    if (method === "board/media/upload") return { drive };
    if (method === "board/media/attach") return {};
    return {};
  });
  useDriveStore.setState({
    files: [],
    currentFolder: "/",
    isLoading: false,
    isUploading: false,
    error: null,
    previewUrls: {},
    servers: [
      { url: "https://my.server", source: "default" },
      { url: "https://other.server", source: "relay" },
    ],
    selectedServer: "https://my.server",
    customServers: [],
    customFolders: [],
  });
});

describe("recordings on a card", () => {
  it("plays a recording saved in Drive inline, decrypting it from Blossom", async () => {
    const { container } = render(
      <CardMediaList projectId="p" cardId="c" commentId="m" media={[{ ...local, drive }]} />,
    );
    await waitFor(() => expect(container.querySelector("video")).toBeTruthy());
    expect(container.querySelector("video")?.getAttribute("src")).toBe("blob:test-1");
    expect(mocks.driveDownload).toHaveBeenCalledWith(
      expect.objectContaining({
        blobHash: drive.blobHash,
        chunkSize: drive.chunkSize,
        encryptionKey: drive.encryptionKey,
        servers: drive.servers,
      }),
      expect.objectContaining({ transport: expect.any(Object) }),
    );
    expect(screen.getByText("Saved to Formstr Drive")).toBeTruthy();
  });

  it("offers to save a local recording to Drive instead of sending it over the relays", async () => {
    render(<CardMediaList projectId="p" cardId="c" commentId="m" media={[local]} />);
    expect(
      await screen.findByText(
        "Save this recording to Formstr Drive to play it on all your devices.",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("video")).toBeNull();
    expect(mocks.karmRequest).not.toHaveBeenCalled();
  });

  it("saves a local recording to Drive on the chosen Blossom server, then plays it from there", async () => {
    const { container } = render(
      <CardMediaList projectId="p" cardId="c" commentId="m" media={[local]} />,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Save demo.mp4 to Formstr Drive" }));
    fireEvent.click(await screen.findByRole("button", { name: "Upload to Drive" }));
    await waitFor(() =>
      expect(mocks.karmRequest).toHaveBeenCalledWith(
        "board/media/upload",
        expect.objectContaining({
          projectId: "p",
          cardId: "c",
          commentId: "m",
          path: ".karm/demo.mp4",
          server: "https://my.server",
          grant: expect.any(String),
        }),
      ),
    );
    expect(mocks.karmRequest).toHaveBeenCalledWith("board/media/attach", {
      projectId: "p",
      cardId: "c",
      commentId: "m",
      media: expect.objectContaining({ path: ".karm/demo.mp4", drive }),
    });
    await waitFor(() => expect(container.querySelector("video")).toBeTruthy());
    expect(mocks.driveDownload).toHaveBeenCalledWith(
      expect.objectContaining({ blobHash: drive.blobHash }),
      expect.objectContaining({ transport: expect.any(Object) }),
    );
    expect(await screen.findByText("Saved to Formstr Drive")).toBeTruthy();
  });

  it("lets you add a custom Blossom server while uploading", async () => {
    const custom = {
      ...drive,
      server: "https://custom.example",
      servers: ["https://custom.example"],
    };
    mocks.karmRequest.mockImplementation(async (method: string) => {
      if (method === "board/media/upload") return { drive: custom };
      return {};
    });
    render(<CardMediaList projectId="p" cardId="c" commentId="m" media={[local]} />);
    fireEvent.click(await screen.findByRole("button", { name: "Save demo.mp4 to Formstr Drive" }));
    fireEvent.mouseDown(screen.getByRole("combobox", { name: /blossom server/i }));
    fireEvent.click(await screen.findByText(/Add custom server/));
    fireEvent.change(screen.getByLabelText("Custom Blossom server"), {
      target: { value: "custom.example" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(useDriveStore.getState().selectedServer).toBe("https://custom.example");
    fireEvent.click(screen.getByRole("button", { name: "Upload to Drive" }));
    await waitFor(() =>
      expect(mocks.karmRequest).toHaveBeenCalledWith(
        "board/media/upload",
        expect.objectContaining({ server: "https://custom.example" }),
      ),
    );
  });
});
