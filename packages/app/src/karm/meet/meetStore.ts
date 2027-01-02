/**
 * The call this device is in. Kept outside the page, so it goes on while you
 * use the rest of Karm.
 */
import { create } from "zustand";

import { allowLocalNetwork } from "../notifications";

import { MeetRoom, type Peer, type PersonState } from "./room";

const NAME = "karm:meet-name";
const TAB = "karm:meet-tab";

/** Linux's desktop web view, for one, usually can't make calls. */
export const canCall = () =>
  typeof RTCPeerConnection !== "undefined" && !!navigator.mediaDevices?.getUserMedia;
export const canShareScreen = () => !!navigator.mediaDevices?.getDisplayMedia;

export interface CallMessage {
  id: number;
  name: string;
  text: string;
  mine: boolean;
}

interface MeetStore {
  /** "lobby": camera and microphone are being checked, nobody sees you yet. */
  stage: "none" | "lobby" | "joining" | "in";
  secret: string | null;
  me: PersonState;
  /** What the others see of you: the screen while it's shared, else the camera. */
  picture: MediaStream | null;
  peers: Peer[];
  messages: CallMessage[];
  unread: number;
  problem: string | null;

  /** Get ready for a room. Does nothing if already in it. */
  prepare(secret: string, name: string): Promise<void>;
  setName(name: string): void;
  join(): Promise<void>;
  leave(now?: boolean): void;
  toggle(kind: "mic" | "cam"): void;
  toggleHand(): void;
  toggleScreen(): Promise<void>;
  say(text: string): void;
  readMessages(): void;
}

let room: MeetRoom | null = null;
let devices: MediaStream | null = null;
let screen: MediaStreamTrack | null = null;
/** Which `prepare` is the latest: an answer to an earlier one is no use. */
let turn = 0;
let lastMessage = 0;

const camera = () => devices?.getVideoTracks()[0] ?? null;
const microphone = () => devices?.getAudioTracks()[0] ?? null;

function closeDevices(): void {
  devices?.getTracks().forEach((t) => t.stop());
  screen?.stop();
  devices = null;
  screen = null;
}

/** Whatever there is: some have no camera, or allow only the microphone. */
async function openDevices(): Promise<MediaStream> {
  for (const want of [{ audio: true, video: true }, { audio: true }, { video: true }])
    try {
      return await navigator.mediaDevices.getUserMedia(want);
    } catch {
      /* try with less */
    }
  return new MediaStream();
}

/** This tab over reloads. Taken while in use, so that a duplicated tab gets its own. */
function takeTab(): string {
  const id = sessionStorage.getItem(TAB) ?? crypto.randomUUID();
  sessionStorage.removeItem(TAB);
  return id;
}
let tab: string | null = null;

const nobody: PersonState = { name: "", mic: false, cam: false, hand: false, screen: false };
const idle = {
  ...{ stage: "none" as const, secret: null, me: nobody, picture: null, peers: [], messages: [] },
  ...{ unread: 0, problem: null },
};

export const useMeetStore = create<MeetStore>((set, get) => {
  const change = (me: Partial<PersonState>) => {
    set({ me: { ...get().me, ...me } });
    room?.hello();
  };
  const showPicture = () => {
    const track = screen ?? camera();
    set({ picture: track ? new MediaStream([track]) : null });
    room?.replaceTrack("video");
  };
  const add = (name: string, text: string, mine: boolean) =>
    set((s) => ({
      messages: [...s.messages, { id: ++lastMessage, name, text, mine }].slice(-500),
      unread: mine ? s.unread : s.unread + 1,
    }));
  const stopSharing = () => {
    screen?.stop();
    screen = null;
    showPicture();
    change({ screen: false });
  };

  return {
    ...idle,

    async prepare(secret, name) {
      const now = get();
      if (now.secret === secret && now.stage !== "none") return;
      now.leave();
      const mine = ++turn;
      set({
        ...{ stage: "lobby", secret },
        me: { ...nobody, name: localStorage.getItem(NAME) || name },
      });
      const opened = await openDevices();
      if (mine !== turn) return opened.getTracks().forEach((t) => t.stop());
      devices = opened;
      // Someone may have joined already, without waiting for the camera.
      room?.replaceTrack("audio");
      showPicture();
      change({ mic: !!microphone(), cam: !!camera() });
    },

    setName(name) {
      set({ me: { ...get().me, name } });
      localStorage.setItem(NAME, name.trim());
    },

    async join() {
      const { secret, stage } = get();
      if (!secret || stage !== "lobby") return;
      const mine = turn;
      set({ stage: "joining", problem: null });
      tab ??= takeTab();
      try {
        await allowLocalNetwork();
        if (mine !== turn) return;
        const joined = await MeetRoom.join(secret, tab, {
          track: (kind) => (kind === "audio" ? microphone() : (screen ?? camera())),
          state: () => ({ ...get().me, name: get().me.name.trim() || "Guest" }),
          onPeers: (peers) => mine === turn && set({ peers }),
          onChat: (name, text) => mine === turn && add(name, text, false),
        });
        if (mine !== turn) return joined.leave();
        room = joined;
        set({ stage: "in" });
        room.hello();
      } catch (e) {
        if (mine === turn) set({ stage: "lobby", problem: (e as Error).message });
      }
    },

    leave(now) {
      turn++;
      room?.leave(now);
      room = null;
      closeDevices();
      set(idle);
    },

    toggle(kind) {
      const track = kind === "mic" ? microphone() : camera();
      if (!track) return;
      track.enabled = !track.enabled;
      change({ [kind]: track.enabled });
    },

    toggleHand: () => change({ hand: !get().me.hand }),

    async toggleScreen() {
      if (screen) return stopSharing();
      const mine = turn;
      let track: MediaStreamTrack | undefined;
      try {
        track = (await navigator.mediaDevices.getDisplayMedia({ video: true })).getVideoTracks()[0];
      } catch {
        return; // changed their mind
      }
      if (mine !== turn) return track?.stop();
      screen = track ?? null;
      if (!screen) return;
      // The browser has its own button for it.
      screen.onended = () => screen === track && stopSharing();
      showPicture();
      change({ screen: true });
    },

    say(text) {
      if (!room || !text.trim()) return;
      room.chat(text.trim());
      add(get().me.name, text.trim(), true);
    },

    readMessages: () => get().unread > 0 && set({ unread: 0 }),
  };
});

globalThis.window?.addEventListener("pagehide", () => {
  if (tab) sessionStorage.setItem(TAB, tab);
  if (useMeetStore.getState().stage !== "none") useMeetStore.getState().leave(true);
});
