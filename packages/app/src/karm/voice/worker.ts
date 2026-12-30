/// <reference lib="webworker" />
/** The speech models, off the main thread: listening and speaking never hold up the screen. */
import { loadModels, type Models, type VoiceSize } from "./files";
import { type Eager, Framer, TurnListener } from "./hearing";

export type ToWorker =
  | { type: "load"; size: VoiceSize; voice: string }
  /** Start listening to sound of this rate; answers carry `turn`. */
  | { type: "listen"; turn: number; rate: number; eager: Eager }
  | { type: "deaf" }
  | { type: "sound"; chunk: Float32Array }
  | { type: "say"; id: number; text: string }
  | { type: "hush" };

export type FromWorker =
  | { type: "ready" }
  | { type: "problem"; message: string }
  | { type: "speech"; turn: number }
  | { type: "words"; turn: number; text: string }
  | { type: "turn"; turn: number; text: string }
  | { type: "voice"; id: number; sound: Float32Array }
  | { type: "said"; id: number };

const CACHE = "karm-voice-1";

/** From the app itself; in a browser kept for next time. */
async function getFile(name: string): Promise<ArrayBuffer> {
  const url = new URL(`/voice/${name}`, self.location.href).href;
  const web =
    /^https?:$/.test(self.location.protocol) && !/(^|\.)localhost$/.test(self.location.hostname);
  const cache = web ? await caches.open(CACHE).catch(() => null) : null;
  const kept = await cache?.match(url);
  const res = kept ?? (await fetch(url));
  const copy = cache && !kept ? res.clone() : null;
  const bytes = await res.arrayBuffer();
  // Servers may answer with the app's page for a file that isn't there. The type
  // doesn't tell: the desktop app calls every file it doesn't know HTML.
  const start = new TextDecoder().decode(new Uint8Array(bytes, 0, Math.min(15, bytes.byteLength)));
  if (!res.ok || !bytes.byteLength || /^\s*<(!doctype|html)/i.test(start))
    throw new Error(`Karm's speech file ${name} is missing.`);
  if (cache && copy) await cache.put(url, copy).catch(() => {});
  return bytes;
}

const post = (m: FromWorker, move: Transferable[] = []) => self.postMessage(m, move);

let models: Models | null = null;
let listener: TurnListener | null = null;
let framer: Framer | null = null;
/** Goes up when speech is cut short: what's still to be said is dropped. */
let speech = 0;
let queue: Promise<unknown> = Promise.resolve();

/** One thing at a time, in order: the models can't be shared. */
function next(job: () => Promise<void>): void {
  queue = queue.then(job).catch((e: unknown) => {
    post({ type: "problem", message: e instanceof Error ? e.message : String(e) });
  });
}

self.onmessage = ({ data }: MessageEvent<ToWorker>) => {
  switch (data.type) {
    case "load":
      next(async () => {
        models = await loadModels(getFile, data.size, data.voice);
        post({ type: "ready" });
      });
      break;
    case "listen": {
      const { turn, rate, eager } = data;
      if (!models) return;
      const mine: TurnListener = new TurnListener(
        models.detector,
        models.transcriber,
        {
          onSpeech: () => listener === mine && post({ type: "speech", turn }),
          onWords: (text) => listener === mine && post({ type: "words", turn, text }),
          onTurn: (text) => listener === mine && post({ type: "turn", turn, text }),
        },
        undefined,
        eager,
      );
      listener = mine;
      framer = new Framer(rate);
      next(async () => mine.reset());
      break;
    }
    case "deaf":
      listener = framer = null;
      break;
    case "sound": {
      const to = listener;
      for (const frame of framer?.add(data.chunk) ?? [])
        next(async () => {
          if (to && to === listener) await to.hear(frame);
        });
      break;
    }
    case "say": {
      const mine = speech;
      next(async () => {
        if (mine === speech && models)
          for await (const sound of models.speaker.say(data.text)) {
            if (mine !== speech) break;
            post({ type: "voice", id: data.id, sound }, [sound.buffer]);
          }
        post({ type: "said", id: data.id });
      });
      break;
    }
    case "hush":
      speech++;
      break;
  }
};
