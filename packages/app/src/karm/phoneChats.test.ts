import { beforeEach, expect, it, vi } from "vitest";

const phone = vi.hoisted(() => ({
  watchChats: vi.fn(async () => {}),
  setBackground: vi.fn(async () => ({})),
  getPermission: vi.fn(async () => ({ granted: true })),
}));
vi.mock("./platform", async (original) => ({
  ...(await original<object>()),
  isPhoneApp: () => true,
}));
vi.mock("@capacitor/core", async (original) => ({
  ...(await original<object>()),
  registerPlugin: () => phone,
}));

import {
  chatsLocked,
  setBackgroundNotificationsEnabled,
  setNotificationsEnabled,
  syncBackgroundWatching,
  watchChatsWhileClosed,
} from "./notifications";

const chat = { key: "k", name: "Launch", path: "/", authors: ["a"], renewed: "r", relays: [] };

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
});

it("tells the phone what to look for, and forgets nothing when locked", async () => {
  await watchChatsWhileClosed([chat], true);
  expect(phone.watchChats).toHaveBeenLastCalledWith({ chats: [chat], live: true });
  chatsLocked();
  expect(phone.watchChats).toHaveBeenLastCalledWith({ live: false });
  setNotificationsEnabled(false);
  expect(phone.watchChats).toHaveBeenLastCalledWith({ chats: [], live: false });
  setNotificationsEnabled(true);
  expect(phone.watchChats).toHaveBeenLastCalledWith({ chats: [chat], live: false });
});

it("stays connected for calls alone, only if asked to", async () => {
  await watchChatsWhileClosed([], true);
  await vi.waitFor(() => expect(phone.setBackground).toHaveBeenCalled());
  expect(phone.setBackground).not.toHaveBeenCalledWith({ active: true });
  setBackgroundNotificationsEnabled(true);
  syncBackgroundWatching();
  await vi.waitFor(() => expect(phone.setBackground).toHaveBeenLastCalledWith({ active: true }));
  await watchChatsWhileClosed([], false);
  await vi.waitFor(() => expect(phone.setBackground).toHaveBeenLastCalledWith({ active: false }));
});
