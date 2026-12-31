/**
 * Questions of Karm's own to the person, about something an agent wants.
 *
 * An answer can take minutes. If the agent gives up on its call meanwhile, the
 * question stays a while, and the same call made again gets its answer.
 */
export interface Question {
  /** What the agent wants to do, after "wants to". */
  wants: string;
  /** Exactly what it's about. */
  detail: string;
  /** Whether "always" can be answered. */
  always: boolean;
}

export interface Answer {
  /** "once", "always", or something else for no. */
  option: string | null;
  /** The device that answered. */
  peer: string;
}

/** A question put to the person. The answer is null if the question was dropped. */
export interface Asking {
  answer: Promise<Answer | null>;
  drop(): void;
}

/** The app no longer lets this conversation use its login (it was restarted, say): ask again. */
export class NotAllowedHere extends Error {}

/** An answer to a call the agent gave up on is kept this long for when it tries again. */
const KEEP_MS = 10 * 60_000;

interface Asked extends Asking {
  /** The agent gave up on the call, but may make it again. */
  left?: ReturnType<typeof setTimeout>;
}

export class Questions {
  /** By what they're about, so that a call made again doesn't ask twice. */
  private readonly asked = new Map<string, Asked>();

  constructor(private readonly keepMs = KEEP_MS) {}

  /** Ask, or pick up the same question again. Fails unless the answer is yes. */
  async allowed(about: unknown[], ask: () => Asking, signal?: AbortSignal): Promise<Answer> {
    const answer = await this.ask(JSON.stringify(about), ask, signal);
    if (answer?.option === "once" || answer?.option === "always") return answer;
    throw new Error(
      answer
        ? "The person said no. Don't try again unless they ask you to."
        : "The question was cancelled before the person answered.",
    );
  }

  private async ask(key: string, ask: () => Asking, signal?: AbortSignal): Promise<Answer | null> {
    let asked = this.asked.get(key);
    // One yes is for one call, so only a call that was given up on is picked up again.
    if (asked?.left) {
      clearTimeout(asked.left);
      asked.left = undefined;
    } else {
      asked = ask();
      this.asked.set(key, asked);
    }
    const mine = asked;
    const forget = () => {
      if (this.asked.get(key) === mine) this.asked.delete(key);
    };
    return new Promise((done, fail) => {
      const leave = () => {
        mine.left = setTimeout(() => {
          forget();
          mine.drop();
        }, this.keepMs);
        mine.left.unref?.();
        fail(new Error("The agent stopped waiting."));
      };
      if (signal?.aborted) return leave();
      signal?.addEventListener("abort", leave, { once: true });
      void mine.answer.then((answer) => {
        if (signal?.aborted) return; // kept for the next call
        signal?.removeEventListener("abort", leave);
        forget();
        done(answer);
      });
    });
  }
}
