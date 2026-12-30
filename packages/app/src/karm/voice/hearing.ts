/**
 * From sound to words, on this device: Silero VAD hears when someone speaks,
 * Moonshine (English) writes down what they say.
 */
import { type InferenceSession, Tensor } from "onnxruntime-web/wasm";

export const RATE = 16_000;
/** Silero looks at this much at a time (32 ms), with a bit of what came before. */
export const FRAME = 512;
const CONTEXT = 64;

export class SpeechDetector {
  private state = new Float32Array(2 * 128);
  private context = new Float32Array(CONTEXT);

  constructor(private readonly session: InferenceSession) {}

  reset(): void {
    this.state = new Float32Array(2 * 128);
    this.context = new Float32Array(CONTEXT);
  }

  /** How likely it is that someone speaks in this frame, 0 to 1. */
  async hears(frame: Float32Array): Promise<number> {
    const input = new Float32Array(CONTEXT + FRAME);
    input.set(this.context);
    input.set(frame, CONTEXT);
    this.context = frame.slice(FRAME - CONTEXT);
    const res = await this.session.run({
      input: new Tensor("float32", input, [1, input.length]),
      state: new Tensor("float32", this.state, [2, 1, 128]),
      sr: new Tensor("int64", BigInt64Array.of(BigInt(RATE)), []),
    });
    this.state = Float32Array.from(res.stateN.data as Float32Array);
    return (res.output.data as Float32Array)[0];
  }
}

const START = 1;
const END = 2;
const HEADS = 8;
/** About what a fast speaker says in a second; more means it's going round in circles. */
const TOKENS_PER_SECOND = 7;

export class Transcriber {
  constructor(
    private readonly encoder: InferenceSession,
    private readonly decoder: InferenceSession,
    private readonly tokens: string[],
  ) {}

  async write(sound: Float32Array): Promise<string> {
    // Shorter than this the model can't take.
    const input = sound.length < RATE / 2 ? padded(sound, RATE / 2) : sound;
    const { last_hidden_state: heard } = await this.encoder.run({
      input_values: new Tensor("float32", input, [1, input.length]),
    });
    const pastNames = this.decoder.inputNames.filter((n) => n.startsWith("past_key_values"));
    const size = heard.dims[2] / HEADS;
    let past: Record<string, Tensor> = Object.fromEntries(
      pastNames.map((n) => [n, new Tensor("float32", new Float32Array(0), [0, HEADS, 1, size])]),
    );
    const out: number[] = [];
    const most = Math.ceil((input.length / RATE) * TOKENS_PER_SECOND) + 8;
    let token = START;
    for (let step = 0; step < most; step++) {
      const res = await this.decoder.run({
        input_ids: new Tensor("int64", BigInt64Array.of(BigInt(token)), [1, 1]),
        encoder_hidden_states: heard,
        ...past,
        use_cache_branch: new Tensor("bool", [step > 0], [1]),
      });
      const scores = res.logits.data as Float32Array;
      token = 0;
      for (let i = 1; i < scores.length; i++) if (scores[i] > scores[token]) token = i;
      if (token === END) break;
      out.push(token);
      past = Object.fromEntries(
        pastNames.map((n) => [
          n,
          // What was heard doesn't change: only the first step returns it.
          step > 0 && n.includes(".encoder.")
            ? past[n]
            : res[n.replace("past_key_values", "present")],
        ]),
      );
    }
    return this.text(out);
  }

  private text(ids: number[]): string {
    const bytes: number[] = [];
    const encoder = new TextEncoder();
    for (const id of ids) {
      const t = this.tokens[id] ?? "";
      const byte = /^<0x([0-9A-F]{2})>$/.exec(t);
      if (byte) bytes.push(parseInt(byte[1], 16));
      else bytes.push(...encoder.encode(t.replace(/▁/g, " ")));
    }
    return new TextDecoder().decode(Uint8Array.from(bytes)).trim();
  }
}

function padded(sound: Float32Array, length: number): Float32Array {
  const out = new Float32Array(length);
  out.set(sound);
  return out;
}

export interface TurnTimes {
  /** Quiet for this long: write down what was said so far. */
  pause: number;
  /** Quiet for this long: you're done. */
  done: number;
}
const TIMES: TurnTimes = { pause: 0.5, done: 1.6 };
const STARTS_AT = 0.5;
const ENDS_BELOW = 0.35;
/** Shorter sounds are coughs and clicks. */
const SHORTEST = 0.2;
/** Written down without waiting for a pause: Moonshine is made for short pieces. */
const LONGEST = 18;
/**
 * When someone may be interrupting, what they say is also written down before
 * they pause: after this much speech, and then ever less often.
 */
const EARLY = 0.9;
const LATER = 1.6;
/**
 * Waiting for "Hey partner": two early looks, about when it's been said. Not more,
 * as every look costs battery and this goes on all day; what follows is read at the pause.
 */
const NAME_EARLY = 0.6;
const NAME_UNTIL = 1.2;
/** `true`: someone may be interrupting. "name": only waiting for "Hey partner". */
export type Eager = boolean | "name";
/** Kept from before speech was noticed, so the first sound isn't cut off. */
const BEFORE = 0.35;

export interface TurnEvents {
  /** Someone started speaking. */
  onSpeech(): void;
  /** What's been said so far this turn. */
  onWords(text: string): void;
  /** They've finished; "" if nothing could be made out. */
  onTurn(text: string): void;
}

/**
 * Follows one side of a conversation. What's said is written down in every
 * short pause, so by the time you've clearly finished it's already text.
 */
export class TurnListener {
  private before: Float32Array[] = [];
  private piece: Float32Array[] = [];
  private words: string[] = [];
  private speaking = false;
  /** Frames of speech in this piece, and of quiet since. */
  private voiced = 0;
  private quiet = 0;
  private inTurn = false;
  private early: number;

  constructor(
    private readonly detector: Pick<SpeechDetector, "hears" | "reset">,
    private readonly transcriber: Pick<Transcriber, "write">,
    private readonly events: TurnEvents,
    private readonly times: TurnTimes = TIMES,
    private readonly eager: Eager = false,
  ) {
    this.early = this.firstLook();
  }

  private firstLook(): number {
    return this.eager === "name" ? NAME_EARLY : EARLY;
  }

  reset(): void {
    this.detector.reset();
    this.before = [];
    this.piece = [];
    this.words = [];
    this.speaking = this.inTurn = false;
    this.voiced = this.quiet = 0;
    this.early = this.firstLook();
  }

  async hear(frame: Float32Array): Promise<void> {
    const likely = await this.detector.hears(frame);
    const seconds = (frames: number) => (frames * FRAME) / RATE;
    if (likely >= STARTS_AT) {
      if (!this.speaking) {
        this.speaking = true;
        if (!this.piece.length) this.piece = this.before;
        this.before = [];
      }
      this.voiced++;
      this.quiet = 0;
      if (!this.inTurn && seconds(this.voiced) >= SHORTEST) {
        this.inTurn = true;
        this.events.onSpeech();
      }
    } else if (likely < ENDS_BELOW || !this.speaking) {
      this.speaking = false;
      this.quiet++;
    }

    if (this.piece.length || this.speaking) this.piece.push(frame);
    else {
      this.before.push(frame);
      if (seconds(this.before.length) > BEFORE) this.before.shift();
    }

    if (this.eager && this.speaking && seconds(this.voiced) >= this.early) {
      this.early *= LATER;
      if (this.eager === "name" && this.early > NAME_UNTIL) this.early = Infinity;
      const soFar = await this.transcriber.write(joined(this.piece));
      if (/[\p{L}\p{N}]/u.test(soFar)) this.events.onWords([...this.words, soFar].join(" "));
    }
    const paused = !this.speaking && seconds(this.quiet) >= this.times.pause;
    if (this.piece.length && (paused || seconds(this.piece.length) >= LONGEST))
      await this.writeDown(seconds(this.voiced) >= SHORTEST);
    if (this.inTurn && !this.speaking && seconds(this.quiet) >= this.times.done) {
      const said = this.words.join(" ");
      this.reset();
      this.events.onTurn(said);
    }
  }

  private async writeDown(worthIt: boolean): Promise<void> {
    const sound = joined(this.piece);
    this.piece = [];
    this.voiced = 0;
    this.early = this.firstLook();
    if (!worthIt) return;
    const text = await this.transcriber.write(sound);
    if (!/[\p{L}\p{N}]/u.test(text)) return;
    this.words.push(text);
    this.events.onWords(this.words.join(" "));
  }
}

export function joined(parts: Float32Array[]): Float32Array {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** Turns what the microphone gives, at any rate, into 16 kHz frames. */
export class Framer {
  private rest = new Float32Array(0);
  /** Where the next 16 kHz sample is, in samples of `rest`. */
  private at = 0;
  private frame = new Float32Array(FRAME);
  private filled = 0;

  constructor(private readonly rate: number) {}

  add(chunk: Float32Array): Float32Array[] {
    const input = joined([this.rest, chunk]);
    const step = this.rate / RATE;
    const frames: Float32Array[] = [];
    // The mean over each step also takes out what's too high for 16 kHz.
    while (this.at + Math.max(step, 1) < input.length) {
      let sample: number;
      if (step <= 1) {
        const i = Math.floor(this.at);
        const part = this.at - i;
        sample = input[i] * (1 - part) + input[i + 1] * part;
      } else {
        const from = Math.floor(this.at);
        const to = Math.floor(this.at + step);
        let sum = 0;
        for (let i = from; i < to; i++) sum += input[i];
        sample = sum / (to - from);
      }
      this.frame[this.filled++] = sample;
      this.at += step;
      if (this.filled === FRAME) {
        frames.push(this.frame);
        this.frame = new Float32Array(FRAME);
        this.filled = 0;
      }
    }
    const used = Math.floor(this.at);
    this.rest = input.slice(used);
    this.at -= used;
    return frames;
  }
}
