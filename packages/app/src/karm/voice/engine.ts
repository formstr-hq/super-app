/**
 * The microphone, the loudspeaker, and the worker with the speech models.
 * Sound never leaves this device.
 */
import { isPhoneApp } from "../platform";

import type { Eager } from "./hearing";
import { restAfter, typing } from "./meanwhile";
import { VOICE_RATE } from "./rate";
import { sentences } from "./spokenReply";
import type { FromWorker, ToWorker } from "./worker";

export interface EngineEvents {
  onSpeech(): void;
  onWords(text: string): void;
  onTurn(text: string): void;
  /** Something stopped working, in plain words. */
  onProblem(message: string): void;
}

export interface Engine {
  /** Ready to talk: models loaded, microphone allowed. */
  start(voice: string): Promise<void>;
  /** `eager`: someone may interrupt or say "Hey partner", so tell what they say before they pause. */
  listen(eager?: Eager): void;
  /** Stop listening. `release` also lets go of the microphone. */
  deaf(release?: boolean): Promise<void>;
  /** Resolves when it has been said, or was cut short. */
  say(text: string): Promise<void>;
  /** What hasn't been said to the end yet, in whole sentences. */
  unsaid(): string;
  hush(): void;
  /** Sounds of typing, until told to stop. `worked`: for how many seconds already. */
  type(on: boolean, worked?: number): void;
  cue(kind: Cue): void;
  close(): void;
}

/**
 * It's your turn and you're being recorded, and still are; your message is on
 * its way; from now on only "Hey partner" is heard; something's wrong.
 */
export type Cue = "recording" | "still" | "sent" | "asleep" | "problem";
const NOTES: Record<Cue, number[]> = {
  recording: [1000, 1000],
  still: [1000],
  sent: [523, 784],
  asleep: [659, 440],
  problem: [392, 262],
};

function ring(audio: AudioContext, kind: Cue): void {
  NOTES[kind].forEach((pitch, i) => {
    const at = audio.currentTime + 0.02 + i * 0.11;
    const tone = audio.createOscillator();
    const volume = audio.createGain();
    tone.frequency.value = pitch;
    volume.gain.setValueAtTime(0, at);
    const beep = pitch === 1000;
    volume.gain.linearRampToValueAtTime(kind === "still" ? 0.03 : beep ? 0.06 : 0.08, at + 0.012);
    volume.gain.exponentialRampToValueAtTime(0.0001, at + (beep ? 0.09 : 0.22));
    tone.connect(volume).connect(audio.destination);
    tone.start(at);
    tone.stop(at + 0.24);
  });
}

export function canTalk(): boolean {
  return (
    typeof Worker !== "undefined" &&
    typeof AudioWorkletNode !== "undefined" &&
    typeof navigator !== "undefined" &&
    !!navigator.mediaDevices?.getUserMedia
  );
}

function micProblem(e: unknown): Error {
  const name = (e as Error)?.name;
  if (name === "NotAllowedError")
    return new Error("Karm isn't allowed to use the microphone. Allow it in your settings.");
  if (name === "NotFoundError") return new Error("No microphone was found on this device.");
  return new Error("The microphone couldn't be used. Another app may be using it.");
}

export class VoiceEngine implements Engine {
  private worker: Worker | null = null;
  private audio: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private mic: AudioWorkletNode | null = null;
  private closed = false;
  /** The turn being listened to; answers about an earlier one are late. */
  private turn = 0;
  private listening = false;
  private ids = 0;
  private playing = new Set<AudioBufferSourceNode>();
  /** When what's queued ends, in the audio clock. */
  private until = 0;
  private keys: { stop(): void } | null = null;
  private saying = new Map<
    number,
    { text: string; done: () => void; left: number; made: boolean }
  >();
  /** Waiting for the worker. One at a time, so it can listen in between. */
  private toMake: number[] = [];

  constructor(private readonly events: EngineEvents) {}

  async start(voice: string): Promise<void> {
    // Straight from the tap, or the browser keeps it silent.
    const audio = (this.audio = new AudioContext());
    void audio.resume().catch(() => {});
    const worker = (this.worker = new Worker(new URL("./worker.ts", import.meta.url), {
      type: "module",
    }));
    const loaded = new Promise<void>((resolve, reject) => {
      worker.onerror = (e) => reject(new Error(e.message || "The speech models didn't start."));
      worker.onmessage = ({ data }: MessageEvent<FromWorker>) => {
        if (data.type === "ready") resolve();
        else if (data.type === "problem") {
          reject(new Error(data.message));
          this.events.onProblem(data.message);
        } else this.heard(data);
      };
    });
    this.post({ type: "load", size: isPhoneApp() ? "pico" : "nano", voice });
    await Promise.all([loaded, this.openMic()]);
  }

  private async openMic(): Promise<void> {
    const audio = this.audio;
    if (!audio || this.stream) return;
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
    } catch (e) {
      throw micProblem(e);
    }
    const drop = () => stream.getTracks().forEach((t) => t.stop());
    if (this.closed || this.stream) return drop();
    this.stream = stream;
    for (const t of stream.getAudioTracks())
      t.onended = () => {
        if (this.stream === stream)
          this.events.onProblem("The microphone stopped. Start again to go on.");
      };
    if (!this.mic) {
      await audio.audioWorklet.addModule("/karm-mic.js");
      if (this.closed) return drop();
      this.mic = new AudioWorkletNode(audio, "karm-mic", { numberOfOutputs: 1 });
      this.mic.port.onmessage = ({ data }: MessageEvent<Float32Array>) => {
        if (this.listening) this.post({ type: "sound", chunk: data }, [data.buffer]);
      };
      // Some webviews only run what's connected to the loudspeaker. It's silent.
      this.mic.connect(audio.destination);
    }
    this.source = audio.createMediaStreamSource(stream);
    this.source.connect(this.mic);
  }

  private post(m: ToWorker, move: Transferable[] = []): void {
    this.worker?.postMessage(m, move);
  }

  private heard(m: FromWorker): void {
    switch (m.type) {
      case "speech":
        if (this.listening && m.turn === this.turn) this.events.onSpeech();
        break;
      case "words":
        if (this.listening && m.turn === this.turn) this.events.onWords(m.text);
        break;
      case "turn":
        if (this.listening && m.turn === this.turn) this.events.onTurn(m.text);
        break;
      case "voice":
        this.play(m.id, m.sound);
        break;
      case "said": {
        const s = this.saying.get(m.id);
        if (s) s.made = true;
        this.finish(m.id);
        if (this.toMake[0] === m.id) {
          this.toMake.shift();
          this.makeNext();
        }
        break;
      }
    }
  }

  listen(eager: Eager = false): void {
    if (!this.audio) return;
    this.listening = true;
    this.post({ type: "listen", turn: ++this.turn, rate: this.audio.sampleRate, eager });
    if (!this.stream)
      this.openMic().catch((e: Error) => {
        if (!this.closed) this.events.onProblem(e.message);
      });
  }

  async deaf(release = false): Promise<void> {
    this.listening = false;
    this.post({ type: "deaf" });
    if (!release) return;
    this.source?.disconnect();
    this.source = null;
    const stream = this.stream;
    this.stream = null;
    stream?.getTracks().forEach((t) => t.stop());
  }

  async say(text: string): Promise<void> {
    await Promise.all(
      sentences(text, 0, true).map(
        (s) =>
          new Promise<void>((done) => {
            const id = ++this.ids;
            this.saying.set(id, { text: s.text, done, left: 0, made: false });
            this.toMake.push(id);
            if (this.toMake.length === 1) this.makeNext();
          }),
      ),
    );
  }

  private makeNext(): void {
    const id = this.toMake[0];
    const text = this.saying.get(id)?.text;
    if (text) this.post({ type: "say", id, text });
  }

  unsaid(): string {
    return [...this.saying.values()].map((s) => s.text).join(" ");
  }

  private play(id: number, sound: Float32Array): void {
    const s = this.saying.get(id);
    const audio = this.audio;
    if (!s || !audio) return; // cut short
    const buffer = audio.createBuffer(1, sound.length, VOICE_RATE);
    buffer.getChannelData(0).set(sound);
    const node = audio.createBufferSource();
    node.buffer = buffer;
    node.connect(audio.destination);
    // A breath between sentences.
    const at = Math.max(audio.currentTime + 0.03, this.until + 0.15);
    this.until = at + buffer.duration;
    s.left++;
    this.playing.add(node);
    node.onended = () => {
      this.playing.delete(node);
      s.left--;
      this.finish(id);
    };
    node.start(at);
  }

  private finish(id: number): void {
    const s = this.saying.get(id);
    if (!s || !s.made || s.left) return;
    this.saying.delete(id);
    s.done();
  }

  hush(): void {
    this.post({ type: "hush" });
    const cut = [...this.saying.values()];
    this.saying.clear();
    this.toMake = [];
    for (const node of this.playing) {
      node.onended = null;
      node.stop();
    }
    this.playing.clear();
    this.until = 0;
    for (const s of cut) s.done();
  }

  type(on: boolean, worked = 0): void {
    if (on === !!this.keys) return;
    this.keys?.stop();
    this.keys = null;
    const audio = this.audio;
    if (!on || !audio) return;
    const began = Date.now() - worked * 1000;
    let node: AudioBufferSourceNode | undefined;
    let wait: ReturnType<typeof setTimeout>;
    const burst = () => {
      const seconds = 1.5 + Math.random() * 2.5;
      const buffer = audio.createBuffer(1, Math.ceil(VOICE_RATE * seconds), VOICE_RATE);
      buffer.getChannelData(0).set(typing(VOICE_RATE, seconds));
      node = audio.createBufferSource();
      node.buffer = buffer;
      node.connect(audio.destination);
      node.start();
      wait = setTimeout(burst, (seconds + restAfter((Date.now() - began) / 1000)) * 1000);
    };
    wait = setTimeout(burst, 1200);
    this.keys = {
      stop: () => {
        clearTimeout(wait);
        node?.stop();
      },
    };
  }

  cue(kind: Cue): void {
    if (this.audio) ring(this.audio, kind);
  }

  close(): void {
    this.closed = true;
    this.type(false);
    this.hush();
    void this.deaf(true);
    this.worker?.terminate();
    this.worker = null;
    const audio = this.audio;
    this.audio = null;
    // Let a last sound finish.
    setTimeout(() => void audio?.close().catch(() => {}), 600);
  }
}
