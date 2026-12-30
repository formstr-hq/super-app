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

const MODE = "(the |this )?(conversation|companion|voice)( mode)?";
const COMMANDS = {
  pause: new RegExp(`^(pause|pause listening|stop listening|pause ${MODE})$`),
  end: new RegExp(
    `^((good ?)?bye|bye bye|exit|(end|exit|close|stop|quit|leave|turn off) ${MODE})$`,
  ),
  /** Only while the agent works. */
  stop: /^(stop|cancel|stop it|cancel that|stop working|never ?mind|forget it)$/,
  repeat:
    /^(repeat|repeat that|say that again|say it again|come again|what did you say|what was that|pardon)$/,
  status:
    /^(status|hows it going|how is it going|how far are you|are you (still )?(there|working)|still there|what are you doing|whats happening|are you done( yet)?)$/,
};
export type Command = keyof typeof COMMANDS;

/**
 * Words Karm acts on itself: at once, also while the agent is busy or can't be
 * reached. Only when they're all that was said; anything else is for the agent,
 * which can end the conversation too.
 */
export function commandIn(text: string): Command | null {
  const said = text
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z\s]/g, " ")
    .replace(/\b(please|now|thanks|thank you)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return (Object.keys(COMMANDS) as Command[]).find((c) => COMMANDS[c].test(said)) ?? null;
}
