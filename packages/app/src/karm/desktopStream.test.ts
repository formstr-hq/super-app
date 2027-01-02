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

it("says where it's playing, and when the player is stuck", async () => {
  vi.useFakeTimers();
  const playing = await openStream(source);
  const ask = calls("play_begin")[0].ask as { onmessage(a: Ask): void };
  const el = document.createElement("video");
  const play = vi.spyOn(el, "play").mockResolvedValue();
  const pause = vi.spyOn(el, "pause").mockReturnValue();
  el.src = playing.url;
  const set = (now: object) => {
    for (const [name, value] of Object.entries(now))
      Object.defineProperty(el, name, { value, configurable: true });
  };
  const told = () => {
    invoke.mockClear();
    vi.advanceTimersByTime(500);
    return calls("play_at").map(({ at, duration, stuck }) => [at, duration, stuck]);
  };
  try {
    expect(told()).toEqual([]);
    document.body.append(el);
    set({ duration: NaN, paused: true, autoplay: true, readyState: 0, currentTime: 0 });
    expect(told()).toEqual([[0, null, false]]);
    expect(told()).toEqual([[0, null, true]]);
    expect(play).not.toHaveBeenCalled();
    // It has a picture, but doesn't begin by itself. Told once: it may be paused after that.
    set({ duration: 100, readyState: 2 });
    expect(told()).toEqual([[0, 100, false]]);
    expect(told()).toEqual([[0, 100, true]]);
    expect(play).toHaveBeenCalledTimes(1);

    set({ paused: false, readyState: 4, currentTime: 30 });
    expect(told()).toEqual([[30, 100, false]]);
    expect(told()).toEqual([[30, 100, true]]);
    expect(told()).toEqual([[30, 100, true]]);
    expect(play).toHaveBeenCalledTimes(1);

    // Data came, but it doesn't go on by itself. Not done again without more data.
    pause.mockClear();
    ask.onmessage({ n: 1, start: 0, end: 2 });
    await vi.advanceTimersByTimeAsync(0);
    expect(told()).toEqual([[30, 100, false]]);
    expect(told()).toEqual([[30, 100, true]]);
    expect(pause).toHaveBeenCalledTimes(1);
    expect(play).toHaveBeenCalledTimes(2);
    set({ paused: true });
    expect(told()).toEqual([[30, 100, false]]);
    expect(told()).toEqual([]);
    playing.release();
    set({ currentTime: 10 });
    expect(told()).toEqual([]);
  } finally {
    el.remove();
    vi.useRealTimers();
  }
});

it("asks for less at once by way of a server, and leaves reading ahead to that", async () => {
  await openStream(source);
  await openStream({ ...source, atOnce: 10 });
  expect(calls("play_begin").map((c) => c.atOnce)).toEqual([null, 10]);
  const { ask } = calls("play_begin")[1] as { ask: { onmessage(a: Ask): void } };
  ask.onmessage({ n: 1, start: 0, end: 9 });
  await vi.waitFor(() => expect(calls("play_answer")).toHaveLength(1));
  expect(read.mock.calls).toEqual([[0, 9]]);
});
