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

/** Right before one of these words even the odder spellings can only be the name. */
const LOOSELY = String.raw`(?:(?:hey|hay|ha|a)[\s,]*)?["“]?(?:[kc]arma?|kh?earm|kahrm|caram|[ck]arn|corn|calm|carb|car(?: and)?)`;
const followedBy = (words: string) =>
  new RegExp(
    String.raw`(?:^|[^\p{L}\p{N}])${LOOSELY}["”]?[\s,.!-]+(?:${words})(?=["”]?\s*(?:[.,!?]|$))`,
    "iu",
  );
const HOLD = followedBy("pause|paws|hold on");
const GO_ON = followedBy("go on|continue|resume|carry on");

/** "Karm, pause" in the middle of something: what was said before it. Null if it wasn't said. */
export function saidBeforePause(text: string): string | null {
  const m = HOLD.exec(text);
  return (
    m &&
    text
      .slice(0, m.index)
      .replace(/[\s,.;:"“-]+$/, "")
      .trim()
  );
}
/** "Karm, go on", after that. */
export const goesOn = (text: string): boolean => GO_ON.test(text);

const MODE = "(the |this )?(conversation|companion|voice)( mode)?";
const COMMANDS = {
  /** The microphone goes off. */
  pause: new RegExp(`^(stop listening|pause listening|pause ${MODE})$`),
  hold: /^(pause|paws|hold on|wait|one moment|just a moment)$/,
  goOn: /^(go on|continue|resume|carry on)$/,
  send: /^(send|send it|send that|thats it|thats all)$/,
  end: new RegExp(
    `^((good ?)?bye|bye bye|exit|(end|exit|close|stop|quit|leave|turn off) ${MODE})$`,
  ),
  /** The agent's work, or what you were saying. */
  stop: /^(stop|cancel|stop it|cancel that|stop working|never ?mind|forget it|start over)$/,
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
