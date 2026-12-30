/** What you hear while the agent works, so you know it's still there without looking. */

/** Somebody typing, for about this long. Quiet, and made here: there's no recording. */
export function typing(rate: number, seconds: number, random = Math.random): Float32Array {
  const out = new Float32Array(Math.ceil(rate * seconds));
  let at = 0.02;
  while (at < seconds - 0.1) {
    const loud = 0.05 + random() * 0.05;
    const pitch = 150 + random() * 90;
    // Down, and softer up again.
    for (const [later, part] of [
      [0, 1],
      [0.055 + random() * 0.03, 0.35],
    ]) {
      const from = Math.floor((at + later) * rate);
      let smooth = 0;
      for (let i = 0; i < rate * 0.04 && from + i < out.length; i++) {
        const t = i / rate;
        smooth += (random() * 2 - 1 - smooth) * 0.45;
        out[from + i] +=
          loud *
          part *
          (smooth * Math.exp(-t / 0.005) +
            0.5 * Math.sin(2 * Math.PI * pitch * t) * Math.exp(-t / 0.009));
      }
    }
    // Words, with a breath between them.
    at += random() < 0.17 ? 0.25 + random() * 0.25 : 0.08 + random() * 0.11;
  }
  return out;
}

/** Quiet between two bits of typing, in seconds: less of it as the work goes on. */
export const restAfter = (worked: number, random = Math.random): number =>
  (worked < 60 ? 2 : worked < 300 ? 6 : 14) * (1 + random());

const SOON = ["Just a moment.", "I'm on it.", "Bear with me.", "Let me see.", "Working on it."];
const LATER = ["Still working on it.", "Still going.", "Still at it.", "Not done yet."];
const NUMBERS = "one two three four five six seven eight nine ten".split(" ");

/** Seconds of quiet before the next few words. */
export const wordsAfter = (worked: number): number => (worked < 60 ? 20 : worked < 300 ? 60 : 180);

export function minutes(worked: number): string {
  const n = Math.floor(worked / 60);
  if (n < 1) return "less than a minute";
  return n === 1 ? "about a minute" : `about ${NUMBERS[n - 1] ?? n} minutes`;
}

/** The `n`th thing to say after working for so many seconds. Only what's true. */
export function fewWords(n: number, worked: number): string {
  if (worked < 60) return SOON[n % SOON.length];
  const still = LATER[n % LATER.length];
  return worked < 120 ? still : `${still} That's ${minutes(worked)} so far.`;
}
