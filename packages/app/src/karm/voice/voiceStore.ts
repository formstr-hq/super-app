/**
 * Conversation mode: you talk, your agent works, and you hear a short reply.
 *
 * It takes turns: the microphone isn't listened to while Karm speaks or the
 * agent works, so it never hears itself. Tap to interrupt or add something.
 * Others may be talking nearby: unless that's turned off, only what follows
 * "Hey Karm" (or a tap) is for the agent. The rest is dropped, unseen.
 */
import { create } from "zustand";

import { useAgentStore, type AgentItem } from "../agentStore";

import { canTalk, VoiceEngine, type Engine, type EngineEvents } from "./engine";
import { insteadOfSpoken, questionFor, sentences, spokenSoFar, yesOrNo } from "./spokenReply";
import { commandIn, saidToKarm } from "./wakeWord";

export type VoicePhase =
  | "off"
  /** Loading the speech models, asking for the microphone. */
  | "starting"
  | "listening"
  /** The agent has what you said. */
  | "working"
  | "speaking"
  | "paused"
  | "problem";

export const VOICES = [
  { id: "eleanor", name: "Eleanor" },
  { id: "edith", name: "Edith" },
  { id: "otis", name: "Otis" },
];

const ENABLED = "karm:voice";
const VOICE = "karm:voice-name";
const WAKE_WORD = "karm:voice-wake-word";
/** Nobody has said anything for this long: let go of the microphone. */
const IDLE_MS = 5 * 60_000;
/** The same, when "Hey Karm" should still work after a while. */
const WAITING_MS = 30 * 60_000;
/** After a tap or just "Hey Karm", you have this long to start talking. */
const AWAKE_MS = 10_000;

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function write(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* only for now, then */
  }
}

interface VoiceState {
  /** Offered at all on this device (Settings → General). */
  enabled: boolean;
  voice: string;
  /** Only what follows "Hey Karm" is for the agent. */
  wakeWord: boolean;
  phase: VoicePhase;
  /** What you're saying, as far as it's written down; or what's being said to you. */
  words: string;
  /** You're speaking right now. */
  hearing: boolean;
  /** What you say now goes to the agent, without "Hey Karm" first. */
  awake: boolean;
  problem: string | null;
  setEnabled(on: boolean): void;
  setVoice(voice: string): void;
  setWakeWord(on: boolean): void;
  start(): Promise<void>;
  stop(): void;
  /** The big button: interrupt, add something, pause or go on. */
  tap(): void;
}

/** Tests put a pretend one here. */
export const engineFor = { make: (events: EngineEvents): Engine => new VoiceEngine(events) };

let engine: Engine | null = null;
let unsubscribe: (() => void) | null = null;
let idle: ReturnType<typeof setTimeout> | undefined;
let dozeOff: ReturnType<typeof setTimeout> | undefined;
let wakeLock: { release(): Promise<void> } | null = null;
/** Your message is with the agent and its reply hasn't been read out yet. */
let awaiting = false;
/** How much of the reply has been handed to the voice. */
let saidUpTo = 0;
/** Goes up when speech is interrupted, so what follows it doesn't happen. */
let speaking = 0;
let asked = new Set<string>();
/** The question a yes or no is about. */
let question: { id: string; byVoice: boolean; tries: number } | null = null;

const busy = () => {
  const s = useAgentStore.getState();
  return s.status === "working" || !!s.live.find((l) => l.sessionId === s.sessionId)?.busy;
};

const open = (it: AgentItem): it is Extract<AgentItem, { kind: "permission" }> =>
  it.kind === "permission" && !it.answer;

export const useVoiceStore = create<VoiceState>((set, get) => {
  /** `toKarm`: you just asked for its attention, so "Hey Karm" isn't needed. */
  const listen = (toKarm = false) => {
    clearTimeout(idle);
    clearTimeout(dozeOff);
    const { wakeWord } = get();
    idle = setTimeout(
      () => {
        const { phase, hearing, awake } = get();
        if (phase === "listening" && !(hearing && awake)) pause();
      },
      wakeWord ? WAITING_MS : IDLE_MS,
    );
    if (wakeWord && toKarm)
      dozeOff = setTimeout(() => {
        if (get().phase === "listening") notForKarm();
      }, AWAKE_MS);
    engine?.listen();
    set({ phase: "listening", words: "", hearing: false, awake: toKarm || !wakeWord });
  };

  /** Nothing was said to Karm: wait for "Hey Karm", or for the agent if it's at work. */
  const notForKarm = () => {
    if (awaiting && !question) return working();
    engine?.listen();
    set({ words: "", hearing: false, awake: false });
    follow();
  };

  const pause = () => {
    clearTimeout(idle);
    clearTimeout(dozeOff);
    void engine?.deaf(true);
    set({ phase: "paused", words: "", hearing: false });
  };

  /** Say something; `then` happens unless it was interrupted or more is being said. */
  const say = (text: string, then: () => void) => {
    const e = engine;
    if (!e) return;
    void e.deaf();
    clearTimeout(idle);
    clearTimeout(dozeOff);
    const mine = ++speaking;
    // More of the same reply: the voice is still at the start of it.
    const words = get().phase === "speaking" ? `${get().words} ${text}` : text;
    set({ phase: "speaking", words, hearing: false });
    void e.say(text).then(() => {
      if (engine === e && mine === speaking) then();
    });
  };

  const working = () => {
    void engine?.deaf();
    clearTimeout(idle);
    clearTimeout(dozeOff);
    set({ phase: "working", words: "", hearing: false });
    follow();
  };

  const cutShort = () => {
    speaking++;
    engine?.hush();
    set({ words: "" });
  };

  /** The conversation moved on: is there something to say? */
  const follow = () => {
    const { phase, hearing } = get();
    if (!engine || phase === "off" || phase === "starting" || phase === "problem") return;
    const s = useAgentStore.getState();
    if (s.loading) return;

    if (question) {
      const it = s.items.find((x) => x.id === question!.id);
      if (it && open(it)) return; // your turn
      question = null; // answered on the screen, or on another device
      awaiting ||= busy();
      if (phase === "listening" || phase === "speaking") {
        cutShort();
        return awaiting ? working() : listen();
      }
    }
    if (phase === "paused" || hearing) return;

    const ask = s.items.find((it) => open(it) && !asked.has(it.id));
    if (ask && open(ask)) {
      asked.add(ask.id);
      const q = questionFor(ask);
      question = { id: ask.id, byVoice: q.byVoice, tries: 0 };
      cutShort();
      const how = q.byVoice && get().wakeWord ? " Say, hey Karm, yes. Or, hey Karm, no." : "";
      return say(q.text + how, () => (q.byVoice ? listen() : set({ phase: "working", words: "" })));
    }
    if (!awaiting || phase === "listening") return;

    const last = s.items.filter((it) => it.kind === "user").at(-1);
    const sent = !(last?.kind === "user" && last.unsent);
    const over = s.status === "ready" && !busy() && sent;
    const text = spokenSoFar(s.items);
    const fresh = sentences(text, Math.min(saidUpTo, text.length), over);
    if (fresh.length) saidUpTo = fresh[fresh.length - 1].end;
    if (over) awaiting = false;
    let toSay = fresh.map((f) => f.text).join(" ");
    if (over && !text) toSay = insteadOfSpoken(s.items);
    const after = () => (awaiting ? working() : listen());
    if (toSay) say(toSay, after);
    else if (over && phase !== "speaking") listen();
  };

  const onTurn = (heard: string) => {
    const { phase, wakeWord, awake } = get();
    if (phase !== "listening") return;
    const called = wakeWord ? saidToKarm(heard) : null;
    if (called === null && !awake) return notForKarm();
    const text = called ?? heard;
    const command = commandIn(text);
    if (command === "pause") {
      pause();
      return void engine?.say("Paused. Tap to go on.");
    }
    if (command === "end") {
      awaiting = false;
      question = null;
      return say("Goodbye.", () => get().stop());
    }
    if (called === "") return question ? listen(true) : say("Yes?", () => listen(true));
    if (question?.byVoice) {
      const item = useAgentStore.getState().items.find((it) => it.id === question!.id);
      const answer = yesOrNo(text);
      if (item && open(item) && answer !== null) {
        const option = item.options.find((o) => o.kind === (answer ? "allow_once" : "reject_once"));
        question = null;
        useAgentStore.getState().answer(item.id, option?.optionId ?? null);
        awaiting ||= busy();
        return awaiting ? working() : listen();
      }
      if (++question.tries >= 2) {
        question.byVoice = false;
        return say("I didn't get that. Please answer on your screen.", () =>
          set({ phase: "working", words: "" }),
        );
      }
      return say(
        wakeWord
          ? "Sorry, I didn't get that. Say, hey Karm, yes. Or, hey Karm, no."
          : "Sorry, was that a yes or a no?",
        () => listen(),
      );
    }
    if (!text.trim()) return listen(true);
    awaiting = true;
    saidUpTo = 0;
    useAgentStore.getState().send(text, { voice: true });
    working();
  };

  const keepAwake = async () => {
    try {
      const lock = await (
        navigator as Navigator & {
          wakeLock?: { request(type: "screen"): Promise<{ release(): Promise<void> }> };
        }
      ).wakeLock?.request("screen");
      if (!lock) return;
      if (get().phase === "off") return void lock.release();
      wakeLock = lock;
    } catch {
      /* the screen may go off; talking still works until it does */
    }
  };
  const onVisible = () => {
    // The system takes the lock back whenever Karm goes out of sight.
    if (document.visibilityState === "visible") void keepAwake();
  };

  const end = () => {
    clearTimeout(idle);
    clearTimeout(dozeOff);
    unsubscribe?.();
    unsubscribe = null;
    document.removeEventListener("visibilitychange", onVisible);
    speaking++;
    engine?.close();
    engine = null;
    void wakeLock?.release().catch(() => {});
    wakeLock = null;
    awaiting = false;
    question = null;
  };
  const fail = (problem: string) => {
    end();
    set({ phase: "problem", problem, words: "", hearing: false });
  };

  return {
    enabled: read(ENABLED) !== "false",
    voice: VOICES.find((v) => v.id === read(VOICE))?.id ?? VOICES[0].id,
    wakeWord: read(WAKE_WORD) !== "false",
    phase: "off",
    words: "",
    hearing: false,
    awake: false,
    problem: null,

    setEnabled(on) {
      write(ENABLED, String(on));
      if (!on) get().stop();
      set({ enabled: on });
    },
    setVoice(voice) {
      write(VOICE, voice);
      set({ voice });
    },
    setWakeWord(on) {
      write(WAKE_WORD, String(on));
      set({ wakeWord: on });
      if (get().phase === "listening") listen();
    },

    async start() {
      if (engine) return;
      set({ phase: "starting", problem: null, words: "", hearing: false });
      awaiting = false;
      question = null;
      saidUpTo = 0;
      asked = new Set();
      const mine = engineFor.make({
        onSpeech: () => {
          clearTimeout(dozeOff);
          set({ hearing: true });
        },
        onWords: (heard) => {
          const { wakeWord, awake } = get();
          const called = wakeWord ? saidToKarm(heard) : null;
          if (called !== null) set({ words: called, awake: true });
          else if (awake) set({ words: heard });
        },
        onTurn,
        onProblem: (message) => {
          if (engine === mine) fail(message);
        },
      });
      engine = mine;
      document.addEventListener("visibilitychange", onVisible);
      void keepAwake();
      try {
        await mine.start(get().voice);
      } catch (e) {
        if (engine === mine) fail((e as Error)?.message ?? "Conversation mode couldn't start.");
        return;
      }
      if (engine !== mine) return; // ended meanwhile
      const tab = useAgentStore.getState().activeTabKey;
      unsubscribe = useAgentStore.subscribe((s) => {
        // Another conversation on screen: that's not who you were talking to.
        if (s.activeTabKey !== tab) get().stop();
        else follow();
      });
      listen(true);
      follow();
    },

    stop() {
      end();
      set({ phase: "off", words: "", hearing: false, problem: null });
    },

    tap() {
      switch (get().phase) {
        case "speaking":
          cutShort();
          // Cutting off a question still leaves it to be answered.
          if (question && !question.byVoice) set({ phase: "working", words: "" });
          else listen(true);
          break;
        case "working":
          if (question && !question.byVoice) return;
          listen(true);
          break;
        case "listening":
          if (awaiting && !question) working();
          else pause();
          break;
        case "paused":
          cutShort();
          listen(true);
          follow();
          break;
        case "problem":
          void get().start();
          break;
      }
    },
  };
});

export { canTalk };
