/**
 * "Hey partner" wakes Karm. Everyday words, so Moonshine gets them right, also
 * in noise; it writes something else for "Karm" every time.
 */

const NAME = String.raw`(?:part?ners?|pardners?|partna\w*)`;
/** What it may make of it, right after "hey". */
const NEARLY = String.raw`(?:${NAME}|part (?:no|now|know|her|nah)|pardon)`;
const GAP = String.raw`["”]?[\s,.!-]+`;
const HEY = String.raw`(?:hey|hay|howdy)`;
/** People talk about partners: without "hey" only as a call, at the start of a sentence. */
const CALL = String.raw`(?:(?:^|[^\p{L}\p{N}])${HEY}${GAP}${NEARLY}|^\W*(?:pay|hi|they|k|okay|ok)${GAP}${NAME}|(?:^|[.!?])["“\s]*${NAME}(?=[,.!]|$))`;
const WAKE = new RegExp(String.raw`${CALL}(?![\p{L}\p{N}'’])[\s,.!?:;-]*`, "iu");
/** A short sound can make it write the same thing over and over, cut off at the end. */
const LEFT_OVER = /^(hey|hay)?[\s,]*(pa\w{0,6})?$/i;

/** What's said to Karm after "Hey partner"; "" if that was all, null if it wasn't said. */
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

const followedBy = (words: string) =>
  new RegExp(
    String.raw`(?:^|[^\p{L}\p{N}])(?:${HEY}${GAP}${NEARLY}|${NAME})${GAP}(?:${words})(?=["”]?\s*(?:[.,!?]|$))`,
    "iu",
  );
const HOLD = followedBy("pause|paws|hold on");
const GO_ON = followedBy("go on|continue|resume|carry on");

/** "Partner, pause" in the middle of something: what was said before it. Null if it wasn't said. */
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
/** "Partner, go on", after that. */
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
