/** "Hey Karm": telling what's said to Karm from what's said to someone else. */

/** Moonshine doesn't know the name; these are what it writes for it. */
const NAME = String.raw`(?:k(?:ah|ha|a)rma?|carma?|calm|carb)`;
const WAKE = new RegExp(
  String.raw`(?:^|[^\p{L}\p{N}])(?:hey|hay|okay|ok|k)[\s,.!-]+${NAME}(?![\p{L}\p{N}'’])(?!\s+down\b)[\s,.!?:;-]*`,
  "iu",
);
/** A short sound can make it write the same thing over and over, cut off at the end. */
const LEFT_OVER = /^(hey|hay)?[\s,]*([kc]\w{0,3})?$/i;

/** What's said to Karm after "Hey Karm"; "" if that was all, null if it wasn't said. */
export function saidToKarm(text: string): string | null {
  let rest: string | null = null;
  for (let m = WAKE.exec(text); m; m = WAKE.exec(rest)) {
    const after: string = (rest ?? text).slice(m.index + m[0].length);
    // Only the first one counts, and any that follow it at once.
    if (rest !== null && m.index > 0) break;
    rest = after;
  }
  return rest !== null && LEFT_OVER.test(rest.trim()) ? "" : (rest?.trim() ?? null);
}

const PAUSE = /^(pause|pause listening|stop listening|pause (the )?conversation( mode)?)$/;
const END =
  /^((good ?)?bye|bye bye|exit|(end|exit|close|stop|quit|leave|turn off) (the |this )?conversation( mode)?)$/;

/** Words for Karm itself. Only when they're all that was said. */
export function commandIn(text: string): "pause" | "end" | null {
  const said = text
    .toLowerCase()
    .replace(/[^a-z\s]/g, " ")
    .replace(/\b(please|now|thanks|thank you)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return PAUSE.test(said) ? "pause" : END.test(said) ? "end" : null;
}
