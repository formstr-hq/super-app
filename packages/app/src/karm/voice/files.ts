/** Loads the speech models that ship with Karm (scripts/voice-files.mjs puts them there). */
import { env, InferenceSession } from "onnxruntime-web/wasm";

import { WordGuesser } from "./guess";
import { SpeechDetector, Transcriber } from "./hearing";
import { Sounds } from "./sounds";
import { Speaker } from "./speaking";

/** `pico` is half as much work, for phones. */
export type VoiceSize = "nano" | "pico";

export type GetFile = (name: string) => Promise<ArrayBuffer>;

export interface Models {
  detector: SpeechDetector;
  transcriber: Transcriber;
  speaker: Speaker;
}

export async function loadModels(get: GetFile, size: VoiceSize, voice: string): Promise<Models> {
  env.wasm.numThreads = 1; // more needs headers that app webviews don't send
  env.wasm.wasmBinary = await get("ort.wasm");
  const json = async <T>(name: string) =>
    JSON.parse(new TextDecoder().decode(await get(name))) as T;
  const model = async (name: string) =>
    InferenceSession.create(new Uint8Array(await get(name)), { executionProviders: ["wasm"] });
  // One after the other: a phone may not have room for all the files at once.
  const detector = new SpeechDetector(await model("speech.onnx"));
  const encoder = await model("encoder.onnx");
  const decoder = await model("decoder.onnx");
  const transcriber = new Transcriber(encoder, decoder, await json<string[]>("tokens.json"));
  const known = await json<Record<string, number>>("sounds.json");
  const sounds = new Sounds(
    await json<Record<string, string>>("words.json"),
    known,
    new WordGuesser(await get("guess.safetensors")),
  );
  const speaker = new Speaker(
    await model(`${size}.onnx`),
    sounds,
    known,
    new Float32Array(await get(`${size}-${voice}.bin`)),
  );
  return { detector, transcriber, speaker };
}
