/** What the agent is asked for, and what's read aloud of its answer. */
import type { AgentItem } from "../agentStore";

/** Goes along with what you said, hidden from the chat (`isBookkeeping`). */
export const VOICE_INTRO = `<karm-voice>
The person is talking with you out loud, through Karm's conversation mode. Their message above was spoken, so expect small mistakes in how it was written down; ask if one could matter. They will HEAR your reply, not read it, and may not be looking at a screen.

Do the work as you normally would. Then end your turn with the reply to be read aloud, between <spoken> and </spoken>. Write it the way you'd say it to a colleague:
- One to four short sentences. What came out of it first, then only what they need to know or decide.
- A summary, not a reading of everything you did. If there's more to see, say what's on the screen.
- Plain English words only: no markdown, lists, code, links, file paths or symbols. Write numbers and abbreviations the way they're said.
- If you need something from them, end with one clear question.

They may be away from the computer, hearing nothing while you work. When it takes more than a minute or so, tell them how it's going at the points that matter: one short sentence of news in its own <spoken> tags, before you carry on. Not for every step.

If they want to stop talking for now, however they put it, end your message with <conversation-end/> after the spoken reply. If they only want you to stop listening for a while, end it with <conversation-pause/>. Never otherwise.

The microphone may also pick up what they say to someone else. If their message clearly wasn't for you, do nothing about it and answer with only <conversation-pause/>. If you're not sure, ask.

What you write outside <spoken> is shown on their screen, never read aloud. If the spoken reply says it all, write nothing else.
</karm-voice>`;

const HIDDEN = /\s*<karm-voice>[\s\S]*?(<\/karm-voice>|$)\s*/g;
/** Some agents replay everything they were sent as one message. */
export const withoutIntro = (text: string): string =>
  text.includes("<karm-voice>") ? text.replace(HIDDEN, "") : text;

const MODE_TAG = /\s*<conversation-(end|pause)\s*\/>\s*$/;
/** Half of that, or of <spoken>, at the end of what's still being written. */
const HALF_A_TAG =
  /<(\/?(s(p(o(k(e(n)?)?)?)?)?)?|c(o(n(v(e(r(s(a(t(i(o(n(-[a-z]*\s*\/?)?)?)?)?)?)?)?)?)?)?)?)?)$/;

/** Did the agent end or pause the talking in its reply, because you asked it to? */
export function endsTalking(items: AgentItem[]): "end" | "pause" | null {
  const last = sinceYou(items)
    .filter((it) => it.kind === "agent")
    .at(-1);
  if (last?.kind !== "agent") return null;
  return (MODE_TAG.exec(last.text)?.[1] as "end" | "pause" | undefined) ?? null;
}

export interface Part {
  spoken: boolean;
  text: string;
}

/** A reply as what's to read and what's said, also while it's still being written. */
export function partsOf(text: string): Part[] {
  const parts: Part[] = [];
  let rest = text.replace(MODE_TAG, "").replace(HALF_A_TAG, "");
  let spoken = false;
  while (rest) {
    const tag = spoken ? "</spoken>" : "<spoken>";
    const at = rest.indexOf(tag);
    const piece = (at < 0 ? rest : rest.slice(0, at)).trim();
    if (piece) parts.push({ spoken, text: piece });
    if (at < 0) break;
    rest = rest.slice(at + tag.length);
    spoken = !spoken;
  }
  return parts;
}

/** Markdown without what only makes sense on a screen. */
export function forTheEar(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?(```|$)/g, " ")
    .replace(/^\s*\|.*$/gm, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]+>/g, " ")
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+/gm, "")
    .replace(/[*_`~]+/g, "")
    .replace(/([^.!?:;,\n])\s*\n+/g, "$1. ")
    .replace(/\s+/g, " ")
    .trim();
}

const SENTENCE = /[^.!?]*(?:[.!?](?![\s"')]|$)[^.!?]*)*[.!?]+["')]*(?=\s|$)/y;

/** The sentences from `from` on, each with where it ends. All of the rest if `final`. */
export function sentences(
  text: string,
  from: number,
  final: boolean,
): { text: string; end: number }[] {
  const out: { text: string; end: number }[] = [];
  let at = from;
  for (;;) {
    SENTENCE.lastIndex = at;
    const m = SENTENCE.exec(text);
    // While it's being written, "2." may become "2.5": wait for what follows.
    if (!m || (!final && at + m[0].length >= text.length)) break;
    at += m[0].length;
    if (m[0].trim()) out.push({ text: m[0].trim(), end: at });
  }
  if (final && text.slice(at).trim()) out.push({ text: text.slice(at).trim(), end: text.length });
  return out;
}

/** Everything since you last said something. */
function sinceYou(items: AgentItem[]): AgentItem[] {
  let last = items.length - 1;
  while (last >= 0 && items[last].kind !== "user") last--;
  return items.slice(last + 1);
}

/** What the agent has written to be read aloud this turn. */
export function spokenSoFar(items: AgentItem[]): string {
  let out = "";
  for (const it of sinceYou(items)) {
    if (it.kind !== "agent") continue;
    const parts = partsOf(it.text);
    const unfinished = it.text.lastIndexOf("<spoken>") > it.text.lastIndexOf("</spoken>");
    parts.forEach((p, i) => {
      if (!p.spoken) return;
      const text = forTheEar(p.text);
      // What follows is something else, so a finished part can be said at once.
      const more = unfinished && i === parts.length - 1;
      out += more ? text : `${text}${/[.!?]["')]*$/.test(text) ? "" : "."} `;
    });
  }
  return out;
}

const SHORT = 280;

/** For a turn without anything to read aloud: the start of its last message. */
export function insteadOfSpoken(items: AgentItem[]): string {
  const now = sinceYou(items);
  const said = now.filter((it) => it.kind === "agent").at(-1);
  if (!said || said.kind !== "agent") {
    const note = now.filter((it) => it.kind === "note").at(-1);
    return note?.kind === "note" ? note.text : "";
  }
  const text = forTheEar(said.text);
  let out = "";
  for (const s of sentences(text, 0, true)) {
    if (out && out.length + s.text.length > SHORT) return `${out} The rest is on your screen.`;
    out = `${out} ${s.text}`.trim();
  }
  if (out.length > SHORT * 2) return "It's done. The answer is on your screen.";
  return out || (said.text.trim() ? "The answer is on your screen." : "");
}

type Permission = Extract<AgentItem, { kind: "permission" }>;

/** "Write notes.md" and its long path: the name, and the folders it's in. The screen has all of it. */
function together(title: string, detail: string): string {
  const path = /^\/[^\n]*\/([^/\n]+)$/.exec(detail);
  if (!path) return `${title}: ${detail}`;
  const folders = detail.split("/").slice(1, -1);
  const where =
    folders.length > 2 ? folders.slice(-2).reverse().join(", inside ") : folders.join("/");
  return `${title}${title.includes(path[1]) ? "" : ` ${path[1]}`}, in the folder ${where}`;
}

/**
 * A permission question, read aloud. A spoken yes only counts when all of what
 * you'd allow could be read out: not for long commands, or ones with signs that
 * get lost in speech.
 */
export function questionFor(item: Permission): { text: string; byVoice: boolean } {
  const title = item.title.replace(/`/g, "").trim();
  const detail = item.detail?.trim();
  const all = detail && !title.includes(detail) ? together(title, detail) : title;
  const clear = all.length <= 140 && /^[\w\s.,:'"/@()?-]+$/.test(all) && !/\n/.test(all);
  if (!clear || !item.options.some((o) => o.kind === "allow_once"))
    return {
      text: "Your agent needs your permission for something. Please look at your screen to answer.",
      byVoice: false,
    };
  const said = all.replace(/\//g, " slash ").replace(/(^|\s)-+(?=\w)/g, "$1dash ");
  return { text: `Your agent asks for permission. ${said}. Is that all right?`, byVoice: true };
}

const YES =
  /^(yes|yeah|yep|yup|sure|ok|okay|allow|allow it|allowed|go ahead|do it|of course|that's fine|that's all right|that's okay|it's fine|please do|go for it)$/;
const NO = /^(no|nope|nah|don't|don't do it|do not|deny|deny it|stop|cancel|not now|no way|never)$/;
const EXTRA = /^(please|thanks|thank you|uh|um)$/;

/** Only a plain yes or no counts; anything else is null. */
export function yesOrNo(text: string): boolean | null {
  const parts = text
    .toLowerCase()
    .replace(/’/g, "'")
    .split(/[.,!?;]+/)
    .map((p) => p.trim().replace(/^(yes|yeah|okay|ok|sure|no|please) (?=\S)/, "$1,"))
    .flatMap((p) => p.split(","))
    .map((p) => p.trim().replace(/ please$/, ""))
    .filter((p) => p && !EXTRA.test(p));
  if (!parts.length) return null;
  if (parts.every((p) => YES.test(p))) return true;
  if (parts.every((p) => NO.test(p))) return false;
  return null;
}
