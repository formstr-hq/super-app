import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { SnackbarProvider } from "notistack";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { callText, meetLink } from "../meet/room";

const { heard, system } = vi.hoisted(() => ({
  heard: new Set<(news: unknown) => void>(),
  system: vi.fn(),
}));
vi.mock("./chatStore", () => ({
  followAccount: () => () => {},
  onNews: (l: (news: unknown) => void) => {
    heard.add(l);
    return () => heard.delete(l);
  },
  useChatStore: (pick: (s: unknown) => unknown) =>
    pick({ me: null, chats: [], addresses: () => [] }),
}));
vi.mock("../agentStore", () => ({ useAgentStore: { getState: () => ({ projects: [] }) } }));
vi.mock("../../lib/profileCache", () => ({
  useProfileName: () => "Ann",
  profileNameSoon: async () => "Ann",
}));
vi.mock("../notifications", async (original) => ({
  ...(await original<object>()),
  showSystemNotification: system,
}));

import { useAlerts } from "./alerts";
import { ChatNews } from "./ChatNews";
import type { News } from "./chatStore";
import { useRinging } from "./Ringing";

const key = `32301:${"a".repeat(64)}:launch`;
const secret = "0123456789abcdef";
const news = (text: string, secondsAgo = 0) =>
  act(async () => {
    const at = Date.now() - secondsAgo * 1000;
    const message = { id: `m${Math.random()}`, from: "b".repeat(64), at, text };
    for (const l of heard)
      l({
        chat: { key, name: "Launch", path: "/projects/shared/launch" },
        message,
      } as unknown as News);
  });
const call = (secondsAgo = 0) => news(callText(secret), secondsAgo);
const Where = () => {
  const { pathname, hash } = useLocation();
  return <output>{pathname + hash}</output>;
};
const ringing = () => screen.queryByRole("alertdialog", { name: "Incoming call" });

beforeEach(() => {
  localStorage.clear();
  system.mockClear();
  useAlerts.setState({ messages: true, calls: true, muted: [] });
  useRinging.setState({ call: null });
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  render(
    <MemoryRouter>
      <SnackbarProvider>
        <ChatNews />
        <Where />
      </SnackbarProvider>
    </MemoryRouter>,
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("news from chats", () => {
  it("is shown in Karm, and outside it only when nobody is looking", async () => {
    await news("hello");
    screen.getByText("Ann in Launch: hello");
    expect(system).not.toHaveBeenCalled();
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    await news("are you there?");
    expect(system).toHaveBeenCalledWith(
      expect.objectContaining({ id: key, title: "Launch", body: "Ann: are you there?" }),
    );
  });

  it("rings for a call, and Join opens it", async () => {
    await call();
    expect(ringing()).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Join" }));
    expect(ringing()).toBeNull();
    screen.getByText(`/meet#${secret}`);
  });

  it("stops when declined, and by itself", async () => {
    await call();
    fireEvent.click(screen.getByRole("button", { name: "Decline" }));
    expect(ringing()).toBeNull();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await call();
    expect(ringing()).toBeTruthy();
    act(() => vi.advanceTimersByTime(31_000));
    expect(ringing()).toBeNull();
  });

  it("tells the system about a call even while Karm has the focus", async () => {
    await call();
    expect(system).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Ann is calling", body: "Launch", ring: true }),
    );
  });

  it("leaves a missed call to find, but not one that was declined", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await call();
    fireEvent.click(screen.getByRole("button", { name: "Decline" }));
    await act(async () => vi.advanceTimersByTime(31_000));
    expect(screen.queryByText(/Missed call/)).toBeNull();
    await call();
    system.mockClear();
    await act(async () => vi.advanceTimersByTime(31_000));
    expect(system).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Missed call from Ann", path: `/meet#${secret}` }),
    );
    await act(async () => vi.advanceTimersByTime(600_000));
    screen.getByText("Missed call from Ann in Launch");
    fireEvent.click(screen.getByRole("button", { name: "Join" }));
    screen.getByText(`/meet#${secret}`);
  });

  it("doesn't ring for a call from before, or for a long word", async () => {
    await call(100);
    expect(ringing()).toBeNull();
    screen.getByText("Ann started a call in Launch");
    await news("congratulations");
    screen.getByText("Ann in Launch: congratulations");
  });

  it("doesn't ring for a message with a meeting link in it", async () => {
    await news(`Call moved to Friday 3pm, bring the budget: ${meetLink(secret)}`);
    expect(ringing()).toBeNull();
    screen.getByText(/Ann in Launch: Call moved to Friday 3pm, bring the budget/);
  });

  it("is quiet for a muted chat, and for what's turned off", async () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    useAlerts.getState().mute(key, true);
    await news("muted");
    await call();
    useAlerts.getState().mute(key, false);
    useAlerts.getState().change({ calls: false });
    await call();
    useAlerts.getState().change({ calls: true, messages: false });
    await news("off");
    expect(ringing()).toBeNull();
    expect(screen.queryByText(/Ann/)).toBeNull();
    expect(system).not.toHaveBeenCalled();
    await call();
    expect(ringing()).toBeTruthy();
  });
});
