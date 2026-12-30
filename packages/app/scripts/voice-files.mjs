#!/usr/bin/env node
/**
 * Puts everything conversation mode needs in public/voice, so it ships inside
 * the app and nobody has to download anything. Runs before every build; files
 * are fetched once, at fixed versions, and checked against their checksums.
 *
 *   node scripts/voice-files.mjs
 */
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const app = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(app, "public/voice");
const kept = join(app, "node_modules/.cache/karm-voice");

const HF = "https://huggingface.co";
const NANO = `${HF}/KittenML/kitten-tts-2-nano/resolve/0843ae614780b04e4260c91b601e374c4b81250d`;
const PICO = `${HF}/KittenML/kitten-tts-2-pico/resolve/a5632deac7d92f6178db814d933eba746a97f2dc`;
const EARS = `${HF}/onnx-community/moonshine-base-ONNX/resolve/b1e9b6aae3c3c7298f10c3798393fdf38e8fbbad`;
const VAD = `${HF}/onnx-community/silero-vad/resolve/e71cae966052b992a7eca6b17738916ce0eca4ec`;

/** The voices both sizes have, and the app offers (voice/files.ts). */
const VOICES = ["eleanor", "edith", "otis"];

const sources = {
  "nano.onnx": [
    `${NANO}/kitten_tts_2_nano_en.onnx`,
    "3a63a18b3f5cb1dbd99d7f53cb60fdb995e23a21e98d21f9f32d378668dab98e",
  ],
  "nano.npz": [
    `${NANO}/voices_en.npz`,
    "8dd673489b0130f23dd32d8c8b7cd49cf454cad029eaa6f0cd8c0f386c374e3e",
  ],
  "pico.onnx": [
    `${PICO}/kitten_tts_2_pico_en.onnx`,
    "1968e082b71154a1e0e64ebea01d659b75683729b23869d021e183364dcd338a",
  ],
  "pico.npz": [
    `${PICO}/voices_en.npz`,
    "48496124eef320b70ccf741d871e401889597d5e14e15e6b2116bdc6100f1a0c",
  ],
  "words.json": [
    `${NANO}/g2p/cmu_misaki_us.json`,
    "ae564e1a76df3501058a5ec99d135d016759c9475042fb6c3811374daee1ef04",
  ],
  "guess.safetensors": [
    `${NANO}/g2p/g2p_bart_en_us/model.safetensors`,
    "dc4a02e62d4fcb4bb4097ecf00db89b8e1a12a549a52ab6adfbba220b80a55c5",
  ],
  "sounds.json": [
    `${NANO}/vocab.json`,
    "f96ba7baac25095152c28d9d23bca33685cd7411aad802f9fb1c9a3d2b06d046",
  ],
  "encoder.onnx": [
    `${EARS}/onnx/encoder_model_int8.onnx`,
    "4edb38db96b52ddee5a3b25d2211bb6394f9a9a2d95f67bce0e8c861da018a4d",
  ],
  "decoder.onnx": [
    `${EARS}/onnx/decoder_model_merged_int8.onnx`,
    "45febab0347ffbe1326459e092ae20a2cfda10ca33ab018b3c299247284de61b",
  ],
  "tokenizer.json": [
    `${EARS}/tokenizer.json`,
    "7b913404bdd039af4756783218af4440bc07fb7d6d8258d677e34f95b3ec416f",
  ],
  "speech.onnx": [
    `${VAD}/onnx/model.onnx`,
    "a4a068cd6cf1ea8355b84327595838ca748ec29a25bc91fc82e6c299ccdc5808",
  ],
};

const sum = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** A file's bytes, from the last time if they're still right. */
async function get(name) {
  const [url, want] = sources[name];
  const path = join(kept, name);
  if (existsSync(path)) {
    const bytes = readFileSync(path);
    if (sum(bytes) === want) return bytes;
  }
  let problem;
  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt) await new Promise((r) => setTimeout(r, 2000 * attempt));
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const bytes = Buffer.from(await res.arrayBuffer());
      if (sum(bytes) !== want) throw new Error("it isn't the file we expect (checksum)");
      writeFileSync(`${path}.part`, bytes);
      renameSync(`${path}.part`, path);
      return bytes;
    } catch (e) {
      problem = e;
    }
  }
  throw new Error(`Couldn't get ${name} from ${url}: ${problem?.message}`);
}

/** One array out of an uncompressed .npz (a zip of .npy files), as plain float32s. */
function fromNpz(zip, name) {
  for (let at = 0; zip.readUInt32LE(at) === 0x04034b50; ) {
    const method = zip.readUInt16LE(at + 8);
    let size = zip.readUInt32LE(at + 18);
    const nameLength = zip.readUInt16LE(at + 26);
    const extraLength = zip.readUInt16LE(at + 28);
    const file = zip.toString("utf8", at + 30, at + 30 + nameLength);
    const extra = at + 30 + nameLength;
    // numpy writes zip64 sizes.
    if (size === 0xffffffff) size = Number(zip.readBigUInt64LE(extra + 12));
    const start = extra + extraLength;
    if (file === `${name}.npy`) {
      if (method !== 0) throw new Error(`${file} is compressed`);
      const npy = zip.subarray(start, start + size);
      const header = npy.toString("latin1", 10, 10 + npy.readUInt16LE(8));
      if (!/'<f4'.*'fortran_order': False.*\(510, 256\)/.test(header))
        throw new Error(`${file} isn't what we expect: ${header}`);
      return npy.subarray(10 + npy.readUInt16LE(8));
    }
    at = start + size;
  }
  throw new Error(`No voice ${name}`);
}

mkdirSync(out, { recursive: true });
mkdirSync(kept, { recursive: true });
const names = Object.keys(sources);
const files = Object.fromEntries(
  await Promise.all(names.map(async (name) => [name, await get(name)])),
);
const put = (name, bytes) => {
  const path = join(out, name);
  if (!existsSync(path) || sum(readFileSync(path)) !== sum(bytes)) writeFileSync(path, bytes);
};

for (const name of names) {
  if (name.endsWith(".npz"))
    for (const voice of VOICES)
      put(`${name.replace(".npz", "")}-${voice}.bin`, fromNpz(files[name], voice));
  else if (name === "tokenizer.json") {
    // Only needed to turn numbers into text: a plain list will do.
    const tokenizer = JSON.parse(files[name].toString("utf8"));
    const list = [];
    for (const [text, id] of Object.entries(tokenizer.model.vocab)) list[id] = text;
    for (const t of tokenizer.added_tokens) list[t.id] = ""; // <s>, </s>, …
    put("tokens.json", Buffer.from(JSON.stringify(Array.from(list, (t) => t ?? ""))));
  } else put(name, files[name]);
}

const ort = dirname(createRequire(join(app, "package.json")).resolve("onnxruntime-web/wasm"));
copyFileSync(join(ort, "ort-wasm-simd-threaded.wasm"), join(out, "ort.wasm"));

writeFileSync(
  join(out, "LICENSES.txt"),
  `Karm's conversation mode includes, unchanged except for how the files are packed:

Kitten TTS 2 nano and pico (voices, pronunciation dictionary and word model)
  https://huggingface.co/KittenML - Apache License 2.0
Moonshine base (speech to text)
  https://huggingface.co/onnx-community/moonshine-base-ONNX - MIT, Useful Sensors
Silero VAD (hears when someone speaks)
  https://github.com/snakers4/silero-vad - MIT, Silero Team
ONNX Runtime
  https://github.com/microsoft/onnxruntime - MIT, Microsoft
`,
);
console.log(`voice files ready in ${out}`);
