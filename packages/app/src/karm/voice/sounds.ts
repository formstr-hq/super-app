/** English text to the sounds Kitten TTS was trained on (misaki's alphabet). English only. */
import { sayNumbers } from "./numbers";

const LETTER: Record<string, string> = {
  a: "ˈA",
  b: "bˈi",
  c: "sˈi",
  d: "dˈi",
  e: "ˈi",
  f: "ˈɛf",
  g: "ʤˈi",
  h: "ˈAʧ",
  i: "ˈI",
  j: "ʤˈA",
  k: "kˈA",
  l: "ˈɛl",
  m: "ˈɛm",
  n: "ˈɛn",
  o: "ˈO",
  p: "pˈi",
  q: "kjˈu",
  r: "ˈɑɹ",
  s: "ˈɛs",
  t: "tˈi",
  u: "jˈu",
  v: "vˈi",
  w: "dˈʌbᵊlju",
  x: "ˈɛks",
  y: "wˈI",
  z: "zˈi",
};

/** Words of our trade that the dictionary lacks or says differently. */
const OURS: Record<string, string> = {
  karm: "kˈɑɹm",
  formstr: "fˈɔɹmstəɹ",
  nostr: "nˈɑstəɹ",
  opencode: "ˈOpənkˌOd",
  json: "ʤˈAsən",
  async: "ˈAsˌɪŋk",
  sql: "sˈikwᵊl",
  repo: "ɹˈipO",
  kubernetes: "kˌubəɹnˈɛtiz",
  // Said lightly inside a sentence.
  a: "ɐ",
  an: "ɐn",
  and: "ænd",
  of: "ʌv",
};
const LIGHT = new Set(
  "the to of and in on at for from by with as is are was were be been it its it's that this these those or but if than then your you i'm i my we our can could would should will has have had do does".split(
    " ",
  ),
);
const VOWEL_SOUND = /^[ˈˌ]?[AIOWYæɑɔəɐɛɜɪʊʌiuᵻ]/;

export interface Speller {
  guess(word: string): string;
}

export class Sounds {
  constructor(
    private readonly dictionary: Record<string, string>,
    /** Which sounds the voice knows. */
    private readonly known: Record<string, number>,
    private readonly speller: Speller,
  ) {}

  private look(word: string): string | undefined {
    const own = (from: Record<string, string>) =>
      Object.prototype.hasOwnProperty.call(from, word) ? from[word] : undefined;
    return own(OURS) ?? own(this.dictionary);
  }

  private word(raw: string): string {
    const lower = raw.toLowerCase();
    const found = this.look(lower);
    if (found) return LIGHT.has(lower) ? found.replace(/[ˈˌ]/g, "") : found;
    if (lower.endsWith("'s")) {
      const stem = this.word(raw.slice(0, -2));
      return stem + (/[ptkfθ]$/.test(stem) ? "s" : /[szʃʒʧʤ]$/.test(stem) ? "ᵻz" : "z");
    }
    // PR, CLI, npm: said letter by letter. PRs too.
    const letters = raw.replace(/s$/, "");
    if (/^[A-Z]{2,5}$/.test(letters) || /^[a-z]{2,3}$/.test(raw) || !/[aeiouy]/i.test(raw)) {
      const plural = letters !== raw && /^[A-Z]+$/.test(letters);
      return (
        [...(plural ? letters : raw).toLowerCase()].map((c) => LETTER[c] ?? "").join("") +
        (plural ? "z" : "")
      );
    }
    return this.speller.guess(raw);
  }

  /** Text as sounds, with the marks the voice uses for its melody. */
  of(text: string): string {
    const plain = sayNumbers(
      text
        .normalize("NFKC")
        .replace(/[’‘]/g, "'")
        .replace(/https?:\/\/\S+|www\.\S+/g, "a link")
        .replace(/\be\.g\.,?/gi, "for example,")
        .replace(/\bi\.e\.,?/gi, "that is,"),
    )
      .normalize("NFKD")
      .replace(/\p{M}/gu, "")
      // agentStore.ts → agent Store dot ts
      .replace(/([a-z])([A-Z])/g, "$1 $2")
      .replace(/([A-Za-z0-9])\.(?=[A-Za-z])/g, "$1 dot ")
      .replace(/&/g, " and ")
      .replace(/\+/g, " plus ")
      .replace(/=/g, " equals ")
      .replace(/@/g, " at ")
      .replace(/\s+[-–—]+\s+|—/g, ", ")
      .replace(/[:]/g, ",")
      .replace(/-/g, " ");
    const parts = plain.match(/[A-Za-z]+(?:'[A-Za-z]+)*|[.,!?;…]+/g) ?? [];
    let out = "";
    let before = "";
    const said = parts.map((p) => (/^[A-Za-z]/.test(p) ? this.word(p) : p[0]));
    parts.forEach((part, i) => {
      if (!/^[A-Za-z]/.test(part)) {
        if (out && !/[.,!?;…]$/.test(out)) out += part[0];
        return;
      }
      let sound = said[i];
      const lower = part.toLowerCase();
      const vowelNext = VOWEL_SOUND.test(said[i + 1] ?? "");
      if (lower === "the") sound = vowelNext ? "ði" : "ðə";
      else if (lower === "to") sound = vowelNext ? "tʊ" : "tə";
      else if (part === "A" && /^[A-Z]{2,}$/.test(before)) sound = LETTER.a;
      if (sound) out += (out ? " " : "") + sound;
      before = part;
    });
    return [...out].filter((c) => c in this.known).join("");
  }
}

/** The voice was trained on at most about this many sounds at once. */
export const MAX_SOUNDS = 350;

/** One long string of sounds in pieces the voice can say. */
export function pieces(sounds: string): string[] {
  const out: string[] = [];
  let rest = sounds.trim();
  while (rest.length > MAX_SOUNDS) {
    const space = rest.lastIndexOf(" ", MAX_SOUNDS);
    const cut = space > 0 ? space : MAX_SOUNDS;
    out.push(rest.slice(0, cut));
    rest = rest.slice(cut).trim();
  }
  if (rest) out.push(rest);
  return out;
}
