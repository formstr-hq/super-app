/** From words to sound, on this device, with Kitten TTS 2 (English). */
import { type InferenceSession, Tensor } from "onnxruntime-web/wasm";

import { pieces, type Sounds } from "./sounds";

const END = 10;
const STYLE = 256;

export class Speaker {
  constructor(
    private readonly session: InferenceSession,
    private readonly sounds: Sounds,
    private readonly known: Record<string, number>,
    /** A style for every length of text, 256 numbers each. */
    public voice: Float32Array,
  ) {}

  /** Each piece of the text as sound, as soon as it's ready. */
  async *say(text: string): AsyncGenerator<Float32Array> {
    for (const piece of pieces(this.sounds.of(text))) yield await this.piece(piece);
  }

  private async piece(sounds: string): Promise<Float32Array> {
    const ids = [0, ...[...sounds].map((c) => this.known[c]), END, 0];
    const row = Math.min(ids.length - 1, this.voice.length / STYLE - 1);
    const res = await this.session.run({
      input_ids: new Tensor("int64", BigInt64Array.from(ids, BigInt), [1, ids.length]),
      style: new Tensor("float32", this.voice.slice(row * STYLE, (row + 1) * STYLE), [1, STYLE]),
      speed: new Tensor("float32", Float32Array.of(1), [1]),
    });
    const wave = res.waveform.data as Float32Array;
    const lengths = Array.from(res.durations.data as BigInt64Array, Number);
    const total = lengths.reduce((a, b) => a + b, 0);
    // The closing mark is only there to end the melody: cut its sound.
    const perStep = Math.max(1, Math.round(wave.length / Math.max(total, 1)));
    const tail = Math.max(0, lengths[lengths.length - 1] - 1) * perStep;
    const out = wave.slice(0, Math.max(perStep, wave.length - tail));
    const fade = Math.min(120, out.length >> 3);
    for (let i = 0; i < out.length; i++) {
      const edge = Math.min(i, out.length - 1 - i);
      out[i] = Math.max(-1, Math.min(1, out[i])) * (edge < fade ? edge / fade : 1);
    }
    return out;
  }
}
