import { beforeEach, describe, expect, it, vi } from "vitest";

import { useAgentStore, type AgentItem } from "../agentStore";

import type { Engine, EngineEvents } from "./engine";
import { engineFor, useVoiceStore } from "./voiceStore";

/** Says things at once when told to, and hears what the test says. */
class PretendEngine implements Engine {
  listening = false;
  said: string[] = [];
  eager = false;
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
  listen(eager = false) {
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

describe("waiting for “Hey Karm”", () => {
  beforeEach(async () => {
    voice().stop();
    voice().setWakeWord(true);
    await voice().start();
  });
  /** Send one message and hear its reply, so nobody has just tapped. */
  const oneTurn = async () => {
    engine.hear("Fix it");
    writes("<spoken>Fixed.</spoken>");
    done();
    await engine.finishSaying();
    send.mockClear();
  };

  it("takes what you say right after the tap, then only after “Hey Karm”", async () => {
    engine.hear("Fix it");
    expect(send).toHaveBeenCalledWith("Fix it", { voice: true });
    writes("<spoken>Fixed.</spoken>");
    done();
    await engine.finishSaying();
    send.mockClear();

    engine.events.onSpeech();
    engine.events.onWords("And many people have to go.");
    expect(voice().words).toBe(""); // not shown either
    engine.events.onTurn("And many people have to go.");
    expect(send).not.toHaveBeenCalled();
    expect(voice().phase).toBe("listening");
    engine.hear("See you. Hey, calm, run the tests.");
    expect(send).toHaveBeenCalledWith("run the tests.", { voice: true });
  });

  it("answers to its name alone, and forgets it if nothing follows", async () => {
    await oneTurn();
    engine.hear("Hey karm");
    expect(engine.said.at(-1)).toBe("Yes?");
    await engine.finishSaying();
    expect(voice().awake).toBe(true);
    engine.hear("Run the tests");
    expect(send).toHaveBeenCalledWith("Run the tests", { voice: true });
    done();
    await engine.finishSaying();

    vi.useFakeTimers();
    voice().tap();
    voice().tap();
    expect(voice().awake).toBe(true);
    vi.advanceTimersByTime(10_000);
    expect(voice()).toMatchObject({ phase: "listening", awake: false });
    vi.useRealTimers();
  });

  it("doesn't take someone else's yes for permission", async () => {
    engine.hear("Run the tests");
    asks("npm test");
    expect(engine.said.at(-1)).toMatch(/hey Karm, yes/);
    await engine.finishSaying();
    engine.hear("Yes.");
    engine.hear("Yeah.");
    engine.hear("Sure.");
    expect(answer).not.toHaveBeenCalled();
    engine.hear("Hey Karm, yes.");
    expect(answer).toHaveBeenCalledWith(expect.any(String), "once");
  });

  it("pauses and ends when told to", async () => {
    await oneTurn();
    engine.hear("Goodbye.");
    expect(voice().phase).toBe("listening"); // to someone else
    engine.hear("Hey Karm, stop listening.");
    expect(voice().phase).toBe("paused");
    expect(engine.released).toBe(true);
    voice().tap();
    engine.hear("Hey Karm, goodbye.");
    expect(engine.said.at(-1)).toBe("Goodbye.");
    await engine.finishSaying();
    expect(voice().phase).toBe("off");
    expect(engine.closed).toBe(true);
    expect(send).not.toHaveBeenCalled();
  });

  it("goes back to the agent's work when others talk after you tapped to add something", () => {
    vi.useFakeTimers();
    engine.hear("Fix it");
    voice().tap();
    vi.advanceTimersByTime(10_000);
    expect(voice().phase).toBe("working");
    vi.useRealTimers();
  });

  it("lets go of the microphone in the end, however much others talk", () => {
    vi.useFakeTimers();
    voice().tap();
    voice().tap();
    vi.advanceTimersByTime(10_000);
    for (let i = 0; i < 30; i++) {
      if (voice().phase === "listening") engine.hear("Blah blah.");
      vi.advanceTimersByTime(60_000);
    }
    expect(voice().phase).toBe("paused");
    vi.useRealTimers();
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
    expect(engine.cues.at(-1)).toBe("yours");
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

  it("hears “Hey Karm” while it works, and nothing else", () => {
    engine.hear("Shall we have lunch?");
    expect(voice().phase).toBe("working");
    engine.hear("Hey Karm, and the docs too.");
    expect(send).toHaveBeenCalledExactlyOnceWith("and the docs too.", { voice: true });
    expect(voice().phase).toBe("working");
  });

  it("tells how it's going, stops the work, and repeats itself", async () => {
    vi.advanceTimersByTime(15_000);
    writes("I found the cause. Now fixing it.");
    engine.hear("Hey Karm, how's it going?");
    expect(engine.said.at(-1)).toBe(
      "I've been working on it for less than a minute. I found the cause. Now fixing it.",
    );
    await engine.finishSaying();
    writes("<spoken>Half of it is done.</spoken>");
    await engine.finishSaying();
    engine.hear("Hey Karm, say that again.");
    expect(engine.said.slice(-2)).toEqual(["Half of it is done.", "Half of it is done."]);
    await engine.finishSaying();
    engine.hear("Hey Karm, stop.");
    expect(cancel).toHaveBeenCalledOnce();
    expect(engine.said.at(-1)).toBe("Stopped.");
    await engine.finishSaying();
    expect(voice().phase).toBe("listening");
    expect(send).not.toHaveBeenCalled();
  });

  it.each([
    ["end", "off"],
    ["pause", "paused"],
  ])("lets the agent %s the talking, after its last words", async (what, phase) => {
    writes(`<spoken>Talk to you later.</spoken>\n<conversation-${what}/>`);
    done();
    expect(voice().phase).toBe("speaking");
    await engine.finishSaying();
    expect(voice().phase).toBe(phase);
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
    engine.events.onWords("Fix the login and, Karm, pause.");
    // Without waiting for the end of the turn.
    expect(engine.said.at(-1)).toMatch(/^Paused\. I kept what you said/);
    await engine.finishSaying();
    expect(voice()).toMatchObject({ phase: "listening", awake: false, kept: "Fix the login and" });
    engine.hear("Yes mum, I'm coming.");
    expect(send).not.toHaveBeenCalled();
    engine.hear("Car go on.");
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
      engine.events.onWords("Hey Karm, fix the login, Karm, pause.");
      await engine.finishSaying();
    };
    await keep();
    engine.hear("Hey Karm, forget it.");
    expect(voice().kept).toBe("");
    await engine.finishSaying();
    await keep();
    engine.hear("Hey Karm, send it.");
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
    engine.events.onWords("Hello, Karm, pause.");
    await engine.finishSaying();
    vi.advanceTimersByTime(60_000);
    expect(engine.cues).toHaveLength(3);
    vi.useRealTimers();
  });
});

describe("interrupting a reply by voice", () => {
  const interrupt = (text: string) => {
    engine.events.onSpeech();
    engine.events.onWords(text);
  };
  const reading = async (wakeWord: boolean) => {
    voice().stop();
    voice().setWakeWord(wakeWord);
    await voice().start();
    engine.hear("Tell me");
    send.mockClear();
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
    await reading(true);
    interrupt("Dinner is ready, are you coming?");
    expect(voice()).toMatchObject({ phase: "listening", awake: false, words: "" });
    engine.events.onTurn("Dinner is ready, are you coming?");
    expect(send).not.toHaveBeenCalled();
    expect(engine.said.at(-1)).toBe("The tests pass. Shall I merge it?");
    interrupt("In two minutes, I promise.");
    expect(voice().phase).toBe("speaking");
    interrupt("Hey Karm, merge it.");
    engine.events.onTurn("Hey Karm, merge it.");
    expect(send).toHaveBeenCalledExactlyOnceWith("merge it.", { voice: true });
  });

  it("pauses the reply and reads the rest when you're back, or drops it", async () => {
    await reading(true);
    interrupt("Hey Karm, pause.");
    expect(engine.said.at(-1)).toBe("Paused.");
    await engine.finishSaying();
    engine.hear("Hello, who's there?");
    expect(voice().phase).toBe("listening");
    engine.hear("Hey Karm, go on.");
    expect(engine.said.at(-1)).toBe("The tests pass. Shall I merge it?");
    const n = engine.said.length;
    interrupt("Hey Karm, stop.");
    engine.events.onTurn("Hey Karm, stop.");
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
