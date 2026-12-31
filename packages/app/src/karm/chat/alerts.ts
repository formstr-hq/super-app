/** Which chat news this device wants. Like the other notification settings, it stays on this device. */
import { create } from "zustand";

const KEY = "karm:chat-alerts";

interface Saved {
  messages: boolean;
  /** Ring for calls. */
  calls: boolean;
  /** Chats that stay quiet: see `key` in rooms.ts. */
  muted: string[];
}
interface Alerts extends Saved {
  change(what: Partial<Pick<Saved, "messages" | "calls">>): void;
  mute(chat: string, on: boolean): void;
}

function read(): Saved {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<Saved>;
    return {
      messages: saved.messages !== false,
      calls: saved.calls !== false,
      muted: Array.isArray(saved.muted) ? saved.muted.filter((k) => typeof k === "string") : [],
    };
  } catch {
    return { messages: true, calls: true, muted: [] };
  }
}

export const useAlerts = create<Alerts>((set, get) => {
  const save = (what: Partial<Saved>) => {
    set(what);
    const { messages, calls, muted } = get();
    try {
      localStorage.setItem(KEY, JSON.stringify({ messages, calls, muted }));
    } catch {
      /* storage unavailable: lasts for this run only */
    }
  };
  return {
    ...read(),
    change: save,
    mute: (chat, on) =>
      save({ muted: [...get().muted.filter((k) => k !== chat), ...(on ? [chat] : [])] }),
  };
});

// Changed in another tab.
globalThis.window?.addEventListener("storage", (e) => {
  if (e.key === KEY) useAlerts.setState(read());
});
