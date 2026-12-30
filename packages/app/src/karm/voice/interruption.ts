/** Someone makes a sound while Karm speaks: are they really starting to talk? */
import { saidToKarm } from "./wakeWord";

/** What people say to show they're listening. Nothing to stop for. */
const LISTENING = new Set(
  (
    "a ah aha alright and awesome cool er exactly fair fine go good got great ha haha hey hm huh i interesting " +
    "is it lovely m mhm mm my nice no of oh ok okay on perfect please really right s see so sure thank thanks that " +
    "thats the to true uh uhhuh um well wow yay yeah yep yes you yup"
  ).split(" "),
);
const STOPS = /^(oh |okay |ok |no |hey )*(stop|wait|hold on|hang on|quiet|shush)\b/;

const wordsOf = (text: string) =>
  text
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    // "Hmmmm", "mmm", "aaah"
    .replace(/(\p{L})\1{2,}/gu, "$1")
    .replace(/\bh+m+\b/g, "hm")
    .trim()
    .split(" ")
    .filter(Boolean);

/** Cut off or not quite heard right, it's still the same word: "log" for "login", "paid" for "page". */
function alike(a: string, b: string): boolean {
  let same = 0;
  while (same < a.length && a[same] === b[same]) same++;
  return a === b || same >= 3 || (same >= 2 && Math.abs(a.length - b.length) <= 1);
}

/**
 * `saying` is what Karm is saying: without good echo cancelling the microphone
 * hears that too.
 */
export function interrupts(heard: string, saying: string): boolean {
  if (saidToKarm(heard) !== null && saidToKarm(saying) === null) return true;
  const said = wordsOf(saying);
  const own = (w: string) => said.some((o) => alike(w, o));
  const words = wordsOf(heard);
  if (STOPS.test(words.join(" ")) && !words.every(own)) return true;
  const real = new Set(words.filter((w) => !LISTENING.has(w)));
  const theirs = [...real].filter((w) => !own(w));
  return theirs.length >= 2 && theirs.length > real.size * 0.5;
}
