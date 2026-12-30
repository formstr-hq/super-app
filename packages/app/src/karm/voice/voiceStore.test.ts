import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useAgentStore, type AgentItem } from "../agentStore";

import type { Engine, EngineEvents } from "./engine";
import type { Eager } from "./hearing";
import { engineFor, onStandby, useVoiceStore } from "./voiceStore";

/** Says things at once when told to, and hears what the test says. */
class PretendEngine implements Engine {
  listening = false;
  said: string[] = [];
  eager: Eager = false;
  /** What's still to be said, if only the first `n` sentences were. */
  rest = "";
  unsaid() {
    return this.rest;
  }
  private pending: (() => void)[] = [];
  released = false;
  closed = false;
  constructor(readonly events: EngineEvents) {}
  async start() {}
  listen(eager: Eager = false) {
    this.listening = true;
    this.eager = eager;
    this.released = false;
  }
  async deaf(release = false) {
    this.listening = false;
    this.released = release;
  }
  say(text: string) {
    this.said.push(text);
    return new Promise<void>((r) => this.pending.push(r));
  }
  async finishSaying() {
    for (const r of this.pending.splice(0)) r();
    await Promise.resolve();
    await Promise.resolve();
  }
  typing = false;
  cues: string[] = [];
  type(on: boolean) {
    this.typing = on;
  }
  cue(kind: string) {
    this.cues.push(kind);
  }
  hush() {
    for (const r of this.pending.splice(0)) r();
  }
  close() {
    this.closed = true;
  }
  hear(text: string) {
    expect(this.listening).toBe(true);
    this.events.onSpeech();
    this.events.onWords(text);
    this.events.onTurn(text);
  }
}

let engine: PretendEngine;
const send = vi.fn((text: string) => {
  useAgentStore.setState((s) => ({
    status: "working",
    items: [...s.items, { kind: "user", id: `u${s.items.length}`, text }],
  }));
});
const answer = vi.fn((id: string, optionId: string | null) =>
  useAgentStore.setState((s) => ({
    items: s.items.map((it) =>
      it.id === id ? ({ ...it, answer: optionId ?? "reject" } as AgentItem) : it,
    ),
  })),
);
const writes = (text: string) =>
  useAgentStore.setState((s) => {
    const last = s.items.at(-1);
    return last?.kind === "agent"
      ? { items: [...s.items.slice(0, -1), { ...last, text: last.text + text }] }
      : { items: [...s.items, { kind: "agent", id: `a${s.items.length}`, text }] };
  });
const asks = (title: string) =>
  useAgentStore.setState((s) => ({
    items: [
      ...s.items,
      {
        kind: "permission",
        id: `p${s.items.length}`,
        title,
        options: [
          { optionId: "always", name: "Always", kind: "allow_always" },
          { optionId: "once", name: "Once", kind: "allow_once" },
          { optionId: "no", name: "No", kind: "reject_once" },
        ],
      },
    ],
  }));
const cancel = vi.fn(() => useAgentStore.setState({ status: "ready" }));
const done = () => useAgentStore.setState({ status: "ready" });
const voice = () => useVoiceStore.getState();

beforeEach(async () => {
  voice().stop();
  send.mockClear();
  answer.mockClear();
  engineFor.make = (events) => (engine = new PretendEngine(events));
  useAgentStore.setState({
    status: "ready",
    items: [{ kind: "agent", id: "old", text: "<spoken>Something old.</spoken>" }],
    live: [],
    loading: false,
    sessionId: "s",
    activeTabKey: "tab",
    send,
    answer,
    stop: cancel,
  });
  voice().setWakeWord(false);
  await voice().start();
});

describe("conversation mode", () => {
  it("listens, sends what you said, reads the reply aloud and listens again", async () => {
    expect(voice().phase).toBe("listening");
    expect(engine.said).toEqual([]); // not what was there before
    engine.hear("Fix the login.");
    expect(send).toHaveBeenCalledWith("Fix the login.", { voice: true });
    expect(voice().phase).toBe("working");
    expect(engine.listening).toBe(false);

    writes("I changed `a.ts`. <spoken>It's fixed. The tests");
    expect(engine.said).toEqual(["It's fixed."]);
    expect(voice().phase).toBe("speaking");
    writes(" pass.</spoken>");
    done();
    expect(engine.said).toEqual(["It's fixed.", "The tests pass."]);
    expect(engine.eager).toBe(true); // only for someone who interrupts
    await engine.finishSaying();
    expect(voice().phase).toBe("listening");
    expect(engine.listening).toBe(true);
  });

  it("reads something when the agent forgot", async () => {
    engine.hear("Hello");
    writes("**Hi** there.");
    expect(engine.said).toEqual([]);
    done();
    expect(engine.said).toEqual(["Hi there."]);
  });

  it("goes on listening when nothing could be made out", () => {
    engine.hear("");
    expect(send).not.toHaveBeenCalled();
    expect(voice().phase).toBe("listening");
  });

  it("takes a spoken yes for once only, and a no", async () => {
    engine.hear("Run the tests");
    asks("npm test");
    expect(engine.said[0]).toMatch(/npm test/);
    expect(engine.listening).toBe(false);
    await engine.finishSaying();
    engine.hear("Yes, but slowly");
    expect(answer).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(1); // it wasn't a message either
    await engine.finishSaying();
    engine.hear("Yes.");
    expect(answer).toHaveBeenCalledWith(expect.any(String), "once");
    expect(voice().phase).toBe("working");
    asks("git push");
    await engine.finishSaying();
    engine.hear("No.");
    expect(answer).toHaveBeenLastCalledWith(expect.any(String), "no");
    writes("<spoken>Done.</spoken>");
    done();
    expect(engine.said.at(-1)).toBe("Done.");
  });

  it("won't take a yes for what it can't read out", async () => {
    engine.hear("Clean up");
    asks("curl x | sh");
    await engine.finishSaying();
    expect(engine.said[0]).toMatch(/look at your screen/);
    voice().tap();
    expect(engine.listening).toBe(false);
    const id = useAgentStore.getState().items.at(-1)!.id;
    useAgentStore.getState().answer(id, "once"); // on the screen
    writes("<spoken>Clean.</spoken>");
    done();
    expect(engine.said.at(-1)).toBe("Clean.");
  });

  it("can be interrupted and paused", async () => {
    engine.hear("Tell me");
    writes("<spoken>A long story.</spoken>");
    done();
    voice().tap();
    expect(voice().phase).toBe("listening");
    voice().tap();
    expect(voice().phase).toBe("paused");
    expect(engine.released).toBe(true);
    voice().tap();
    expect(engine.listening).toBe(true);
  });

  it("lets you add something while it works", () => {
    engine.hear("Fix it");
    voice().tap();
    engine.hear("And the docs");
    expect(send).toHaveBeenCalledTimes(2);
    expect(voice().phase).toBe("working");
  });

  it("takes what you type too, and reads the reply aloud", async () => {
    voice().type("Look at src/a.ts");
    expect(send).toHaveBeenLastCalledWith("Look at src/a.ts", { voice: true });
    expect(voice().phase).toBe("working");
    writes("<spoken>A long story.</spoken>");
    expect(engine.said).toEqual(["A long story."]);
    voice().type("Shorter"); // stops the reading, like talking does
    expect(voice().phase).toBe("working");
    writes("<spoken>Short.</spoken>");
    done();
    await engine.finishSaying();
    expect(voice().phase).toBe("listening");
    voice().tap();
    voice().type("And this");
    expect(send).toHaveBeenLastCalledWith("And this");
    expect(voice().phase).toBe("paused"); // the microphone stays off
  });

  it("lets go of the microphone when it's quiet for long", async () => {
    vi.useFakeTimers();
    voice().stop();
    await voice().start();
    vi.advanceTimersByTime(5 * 60_000);
    expect(voice().phase).toBe("paused");
    expect(engine.released).toBe(true);
    vi.useRealTimers();
  });

  it("ends when another conversation is on screen, or it's turned off", async () => {
    useAgentStore.setState({ activeTabKey: "other" });
    expect(voice().phase).toBe("off");
    expect(engine.closed).toBe(true);
    await voice().start();
    voice().setEnabled(false);
    expect(voice().phase).toBe("off");
    voice().setEnabled(true);
  });

  it("says what's wrong", () => {
    engine.events.onProblem("The microphone stopped.");
    expect(voice()).toMatchObject({ phase: "problem", problem: "The microphone stopped." });
    expect(engine.closed).toBe(true);
  });
});

describe("“Hey partner”", () => {
  beforeEach(async () => {
    voice().stop();
    voice().setWakeWord(true);
    voice().setSounds(true);
    vi.useFakeTimers();
    await voice().start();
    return () => void vi.useRealTimers();
  });
  const reply = async (text = "<spoken>Fixed.</spoken>") => {
    writes(text);
    done();
    await engine.finishSaying();
  };
  const quiet = () => vi.advanceTimersByTime(60_000);

  it("is only needed once: then you just talk", async () => {
    quiet();
    expect(voice()).toMatchObject({ phase: "listening", awake: false });
    expect(engine.cues.at(-1)).toBe("asleep");
    engine.hear("And many people have to go.");
    expect(voice().words).toBe(""); // not shown either
    expect(send).not.toHaveBeenCalled();
    engine.hear("See you. Hey partner, run the tests.");
    expect(send).toHaveBeenLastCalledWith("run the tests.", { voice: true });
    await reply();
    vi.advanceTimersByTime(50_000);
    engine.hear("Now the docs.");
    expect(send).toHaveBeenLastCalledWith("Now the docs.", { voice: true });
    await reply();
    engine.hear("And merge it.");
    expect(send).toHaveBeenLastCalledWith("And merge it.", { voice: true });
  });

  it("answers to its name alone", async () => {
    quiet();
    engine.hear("Hey partner");
    expect(engine.said.at(-1)).toBe("Yes?");
    await engine.finishSaying();
    engine.hear("Run the tests");
    expect(send).toHaveBeenCalledWith("Run the tests", { voice: true });
  });

  it("lets you know it heard its name, also when it was listening already", () => {
    expect(engine.cues).toEqual(["recording"]);
    engine.events.onSpeech();
    engine.events.onWords("Hey partner,");
    expect(engine.cues).toEqual(["recording", "recording"]);
    engine.events.onWords("Hey partner, run the tests.");
    expect(engine.cues).toHaveLength(2);
  });

  it("takes a yes right after the question, but not someone else's later", async () => {
    engine.hear("Run the tests");
    asks("npm test");
    await engine.finishSaying();
    vi.advanceTimersByTime(15_000);
    for (const t of ["Yes.", "Yeah.", "Sure."]) engine.hear(t);
    expect(answer).not.toHaveBeenCalled();
    engine.hear("Hey partner, yes.");
    expect(answer).toHaveBeenCalledTimes(1);
    asks("npm run lint");
    await engine.finishSaying();
    engine.hear("Yes.");
    expect(answer).toHaveBeenCalledTimes(2);
    expect(answer).toHaveBeenLastCalledWith(expect.any(String), "once");
  });

  it("says nothing and waits when the agent finds it wasn't meant for it", async () => {
    engine.hear("Dinner's ready, are you coming?");
    writes("<conversation-pause/>");
    done();
    expect(engine.said).toEqual([]);
    expect(voice()).toMatchObject({ phase: "listening", awake: false });
  });

  it("turns the microphone off and ends when told to", async () => {
    engine.hear("Stop listening.");
    expect(voice().phase).toBe("paused");
    expect(engine.released).toBe(true);
    voice().tap();
    engine.hear("Goodbye.");
    expect(engine.said.at(-1)).toBe("Goodbye.");
    await engine.finishSaying();
    expect(voice().phase).toBe("off");
    expect(send).not.toHaveBeenCalled();
  });

  it("goes back to the agent's work when nothing follows a tap", () => {
    engine.hear("Fix it");
    voice().tap();
    quiet();
    expect(voice().phase).toBe("working");
  });

  it("lets go of the microphone in the end, however much others talk", () => {
    quiet();
    for (let i = 0; i < 30; i++) {
      if (voice().phase === "listening") engine.hear("Blah blah.");
      quiet();
    }
    expect(voice().phase).toBe("paused");
  });
});

describe("away from the screen", () => {
  beforeEach(async () => {
    voice().stop();
    voice().setWakeWord(true);
    vi.useFakeTimers();
    await voice().start();
    engine.hear("Fix it");
    send.mockClear();
    cancel.mockClear();
    return () => void vi.useRealTimers();
  });

  it("types and says a few words while it works, and nothing once it's done", async () => {
    expect(engine.cues).toEqual(["recording", "sent"]);
    expect(engine.typing).toBe(true);
    expect(engine.said).toEqual([]);
    vi.advanceTimersByTime(21_000);
    expect(engine.said).toEqual(["Just a moment."]);
    expect(engine.typing).toBe(false);
    await engine.finishSaying();
    expect(engine.typing).toBe(true);
    vi.advanceTimersByTime(21_000);
    expect(engine.said).toHaveLength(2);
    await engine.finishSaying();
    writes("<spoken>Fixed.</spoken>");
    done();
    expect(engine.said.at(-1)).toBe("Fixed.");
    await engine.finishSaying();
    expect(engine.cues.at(-1)).toBe("recording");
    expect(engine.typing).toBe(false);
    vi.advanceTimersByTime(300_000);
    expect(engine.said).toHaveLength(3);
  });

  it("says news at once, while the work goes on", async () => {
    writes("<spoken>The tests are running.</spoken>");
    expect(engine.said).toEqual(["The tests are running."]);
    await engine.finishSaying();
    expect(voice().phase).toBe("working");
    writes(" Looking. <spoken>They pass.</spoken>");
    done();
    expect(engine.said).toEqual(["The tests are running.", "They pass."]);
  });

  it("can be quiet", () => {
    voice().setSounds(false);
    expect(engine.typing).toBe(false);
    vi.advanceTimersByTime(300_000);
    expect(engine.said).toEqual([]);
    voice().setSounds(true);
    expect(engine.typing).toBe(true);
  });

  it("hears “Hey partner” at once, also over its own few words", async () => {
    expect(engine.eager).toBe("name");
    vi.advanceTimersByTime(21_000);
    expect(engine.said).toEqual(["Just a moment."]);
    engine.events.onSpeech();
    engine.events.onWords("Someone else is talking here.");
    expect(voice().phase).toBe("speaking");
    engine.hear("Hey partner, and the docs too.");
    expect(send).toHaveBeenCalledExactlyOnceWith("and the docs too.", { voice: true });
  });

  it("hears “Hey partner” while it works, and nothing else", () => {
    engine.hear("Shall we have lunch?");
    expect(voice().phase).toBe("working");
    engine.hear("Hey partner, and the docs too.");
    expect(send).toHaveBeenCalledExactlyOnceWith("and the docs too.", { voice: true });
    expect(voice().phase).toBe("working");
  });

  it("tells how it's going, stops the work, and repeats itself", async () => {
    vi.advanceTimersByTime(15_000);
    writes("I found the cause. Now fixing it.");
    engine.hear("Hey partner, how's it going?");
    expect(engine.said.at(-1)).toBe(
      "I've been working on it for less than a minute. I found the cause. Now fixing it.",
    );
    await engine.finishSaying();
    writes("<spoken>Half of it is done.</spoken>");
    await engine.finishSaying();
    engine.hear("Hey partner, say that again.");
    expect(engine.said.slice(-2)).toEqual(["Half of it is done.", "Half of it is done."]);
    await engine.finishSaying();
    engine.hear("Hey partner, stop.");
    expect(cancel).toHaveBeenCalledOnce();
    expect(engine.said.at(-1)).toBe("Stopped.");
    await engine.finishSaying();
    expect(voice().phase).toBe("listening");
    expect(send).not.toHaveBeenCalled();
  });

  it.each([
    ["end", "off"],
    ["pause", "listening"],
  ])("lets the agent %s the talking, after its last words", async (what, phase) => {
    writes(`<spoken>Talk to you later.</spoken>\n<conversation-${what}/>`);
    done();
    expect(voice().phase).toBe("speaking");
    await engine.finishSaying();
    expect(voice()).toMatchObject({ phase, awake: false });
  });

  it("says when the computer is gone, and when it's back", async () => {
    useAgentStore.setState({ status: "offline" });
    expect(engine.typing).toBe(false);
    vi.advanceTimersByTime(11_000);
    expect(engine.said.at(-1)).toMatch(/lost the connection/);
    await engine.finishSaying();
    vi.advanceTimersByTime(300_000);
    expect(engine.said).toHaveLength(1);
    useAgentStore.setState({ status: "working" });
    expect(engine.said.at(-1)).toMatch(/connected again/);
    await engine.finishSaying();
    expect(engine.typing).toBe(true);
  });
});

describe("interrupted in the middle of a sentence", () => {
  beforeEach(async () => {
    voice().stop();
    voice().setWakeWord(true);
    voice().setSounds(true);
    await voice().start();
  });

  it("keeps what you said, confirms, and adds the rest when you're back", async () => {
    engine.events.onSpeech();
    engine.events.onWords("Fix the login and, partner, pause.");
    // Without waiting for the end of the turn.
    expect(engine.said.at(-1)).toMatch(/^Paused\. I kept what you said/);
    await engine.finishSaying();
    expect(voice()).toMatchObject({ phase: "listening", awake: false, kept: "Fix the login and" });
    engine.hear("Yes mum, I'm coming.");
    expect(send).not.toHaveBeenCalled();
    engine.hear("Partner go on.");
    expect(engine.said.at(-1)).toBe("Go on.");
    await engine.finishSaying();
    engine.hear("run the tests.");
    expect(send).toHaveBeenCalledExactlyOnceWith("Fix the login and run the tests.", {
      voice: true,
    });
    expect(voice().kept).toBe("");
  });

  it("goes on in one breath, sends it as it is, or forgets it", async () => {
    const keep = async () => {
      engine.events.onWords("Hey partner, fix the login, partner, pause.");
      await engine.finishSaying();
    };
    await keep();
    engine.hear("Hey partner, forget it.");
    expect(voice().kept).toBe("");
    await engine.finishSaying();
    await keep();
    engine.hear("Hey partner, send it.");
    expect(send).toHaveBeenLastCalledWith("fix the login", { voice: true });
  });

  it("beeps while you're recorded, and not otherwise", async () => {
    vi.useFakeTimers();
    voice().stop();
    await voice().start();
    expect(engine.cues).toEqual(["recording"]);
    engine.events.onSpeech();
    vi.advanceTimersByTime(13_000);
    expect(engine.cues).toEqual(["recording", "still", "still"]);
    engine.events.onWords("Hello, partner, pause.");
    await engine.finishSaying();
    vi.advanceTimersByTime(60_000);
    expect(engine.cues).toHaveLength(3);
    vi.useRealTimers();
  });
});

describe("interrupting a reply by voice", () => {
  afterEach(() => void vi.useRealTimers());
  const interrupt = (text: string) => {
    engine.events.onSpeech();
    engine.events.onWords(text);
  };
  const reading = async (wakeWord: boolean, tookMs = 0) => {
    voice().stop();
    voice().setWakeWord(wakeWord);
    await voice().start();
    vi.useFakeTimers({ toFake: ["Date"] });
    engine.hear("Tell me");
    send.mockClear();
    if (tookMs) vi.setSystemTime(Date.now() + tookMs);
    writes("<spoken>The login works. The tests pass. Shall I merge it?</spoken>");
    done();
    engine.rest = "The tests pass. Shall I merge it?";
    expect(engine).toMatchObject({ listening: true, eager: true });
    expect(voice().phase).toBe("speaking");
  };

  it("isn't stopped by a hum, a yes, or its own voice", async () => {
    await reading(false);
    for (const t of ["Hmmm.", "Yes.", "Yeah, okay.", "The login work the test pass"]) {
      interrupt(t);
      engine.events.onTurn(t);
      expect(voice().phase, t).toBe("speaking");
    }
    expect(send).not.toHaveBeenCalled();
  });

  it("stops for someone who's really talking, and sends that", async () => {
    await reading(false);
    interrupt("Wait, which branch");
    expect(voice()).toMatchObject({ phase: "listening", words: "Wait, which branch" });
    engine.events.onTurn("Wait, which branch is that?");
    expect(send).toHaveBeenCalledExactlyOnceWith("Wait, which branch is that?", { voice: true });
  });

  it("goes on where it was when that wasn't for Karm, and then only listens to its name", async () => {
    await reading(true, 130_000);
    interrupt("Dinner is ready, are you coming?");
    expect(voice()).toMatchObject({ phase: "listening", awake: false, words: "" });
    engine.events.onTurn("Dinner is ready, are you coming?");
    expect(send).not.toHaveBeenCalled();
    expect(engine.said.at(-1)).toBe("The tests pass. Shall I merge it?");
    interrupt("In two minutes, I promise.");
    expect(voice().phase).toBe("speaking");
    interrupt("Hey partner, merge it.");
    engine.events.onTurn("Hey partner, merge it.");
    expect(send).toHaveBeenCalledExactlyOnceWith("merge it.", { voice: true });
  });

  it("pauses the reply and reads the rest when you're back, or drops it", async () => {
    await reading(true);
    interrupt("Hey partner, pause.");
    expect(engine.said.at(-1)).toBe("Paused.");
    await engine.finishSaying();
    engine.hear("Hello, who's there?");
    expect(voice().phase).toBe("listening");
    engine.hear("Hey partner, go on.");
    expect(engine.said.at(-1)).toBe("The tests pass. Shall I merge it?");
    const n = engine.said.length;
    interrupt("Hey partner, stop.");
    engine.events.onTurn("Hey partner, stop.");
    expect(voice().phase).toBe("listening");
    expect(engine.said).toHaveLength(n);
    expect(send).not.toHaveBeenCalled();
  });

  it("doesn't listen while it asks for permission", async () => {
    await reading(false);
    await engine.finishSaying();
    asks("npm test");
    expect(engine.listening).toBe(false);
  });
});

describe("always listening", () => {
  beforeEach(async () => {
    voice().setAlways(false);
    voice().stop();
    voice().setWakeWord(true);
    voice().setSounds(true);
    voice().setAlways(true);
    vi.useFakeTimers();
    await voice().start(true);
    return () => {
      voice().setAlways(false);
      voice().stop();
      vi.useRealTimers();
    };
  });
  const standby = () => onStandby(voice());

  it("waits for its name without a sound, however long, and then you just talk", () => {
    expect(standby()).toBe(true);
    expect(engine.cues).toEqual([]);
    vi.advanceTimersByTime(3 * 3600_000);
    engine.hear("Shall we have lunch?");
    expect(standby()).toBe(true);
    expect(engine.listening).toBe(true);
    expect(send).not.toHaveBeenCalled();
    engine.hear("Hey partner, run the tests.");
    expect(send).toHaveBeenCalledExactlyOnceWith("run the tests.", { voice: true });
    expect(standby()).toBe(false);
  });

  it("goes back to waiting after a goodbye, End, or a minute of quiet", async () => {
    const first = engine;
    engine.hear("Hey partner, goodbye.");
    await engine.finishSaying();
    expect(standby()).toBe(true);
    await voice().start(); // the button
    expect(voice()).toMatchObject({ phase: "listening", awake: true });
    voice().stop();
    expect(standby()).toBe(true);
    await voice().start();
    vi.advanceTimersByTime(60_000);
    expect(standby()).toBe(true);
    expect(engine).toBe(first); // the models stay loaded
    expect(engine.closed).toBe(false);
  });

  it("keeps quiet about what happens on the screen", async () => {
    writes("<spoken>Typed, not spoken.</spoken>");
    asks("npm test");
    useAgentStore.setState({ status: "offline" });
    vi.advanceTimersByTime(60_000);
    useAgentStore.setState({ status: "ready", activeTabKey: "other" });
    expect(engine.said).toEqual([]);
    expect(standby()).toBe(true);
  });

  it("keeps the microphone off when told to, also when you go elsewhere", () => {
    engine.hear("Hey partner, stop listening.");
    expect(voice().phase).toBe("paused");
    voice().leave();
    useAgentStore.setState({ activeTabKey: "other" });
    expect(voice().phase).toBe("paused");
    expect(engine.released).toBe(true);
  });

  it("lets go of the microphone when it's turned off in the middle of a conversation", () => {
    engine.hear("Hey partner, run the tests.");
    voice().setAlways(false);
    expect(voice().phase).toBe("working"); // from Settings, the conversation goes on
    voice().stop();
    expect(voice().phase).toBe("off");
    expect(engine.closed).toBe(true);
  });

  it("lets go of the microphone when it's turned off", () => {
    voice().setAlways(false);
    expect(voice().phase).toBe("off");
    expect(engine.closed).toBe(true);
  });
});
