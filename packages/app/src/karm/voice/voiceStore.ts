/**
 * Conversation mode: you talk, your agent works, and you hear a short reply.
 *
 * It takes turns. While the agent works only "Hey partner" is listened for; while
 * a reply is read out, only someone who is clearly starting to talk stops it.
 * Tap to interrupt or add something.
 * "Hey partner" (or a tap) opens the conversation, and then you just talk. Once
 * it's paused or has gone quiet, and while the agent works, what others say
 * nearby is dropped, unseen, until "Hey partner". Unless that's turned off.
 *
 * With `always` on it never goes off by itself: between conversations it's on
 * standby, where it only hears "Hey partner" and leaves the screen as it is.
 */
import { create } from "zustand";

import { useAgentStore, type AgentItem } from "../agentStore";

import { canTalk, VoiceEngine, type Engine, type EngineEvents } from "./engine";
import { interrupts } from "./interruption";
import { fewWords, minutes, wordsAfter } from "./meanwhile";
import {
  endsTalking,
  insteadOfSpoken,
  questionFor,
  sentences,
  spokenSoFar,
  yesOrNo,
} from "./spokenReply";
import { commandIn, goesOn, saidBeforePause, saidToKarm } from "./wakeWord";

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
const SOUNDS = "karm:voice-sounds";
const ALWAYS = "karm:voice-always";
/** Shorter breaks in the connection aren't worth mentioning. */
const GONE_MS = 10_000;
/** While you talk, a beep this often, like a recorder. */
const BEEP_MS = 6000;
/** Nobody has said anything for this long: let go of the microphone. */
const IDLE_MS = 5 * 60_000;
/** The same, when "Hey partner" should still work after a while. */
const WAITING_MS = 30 * 60_000;
/**
 * "Hey partner" or a tap opens the conversation: then you just talk. It closes
 * when you say so, or after this much quiet when it's your turn.
 */
const OPEN_MS = 60_000;
/** A yes without "Hey partner" counts for this long after the question. */
const ANSWER_MS = 15_000;
/** After longer work, whoever talks may be talking to someone else. */
const NEAR_S = 120;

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
  /** Only what follows "Hey partner" is for the agent. */
  wakeWord: boolean;
  /** Typing and a few words while the agent works, and a sound when it's your turn. */
  sounds: boolean;
  /** Listens for "Hey partner" whenever Karm runs, without a tap first. */
  always: boolean;
  /** It started by itself, and you haven't talked to it yet. */
  quietly: boolean;
  phase: VoicePhase;
  /** What you're saying, as far as it's written down; or what's being said to you. */
  words: string;
  /** You're speaking right now. */
  hearing: boolean;
  /** What you say now goes to the agent, without "Hey partner" first. */
  awake: boolean;
  /** What you'd said when you were interrupted ("Partner, pause"). Goes first when you go on. */
  kept: string;
  problem: string | null;
  setEnabled(on: boolean): void;
  setVoice(voice: string): void;
  setWakeWord(on: boolean): void;
  setSounds(on: boolean): void;
  setAlways(on: boolean): void;
  /** `quietly`: only to wait for "Hey partner". */
  start(quietly?: boolean): Promise<void>;
  /** Ends the conversation. With `always` on it goes back to waiting for "Hey partner". */
  stop(): void;
  /** You typed something while talking: you still hear the reply. */
  type(message: string): void;
  /** Its conversation went off the screen. Not a reason to turn a paused microphone back on. */
  leave(): void;
  /** The big button: interrupt, add something, pause or go on. */
  tap(): void;
}

type Standby = Pick<
  VoiceState,
  "enabled" | "always" | "wakeWord" | "quietly" | "phase" | "awake" | "kept"
>;
export const alwaysOn = (s: Pick<VoiceState, "enabled" | "always" | "wakeWord">): boolean =>
  s.enabled && s.always && s.wakeWord;
/** Between conversations: nothing to show but that it's listening for its name. */
export const onStandby = (s: Standby): boolean =>
  (s.quietly && (s.phase === "starting" || s.phase === "problem")) ||
  (alwaysOn(s) && s.phase === "listening" && !s.awake && !s.kept);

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
/** Since when the agent works on what you said, and when you last heard a voice. */
let since = 0;
let lastWords = 0;
let wordsSaid = 0;
let someoneSpoke = 0;
let ticking: ReturnType<typeof setInterval> | undefined;
let lastBeep = 0;
/** The agent ended or paused the talking in the reply being read. */
let ending: "end" | "pause" | null = null;
/** The reply being read out, which you can interrupt. */
let reply: { then: () => void; byName: boolean } | null = null;
/** What was still to be read when someone interrupted. */
let cut: { text: string; then: () => void; held?: boolean } | null = null;
/** The last reply, for "say that again". */
let lastReply = "";
/** Since when the computer can't be reached, and whether you've been told. */
let gone: { since: number; told: boolean } | null = null;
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
  /** Nobody's talking to Karm: what happens on the screen isn't read out. */
  const resting = () => onStandby(get()) && !question && !awaiting && !cut;

  /** `openFor`: how long you can start talking without "Hey partner". */
  const listen = (openFor = 0) => {
    clearTimeout(idle);
    clearTimeout(dozeOff);
    const { wakeWord } = get();
    if (!alwaysOn(get()))
      idle = setTimeout(
        () => {
          const { phase, hearing, awake } = get();
          if (phase === "listening" && !(hearing && awake)) pause();
        },
        wakeWord ? WAITING_MS : IDLE_MS,
      );
    if (wakeWord && openFor)
      dozeOff = setTimeout(() => {
        if (get().phase === "listening") notForKarm();
      }, openFor);
    const awake = !!openFor || !wakeWord;
    engine?.listen(awake ? false : "name");
    set({ phase: "listening", words: "", hearing: false, awake });
  };

  /** Nothing was said to Karm: wait for "Hey partner", or for the agent if it's at work. */
  const notForKarm = () => {
    if (cut && !cut.held) return readOn(true);
    if (awaiting && !question) return working();
    if (get().awake && get().sounds) engine?.cue("asleep");
    engine?.listen("name");
    set({ words: "", hearing: false, awake: false });
    follow();
  };

  const pause = () => {
    clearTimeout(idle);
    clearTimeout(dozeOff);
    void engine?.deaf(true);
    engine?.type(false);
    set({ phase: "paused", words: "", hearing: false });
  };

  /** Say something; `then` happens unless it was interrupted or more is being said. */
  const say = (text: string, then: () => void) => {
    reply = null;
    if (engine) void engine.deaf();
    utter(text, then);
  };

  /** The same, but someone who starts talking stops it. `byName`: only with "Hey partner". */
  const readOut = (text: string, then: () => void, byName = false) => {
    // More of the same: keep listening to who may be talking already.
    if (!reply || get().phase !== "speaking") engine?.listen(true);
    reply = { then, byName: byName || !!reply?.byName };
    cut = null;
    utter(text, then);
  };

  /** Whoever interrupted wasn't talking to Karm, or has nothing to add. */
  const readOn = (byName = false) => {
    const rest = cut;
    cut = null;
    reply = null;
    if (rest?.text) readOut(rest.text, rest.then, byName);
    else rest?.then();
  };

  const interrupted = (called: string | null) => {
    const then = reply!.then;
    const rest = engine?.unsaid() ?? "";
    cutShort();
    cut = { text: rest, then };
    set({
      phase: "listening",
      hearing: true,
      awake: called !== null || !get().wakeWord || worked() < NEAR_S,
    });
  };

  const utter = (text: string, then: () => void) => {
    const e = engine;
    if (!e) return;
    e.type(false);
    clearTimeout(idle);
    clearTimeout(dozeOff);
    const mine = ++speaking;
    // More of the same reply: the voice is still at the start of it.
    const words = get().phase === "speaking" ? `${get().words} ${text}` : text;
    set({ phase: "speaking", words, hearing: false });
    void e.say(text).then(() => {
      lastWords = Date.now();
      if (engine === e && mine === speaking) {
        reply = null;
        then();
      }
    });
  };

  const worked = () => (Date.now() - since) / 1000;

  const working = () => {
    // Only "Hey partner" counts now, so you can add something without touching anything.
    if (get().wakeWord) engine?.listen("name");
    else void engine?.deaf();
    clearTimeout(idle);
    clearTimeout(dozeOff);
    set({ phase: "working", words: "", hearing: false, awake: false });
    type();
    follow();
  };

  const type = () => {
    const { phase, sounds } = get();
    engine?.type(phase === "working" && sounds && awaiting && !question && !gone, worked());
  };

  /** After something was said: on with the work, or your turn. */
  const goOn = () => {
    if (question)
      return question.byVoice ? listen(ANSWER_MS) : set({ phase: "working", words: "" });
    if (awaiting) return working();
    const ends = ending;
    ending = null;
    if (ends === "end") return get().stop();
    if (ends === "pause") {
      if (!get().wakeWord) return pause();
      if (get().sounds) engine?.cue("asleep");
      return listen();
    }
    listen(OPEN_MS);
  };

  /** Every second: is it time to let you know something? */
  const tick = () => {
    const { phase, hearing, awake, sounds } = get();
    const now = Date.now();
    if (resting()) return;
    if (sounds && phase === "listening" && hearing && awake && now - lastBeep >= BEEP_MS) {
      lastBeep = now;
      engine?.cue("still");
    }
    const free = phase === "working" || (phase === "listening" && !hearing);
    if (gone && !gone.told && free && now - gone.since >= GONE_MS) {
      gone.told = true;
      return say("I've lost the connection to your computer. I'll tell you when it's back.", goOn);
    }
    if (phase !== "working" || !awaiting || question || gone || !sounds) return;
    // Not on top of someone who may be saying "Hey partner".
    if (now - someoneSpoke < 4000) return;
    if (now - Math.max(lastWords, since) < wordsAfter(worked()) * 1000) return;
    const few = fewWords(wordsSaid++, worked());
    // It's when people call it: it mustn't miss its name while it says this.
    if (get().wakeWord) readOut(few, goOn, true);
    else say(few, goOn);
  };

  const connection = (status: string) => {
    if (status === "offline" || status === "connecting")
      gone ??= { since: Date.now(), told: false };
    else if (gone) {
      const { told } = gone;
      gone = null;
      const { phase, hearing } = get();
      if (told && (phase === "working" || (phase === "listening" && !hearing)))
        say("Your computer is connected again.", goOn);
    }
    type();
  };

  const cutShort = () => {
    speaking++;
    reply = cut = null;
    engine?.hush();
    engine?.type(false);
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
    if (phase === "paused" || hearing || resting()) return;

    const ask = s.items.find((it) => open(it) && !asked.has(it.id));
    if (ask && open(ask)) {
      asked.add(ask.id);
      const q = questionFor(ask);
      question = { id: ask.id, byVoice: q.byVoice, tries: 0 };
      cutShort();
      return say(q.text, goOn);
    }
    if (!awaiting || phase === "listening") return;

    const last = s.items.filter((it) => it.kind === "user").at(-1);
    const sent = !(last?.kind === "user" && last.unsent);
    const over = s.status === "ready" && !busy() && sent;
    const text = spokenSoFar(s.items);
    const fresh = sentences(text, Math.min(saidUpTo, text.length), over);
    if (fresh.length) saidUpTo = fresh[fresh.length - 1].end;
    if (over) {
      awaiting = false;
      ending = endsTalking(s.items);
    }
    let toSay = fresh.map((f) => f.text).join(" ");
    if (over && !text && !ending) toSay = insteadOfSpoken(s.items);
    if (toSay) {
      lastReply = over && !fresh.length ? toSay : text.trim() || toSay;
      readOut(toSay, goOn);
    } else if (over && phase !== "speaking") goOn();
  };

  const waitForYou = () => (awaiting ? working() : listen());

  /** You were interrupted: keep what you'd said, and take nothing more down until you're back. */
  const hold = (said: string) => {
    const kept = [get().kept, said].filter(Boolean).join(" ");
    if (cut) cut.held = true; // the rest of the reply waits too
    set({ kept });
    const how = get().wakeWord ? "Say, hey partner, go on." : "Tap to go on.";
    if (!get().wakeWord) {
      pause();
      return void engine?.say(kept ? `Paused. I kept what you said. ${how}` : `Paused. ${how}`);
    }
    say(kept ? `Paused. I kept what you said. ${how}` : "Paused.", () =>
      cut ? listen() : waitForYou(),
    );
  };

  const onTurn = (heard: string) => {
    const { phase, wakeWord, awake, kept } = get();
    if (phase === "listening" && !awake && !question && goesOn(heard)) {
      if (kept) return say("Go on.", () => listen(OPEN_MS));
      if (cut) return readOn();
    }
    if (phase !== "listening" && phase !== "working") return;
    const called = wakeWord ? saidToKarm(heard) : null;
    if (phase === "working" && called === null) return;
    if (called === null && !awake) return notForKarm();
    const text = called ?? heard;
    const command = commandIn(text);
    if (!question) {
      const before = command === "hold" ? "" : saidBeforePause(text);
      if (before !== null) return hold(before);
    }
    if (command === "pause") {
      pause();
      return void engine?.say("Paused. Tap to go on.");
    }
    if (command === "end") {
      awaiting = false;
      question = null;
      return say("Goodbye.", () => get().stop());
    }
    if (!question) {
      if (kept && command === "goOn") return say("Go on.", () => listen(OPEN_MS));
      if (kept && command === "stop") {
        set({ kept: "" });
        return say("All right, forgotten.", goOn);
      }
      if (cut && command === "goOn") return readOn();
      if (cut && command === "stop") {
        // Only the reading: the agent's work isn't what you were hearing.
        const { then } = cut;
        cut = null;
        return then();
      }
      cut = null;
      if (command === "repeat" && lastReply) return readOut(lastReply, goOn);
      if (command === "stop" && awaiting) {
        awaiting = false;
        useAgentStore.getState().stop();
        return say("Stopped.", goOn);
      }
      if (command === "status" && awaiting) {
        const news = insteadOfSpoken(useAgentStore.getState().items);
        return readOut(`I've been working on it for ${minutes(worked())}. ${news}`.trim(), goOn);
      }
    }
    if (called === "")
      return question ? listen(ANSWER_MS) : say(kept ? "Go on." : "Yes?", () => listen(OPEN_MS));
    if (question?.byVoice) {
      const item = useAgentStore.getState().items.find((it) => it.id === question!.id);
      const answer = yesOrNo(text);
      if (item && open(item) && answer !== null) {
        const option = item.options.find((o) => o.kind === (answer ? "allow_once" : "reject_once"));
        question = null;
        useAgentStore.getState().answer(item.id, option?.optionId ?? null);
        awaiting ||= busy();
        return awaiting ? working() : listen(OPEN_MS);
      }
      if (++question.tries >= 2) {
        question.byVoice = false;
        return say("I didn't get that. Please answer on your screen.", () =>
          set({ phase: "working", words: "" }),
        );
      }
      return say("Sorry, was that a yes or a no?", goOn);
    }
    if (!text.trim()) return cut ? readOn() : listen(OPEN_MS);
    const message = kept && command === "send" ? kept : [kept, text].filter(Boolean).join(" ");
    set({ kept: "" });
    if (get().sounds) engine?.cue("sent");
    tell(message);
  };

  /** To the agent, and its reply is read out. */
  const tell = (message: string) => {
    if (!awaiting) {
      since = Date.now();
      wordsSaid = 0;
    }
    awaiting = true;
    ending = null;
    saidUpTo = 0;
    useAgentStore.getState().send(message, { voice: true });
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
      if (get().phase === "off" || onStandby(get()) || wakeLock) return void lock.release();
      wakeLock = lock;
    } catch {
      /* the screen may go off; talking still works until it does */
    }
  };
  const onVisible = () => {
    // The system takes the lock back whenever Karm goes out of sight.
    if (document.visibilityState !== "visible") return;
    letSleep();
    if (!onStandby(get())) void keepAwake();
  };
  const letSleep = () => {
    void wakeLock?.release().catch(() => {});
    wakeLock = null;
  };

  const end = () => {
    clearTimeout(idle);
    clearTimeout(dozeOff);
    unsubscribe?.();
    unsubscribe = null;
    document.removeEventListener("visibilitychange", onVisible);
    clearInterval(ticking);
    gone = null;
    speaking++;
    engine?.close();
    engine = null;
    letSleep();
    awaiting = false;
    question = null;
  };
  const off = () => {
    end();
    set({ phase: "off", words: "", hearing: false, awake: false, kept: "", problem: null });
  };
  const fail = (problem: string) => {
    if (!get().quietly) engine?.cue("problem");
    end();
    set({ phase: "problem", problem, words: "", hearing: false });
  };

  return {
    enabled: read(ENABLED) !== "false",
    voice: VOICES.find((v) => v.id === read(VOICE))?.id ?? VOICES[0].id,
    wakeWord: read(WAKE_WORD) !== "false",
    sounds: read(SOUNDS) !== "false",
    always: read(ALWAYS) === "true",
    quietly: false,
    phase: "off",
    words: "",
    hearing: false,
    awake: false,
    kept: "",
    problem: null,

    setEnabled(on) {
      write(ENABLED, String(on));
      if (!on) off();
      set({ enabled: on });
    },
    setVoice(voice) {
      write(VOICE, voice);
      set({ voice });
    },
    setWakeWord(on) {
      write(WAKE_WORD, String(on));
      const waited = onStandby(get());
      set({ wakeWord: on });
      // It only listened for its name; now it would take down everything.
      if (waited && !on) off();
      else if (get().phase === "listening") listen();
    },
    setAlways(on) {
      const waited = onStandby(get());
      write(ALWAYS, String(on));
      set({ always: on });
      if (waited && !on) off();
      else if (get().phase === "listening" && !get().awake) listen();
    },
    setSounds(on) {
      write(SOUNDS, String(on));
      set({ sounds: on });
      type();
    },

    async start(quietly = false) {
      if (engine) {
        // A tap while it waits for its name.
        const waited = !quietly && onStandby(get());
        if (waited) set({ quietly: false });
        if (waited && get().phase === "listening") listen(OPEN_MS);
        return;
      }
      set({ quietly, phase: "starting", problem: null, words: "", hearing: false });
      awaiting = false;
      question = null;
      saidUpTo = 0;
      asked = new Set();
      lastReply = "";
      ending = null;
      reply = cut = null;
      set({ kept: "" });
      lastWords = Date.now();
      /** "Hey partner" was heard in this turn, and you've been told so. */
      let named = false;
      const mine = engineFor.make({
        onSpeech: () => {
          someoneSpoke = Date.now();
          // It may not be for Karm.
          if (get().phase === "working" || get().phase === "speaking") return;
          clearTimeout(dozeOff);
          set({ hearing: true });
        },
        onWords: (heard) => {
          const { wakeWord } = get();
          const called = wakeWord ? saidToKarm(heard) : null;
          if (get().phase === "speaking") {
            if (!reply || (reply.byName && called === null) || !interrupts(heard, get().words))
              return;
            interrupted(called);
          }
          const { awake } = get();
          if (called !== null) {
            mine.type(false);
            // It has its own sound when it wasn't listening yet.
            if (get().awake && !named && get().sounds) mine.cue("recording");
            named = true;
            set({ phase: "listening", hearing: true, words: called, awake: true });
          } else if (get().phase === "working") someoneSpoke = Date.now();
          else if (awake) set({ words: heard });
          // At once: whoever interrupted you is already talking.
          if (!get().awake || question) return;
          const said = called ?? heard;
          const before = commandIn(said) === "hold" ? "" : saidBeforePause(said);
          if (before !== null) hold(before);
        },
        onTurn: (heard) => {
          named = false;
          onTurn(heard);
        },
        onProblem: (message) => {
          if (engine === mine) fail(message);
        },
      });
      engine = mine;
      document.addEventListener("visibilitychange", onVisible);
      if (!quietly) void keepAwake();
      try {
        await mine.start(get().voice);
      } catch (e) {
        if (engine === mine) fail((e as Error)?.message ?? "Conversation mode couldn't start.");
        return;
      }
      if (engine !== mine) return; // ended meanwhile
      let tab = useAgentStore.getState().activeTabKey;
      unsubscribe = useAgentStore.subscribe((s) => {
        // Another conversation on screen: that's not who you were talking to.
        if (s.activeTabKey !== tab) {
          tab = s.activeTabKey;
          if (!resting()) return get().leave();
        }
        connection(s.status);
        follow();
      });
      ticking = setInterval(tick, 1000);
      let recording = false;
      let waiting = quietly;
      const unbeep = useVoiceStore.subscribe((state) => {
        const { phase, awake, sounds } = state;
        if (waiting !== onStandby(state)) {
          waiting = !waiting;
          if (waiting) letSleep();
          else void keepAwake();
        }
        const now = phase === "listening" && awake;
        if (now && !recording && sounds) {
          lastBeep = Date.now();
          mine.cue("recording");
        }
        recording = now;
      });
      const unfollow = unsubscribe;
      unsubscribe = () => {
        unbeep();
        unfollow();
      };
      connection(useAgentStore.getState().status);
      listen(get().quietly ? 0 : OPEN_MS);
      set({ quietly: false });
      follow();
    },

    stop() {
      const { phase } = get();
      if (!alwaysOn(get()) || !engine || phase === "starting") return off();
      if (resting()) return;
      cutShort();
      awaiting = false;
      question = ending = null;
      set({ kept: "" });
      if (get().sounds && phase !== "paused") engine.cue("asleep");
      listen();
    },

    type(message) {
      const { phase } = get();
      const talking = phase === "listening" || phase === "working" || phase === "speaking";
      // Paused, or it's asking permission: that stays as it is.
      if (!talking || question) return useAgentStore.getState().send(message);
      cutShort();
      tell(message);
    },

    leave() {
      if (get().phase === "paused" && alwaysOn(get())) {
        awaiting = false;
        question = ending = null;
        set({ kept: "" });
      } else get().stop();
    },

    tap() {
      switch (get().phase) {
        case "speaking":
          cutShort();
          // Cutting off a question still leaves it to be answered.
          if (question && !question.byVoice) set({ phase: "working", words: "" });
          else listen(OPEN_MS);
          break;
        case "working":
          if (question && !question.byVoice) return;
          listen(OPEN_MS);
          break;
        case "listening":
          if (awaiting && !question) working();
          else pause();
          break;
        case "paused":
          cutShort();
          listen(OPEN_MS);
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
