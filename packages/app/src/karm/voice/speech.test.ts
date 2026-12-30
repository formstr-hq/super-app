// @vitest-environment node
/**
 * The real models: say a sentence, then listen to it. Needs public/voice
 * (`pnpm voice-files`, also part of every build); skipped without it.
 */
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { beforeAll, describe, expect, it } from "vitest";

import { loadModels, type Models } from "./files";
import { Framer, joined, TurnListener } from "./hearing";
import { interrupts } from "./interruption";
import { typing } from "./meanwhile";
import { VOICE_RATE } from "./rate";
import { saidBeforePause, saidToKarm } from "./wakeWord";

const dir = resolve(process.cwd(), "public/voice");
const bare = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, "")
    .replace(/\s+/g, " ")
    .trim();

/** Share of words that came through, in order. */
function likeness(a: string, b: string): number {
  const x = bare(a).split(" ");
  const y = bare(b).split(" ");
  const best = x.map(() => new Array<number>(y.length).fill(0));
  for (let i = 0; i < x.length; i++)
    for (let j = 0; j < y.length; j++)
      best[i][j] =
        x[i] === y[j]
          ? 1 + (best[i - 1]?.[j - 1] ?? 0)
          : Math.max(best[i - 1]?.[j] ?? 0, best[i]?.[j - 1] ?? 0);
  return best[x.length - 1][y.length - 1] / Math.max(x.length, y.length);
}

describe.skipIf(!existsSync(resolve(dir, "nano.onnx")))("speech, with the real models", () => {
  const models = {} as Record<"nano" | "pico", Models>;
  beforeAll(async () => {
    const get = async (name: string) => {
      const b = readFileSync(resolve(dir, name));
      return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
    };
    models.nano = await loadModels(get, "nano", "eleanor");
    models.pico = await loadModels(get, "pico", "eleanor");
  }, 60_000);

  async function heard(size: "nano" | "pico", ...turns: string[]) {
    const { speaker, detector, transcriber } = models[size];
    const out: string[] = [];
    let words = 0;
    const listener = new TurnListener(detector, transcriber, {
      onSpeech() {},
      onWords: () => void words++,
      onTurn: (t) => void out.push(t),
    });
    const framer = new Framer(VOICE_RATE);
    for (const turn of turns) {
      const parts: Float32Array[] = [];
      for await (const p of speaker.say(turn)) parts.push(p);
      // A quiet room isn't silence.
      const sound = joined([...parts, new Float32Array(VOICE_RATE * 2)]).map(
        (v) => v + (Math.random() - 0.5) * 0.004,
      );
      for (const frame of framer.add(sound)) await listener.hear(frame);
    }
    return { out, words };
  }

  it.each([
    ["nano", "I fixed the login problem, and all the tests pass now."],
    ["nano", "Can you look at the pull request and tell me what is still missing?"],
    ["pico", "There are two choices here. The first one is faster, but it needs a new server."],
    ["pico", "I would merge it today and look at the settings page tomorrow."],
  ] as const)(
    "%s says something that's heard right: %s",
    async (size, text) => {
      const { out } = await heard(size, text);
      console.log(size, JSON.stringify(out));
      expect(out).toHaveLength(1);
      expect(likeness(text, out[0])).toBeGreaterThan(0.85);
    },
    30_000,
  );

  it("tells two turns apart and ignores noise", async () => {
    const { out } = await heard(
      "pico",
      "Please run the tests again.",
      "Now open the settings page.",
    );
    console.log(JSON.stringify(out));
    expect(out).toHaveLength(2);
    const { detector, transcriber } = models.pico;
    const events: string[] = [];
    const l = new TurnListener(detector, transcriber, {
      onSpeech: () => void events.push("speech"),
      onWords: () => void events.push("words"),
      onTurn: () => void events.push("turn"),
    });
    for (let i = 0; i < 200; i++)
      await l.hear(new Float32Array(512).map(() => (Math.random() - 0.5) * 0.1));
    expect(events).toEqual([]);
  }, 30_000);

  it("hears that you were interrupted", async () => {
    const { out } = await heard("nano", "Can you open the settings page and then. partner, pause.");
    console.log(JSON.stringify(out));
    expect(saidBeforePause(out[0])).toMatch(/^can you open the settings page/i);
  }, 30_000);

  it("is interrupted by someone talking, not by itself, a hum or a yes", async () => {
    const { speaker, detector, transcriber } = models.nano;
    const say = async (text: string) => {
      const parts: Float32Array[] = [];
      for await (const p of speaker.say(text)) parts.push(p);
      return joined(parts);
    };
    const reply =
      "I fixed the login problem, and all the tests pass now. The settings page is next.";
    const own = await say(reply);
    /** The loudspeaker as the microphone gets it, and someone a second later. */
    const heardOver = async (someone: Float32Array | null, echo: number) => {
      const heard: string[] = [];
      const l = new TurnListener(
        detector,
        transcriber,
        { onSpeech() {}, onWords: (t) => void heard.push(t), onTurn() {} },
        undefined,
        true,
      );
      l.reset();
      const sound = new Float32Array(own.length + VOICE_RATE).map(
        (_, i) =>
          (own[i] ?? 0) * echo + (someone?.[i - VOICE_RATE] ?? 0) + (Math.random() - 0.5) * 0.004,
      );
      for (const f of new Framer(VOICE_RATE).add(sound)) await l.hear(f);
      return { heard, stops: heard.some((t) => interrupts(t, reply)) };
    };
    const results = {
      itself: await heardOver(null, 0.5),
      yes: await heardOver(await say("Yes, okay."), 0.02),
      hum: await heardOver(await say("Hmm."), 0.02),
      question: await heardOver(await say("Which branch did you change?"), 0.02),
      name: await heardOver(await say("Hey partner, what about Android?"), 0.02),
      wait: await heardOver(await say("Wait, stop."), 0.02),
    };
    console.log(JSON.stringify(results));
    expect(Object.values(results).map((x) => x.stops)).toEqual([
      false,
      false,
      false,
      true,
      true,
      true,
    ]);
  }, 60_000);

  it("isn't bothered by its own typing", async () => {
    const { speaker, detector, transcriber } = models.nano;
    const listen = async (sound: Float32Array) => {
      const out: string[] = [];
      const l = new TurnListener(detector, transcriber, {
        onSpeech() {},
        onWords() {},
        onTurn: (t) => void out.push(t),
      });
      l.reset();
      for (const f of new Framer(VOICE_RATE).add(sound)) await l.hear(f);
      return out;
    };
    const keys = typing(VOICE_RATE, 12);
    expect((await listen(keys)).filter((t) => saidToKarm(t) !== null)).toEqual([]);
    const parts: Float32Array[] = [];
    for await (const p of speaker.say("Hey partner, open the settings page.")) parts.push(p);
    const said = joined([...parts, new Float32Array(VOICE_RATE * 2)]);
    // As loud as it's played: worse than any microphone would get it.
    const [text] = await listen(
      said.map((v, i) => v + (i < said.length - VOICE_RATE * 1.9 ? keys[i] : 0)),
    );
    console.log(JSON.stringify(text));
    expect(bare(saidToKarm(text) ?? "")).toBe("open the settings page");
  }, 30_000);

  it("hears its own name", async () => {
    const { out } = await heard(
      "nano",
      "Hey partner, open the settings page.",
      "I will call you later. Hey partner, what is still missing?",
      "I will call them later today.",
    );
    console.log(JSON.stringify(out));
    expect(out.map((t) => saidToKarm(t) && bare(saidToKarm(t)!))).toEqual([
      "open the settings page",
      "what is still missing",
      null,
    ]);
  }, 30_000);

  it("hears its own name while it's still being said", async () => {
    const { speaker, detector, transcriber } = models.nano;
    const wokeAt = async (text: string) => {
      const parts: Float32Array[] = [];
      for await (const p of speaker.say(text)) parts.push(p);
      let at = 0;
      let woke: number | null = null;
      const l = new TurnListener(
        detector,
        transcriber,
        {
          onSpeech() {},
          onWords: (t) => void (saidToKarm(t) !== null && (woke ??= at)),
          onTurn() {},
        },
        undefined,
        "name",
      );
      l.reset();
      const said = joined(parts);
      const sound = joined([said, new Float32Array(VOICE_RATE * 2)]).map(
        (v) => v + (Math.random() - 0.5) * 0.004,
      );
      for (const f of new Framer(VOICE_RATE).add(sound)) {
        at += f.length / 16_000;
        await l.hear(f);
      }
      return woke === null ? null : woke - said.length / VOICE_RATE;
    };
    // Before the sentence is over, instead of half a second after it.
    expect(await wokeAt("Hey partner, run the tests.")).toBeLessThan(-0.5);
    expect(await wokeAt("The party starts at nine, hey, pass me the part number.")).toBeNull();
  }, 30_000);

  it("says words that aren't in the dictionary", async () => {
    const { out } = await heard("nano", "Kevin renamed the zorbinator file, version 2.14.");
    console.log(JSON.stringify(out));
    expect(out[0]).toMatch(/kevin/i);
    expect(out[0]).toMatch(/fourteen|14|one four/i);
  }, 30_000);
});
