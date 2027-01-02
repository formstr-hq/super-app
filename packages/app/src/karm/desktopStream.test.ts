import { afterEach, beforeEach, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({
  invoke,
  Channel: class {
    onmessage?: (message: unknown) => void;
  },
}));

import { canStream, openStream } from "./mediaStream";

type Ask = { n: number; start: number; end: number };
const film = Uint8Array.from({ length: 100 }, (_, i) => i);
const read = vi.fn(async (start: number, end: number) => film.slice(start, end + 1));
const source = { size: 100, type: "video/mp4", read };
const calls = (name: string) => invoke.mock.calls.filter((c) => c[0] === name).map((c) => c[1]);

beforeEach(() => {
  read.mockClear();
  invoke
    .mockReset()
    .mockImplementation(async (what: string, args: { id: string }) =>
      what === "play_begin" ? `http://127.0.0.1:5000/${args.id}` : undefined,
    );
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
});
afterEach(() => {
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
});

it("plays through the desktop app, which has no service worker", async () => {
  expect(canStream()).toBe(true);
  const playing = await openStream(source);
  const [{ id, size, mime, ask }] = calls("play_begin");
  expect({ size, mime }).toEqual({ size: 100, mime: "video/mp4" });
  expect(playing).toMatchObject({ url: `http://127.0.0.1:5000/${id}`, streamId: id });
  expect(read).not.toHaveBeenCalled();

  const wants = (ask as { onmessage(a: Ask): void }).onmessage;
  wants({ n: 4, start: 10, end: 12 });
  await vi.waitFor(() =>
    expect(calls("play_answer")).toEqual([{ id, n: 4, data: btoa("\x0a\x0b\x0c") }]),
  );
  read.mockRejectedValueOnce(new Error("away"));
  wants({ n: 5, start: 50, end: 52 });
  await vi.waitFor(() => expect(calls("play_answer")[1]).toEqual({ id, n: 5, data: null }));

  playing.release();
  playing.release();
  expect(calls("play_end")).toEqual([{ id }]);
  read.mockClear();
  wants({ n: 6, start: 0, end: 2 });
  expect(read).not.toHaveBeenCalled();
});

it("keeps the address when the same recording is opened again", async () => {
  const first = await openStream(source);
  first.release();
  expect((await openStream(source, first.streamId)).url).toBe(first.url);
});

it("says how far it's played, and when the player is stuck", async () => {
  vi.useFakeTimers();
  const playing = await openStream({ ...source, size: 1000 });
  const el = document.createElement("video");
  el.src = playing.url;
  Object.defineProperties(el, {
    duration: { value: 100 },
    paused: { value: false, writable: true },
    currentTime: { value: 0, writable: true },
  });
  document.body.append(el);
  const told = () => {
    invoke.mockClear();
    vi.advanceTimersByTime(500);
    return calls("play_at").map(({ until, stuck }) => [until, stuck]);
  };
  try {
    expect(told()).toEqual([[200, false]]);
    el.currentTime = 30;
    expect(told()).toEqual([[500, false]]);
    expect(told()).toEqual([[500, true]]);
    expect(told()).toEqual([[500, true]]);
    Object.assign(el, { paused: true });
    expect(told()).toEqual([[500, false]]);
    expect(told()).toEqual([]);
    Object.assign(el, { autoplay: true, currentTime: 0 });
    expect(told()).toEqual([[200, false]]);
    expect(told()).toEqual([[200, true]]);
    el.currentTime = 95;
    expect(told()).toEqual([[1000, false]]);
    playing.release();
    el.currentTime = 10;
    expect(told()).toEqual([]);
  } finally {
    el.remove();
    vi.useRealTimers();
  }
});
