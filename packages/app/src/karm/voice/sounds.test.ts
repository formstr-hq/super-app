import { describe, expect, it } from "vitest";

import { sayNumbers } from "./numbers";
import { MAX_SOUNDS, pieces, Sounds } from "./sounds";

const said = (s: string) => sayNumbers(s).replace(/\s+/g, " ").trim();

describe("numbers", () => {
  it.each([
    ["12 of 1,234", "twelve of one thousand two hundred and thirty four"],
    ["in 2026", "in twenty twenty six"],
    ["since 1905 and 2005", "since nineteen oh five and two thousand five"],
    ["97.5% done", "ninety seven point five percent done"],
    ["$1.2M or $5.50", "one point two million dollars or five dollars and fifty cents"],
    ["the 3rd, the 21st", "the third, the twenty first"],
    ["at 9:05", "at nine oh five"],
    ["v1.2.10", "one point two point ten"],
    ["#88 took 350ms", "number eighty eight took three hundred and fifty milliseconds"],
    ["pages 3-5", "pages three to five"],
    ["no numbers, here.", "no numbers, here."],
  ])("%s", (text, spoken) => expect(said(text)).toBe(spoken));
});

describe("sounds", () => {
  const known = Object.fromEntries(
    [..." .,!?…;ˈˌAIOWYabdfhijklmnpstuvwzæðŋɑɔəɐɛɜɡɪɹʃʊʌʒʤʧθᵊᵻT"].map((c, i) => [c, i]),
  );
  const guessed: string[] = [];
  const sounds = new Sounds(
    { the: "ðə", tests: "tˈɛsts", apple: "ˈæpᵊl", store: "stˈɔɹ", agent: "ˈAʤənt", is: "ˈɪz" },
    known,
    { guess: (w) => (guessed.push(w), "X") },
  );
  it("reduces small words and joins 'the' to a vowel", () => {
    expect(sounds.of("The tests.")).toBe("ðə tˈɛsts.");
    expect(sounds.of("the apple is")).toBe("ði ˈæpᵊl ɪz");
  });
  it("spells abbreviations", () => {
    expect(sounds.of("PRs")).toBe("pˈiˈɑɹz");
    expect(sounds.of("npm")).toBe("ˈɛnpˈiˈɛm");
  });
  it("reads file names in words", () => {
    expect(sounds.of("agentStore.ts")).toContain("ˈAʤənt stˈɔɹ");
  });
  it("guesses the rest", () => {
    sounds.of("Zorbinator");
    expect(guessed).toContain("Zorbinator");
  });
  it("says nothing for what can't be said", () => expect(sounds.of("🎉 —")).toBe(""));
  it("cuts long text at spaces", () => {
    const all = pieces("abc ".repeat(300));
    expect(all.every((p) => p.length <= MAX_SOUNDS && !/^ | $/.test(p))).toBe(true);
    expect(all.join(" ")).toBe("abc ".repeat(300).trim());
  });
});
