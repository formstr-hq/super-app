/**
 * The person's Formstr apps (Forms, Calendar, Pages, Polls) for agents.
 *
 * On unless turned off, because nothing happens without a yes: Karm asks the
 * person each time, as for Drive (driveTools.ts). What was allowed then runs in
 * the Karm app on the device that said yes, with its login. This computer never
 * has the account's key, and neither has an agent.
 *
 * The app also says which tools there are and how to call them, so the two
 * can't disagree. Agents get two tools instead of fifty: everything an agent
 * has is read again in every conversation.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { NotAllowedHere, Questions, type Asking, type Question } from "./questions.js";

/** Drive has tools of its own; it's here to be turned on and off with the others. */
export const FORMSTR_APPS = ["forms", "calendar", "pages", "polls", "drive"] as const;
export type FormstrApp = (typeof FORMSTR_APPS)[number];
const isApp = (app: unknown): app is FormstrApp => FORMSTR_APPS.includes(app as FormstrApp);

const BY_NAME = FORMSTR_APPS.filter((a) => a !== "drive");

export const FORMSTR_TOOLS = [
  {
    name: "list_formstr_tools",
    description:
      "Say what use_formstr_app can do in one of the person's Formstr apps, with the arguments " +
      "each tool takes. Look here first. Shows nothing of the person's.",
    properties: { app: { type: "string", enum: BY_NAME, description: "Which app" } },
    required: ["app"],
    readOnly: true,
  },
  {
    name: "use_formstr_app",
    description:
      "Use the person's own Formstr Forms, Calendar, Pages or Polls: read, make or change something " +
      "there. Karm asks them first.",
    properties: {
      tool: { type: "string", description: "The tool's name, from list_formstr_tools" },
      arguments: { type: "object", description: "Its arguments, as list_formstr_tools says" },
    },
    required: ["tool"],
  },
];

export const FORMSTR_INSTRUCTIONS =
  "The person's Formstr apps (Forms, Calendar, Pages and Polls, on formstr.app) are reached with " +
  "use_formstr_app; list_formstr_tools says how. Karm asks the person each time, so a call can take a " +
  "while; if they say no, don't try again unless they ask you to.";

/** What a call would do, in the app's words. */
interface Described extends Question {
  app: FormstrApp;
}

export interface AppsHost {
  /** Ask the person about this call. */
  ask(sessionId: string, question: Question, call: object): Asking;
  /** Ask any device something that needs no permission. */
  anyDevice(sessionId: string, what: "tools" | "describe", params: object): Promise<unknown>;
  /** Run it on the device that said yes. */
  run(sessionId: string, peer: string, call: object): Promise<unknown>;
}

/** Which apps agents may ask to use on this computer. */
export class FormstrAppChoices {
  private off: string[] = [];

  constructor(private readonly file?: string) {
    if (!file || !existsSync(file)) return;
    const { off } = JSON.parse(readFileSync(file, "utf8")) as { off?: unknown };
    if (!Array.isArray(off)) throw new Error(`${file} doesn't say which apps are off.`);
    this.off = off.filter((app) => typeof app === "string");
  }

  isOn(app: FormstrApp): boolean {
    return !this.off.includes(app);
  }

  /** `_karm/apps/*`, from a device. */
  request(method: string, params: Record<string, unknown>): { apps: Record<string, boolean> } {
    if (method === "_karm/apps/save") {
      const { app, on } = params;
      if (!isApp(app) || typeof on !== "boolean") throw new Error("That isn't a Formstr app.");
      const off = [...this.off.filter((a) => a !== app), ...(on ? [] : [app])];
      if (this.file) {
        mkdirSync(dirname(this.file), { recursive: true });
        const tmp = `${this.file}.tmp`;
        writeFileSync(tmp, JSON.stringify({ off }, null, 2) + "\n", { mode: 0o600 });
        renameSync(tmp, this.file);
      }
      this.off = off;
    } else if (method !== "_karm/apps/list") throw new Error("Method not found");
    return { apps: Object.fromEntries(FORMSTR_APPS.map((app) => [app, this.isOn(app)])) };
  }
}

export class FormstrTools {
  /** "Always here", by conversation: the device that said it, for reading in each app. */
  private readonly always = new Map<string, Map<FormstrApp, string>>();
  private readonly questions: Questions;

  constructor(
    private readonly choices: FormstrAppChoices,
    private readonly host: AppsHost,
    keepMs?: number,
  ) {
    this.questions = new Questions(keepMs);
  }

  /** The conversation was deleted. */
  forget(sessionId: string): void {
    this.always.delete(sessionId);
  }

  async call(
    sessionId: string,
    name: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<string> {
    if (name === "list_formstr_tools") {
      const { app } = args;
      if (!isApp(app) || app === "drive")
        throw new Error(`"app" has to be one of: ${BY_NAME.join(", ")}.`);
      this.needOn(app);
      return textOf(await this.host.anyDevice(sessionId, "tools", { app }));
    }
    if (name !== "use_formstr_app") throw new Error("No such tool");
    if (typeof args.tool !== "string") throw new Error('"tool" is missing.');
    const given = args.arguments ?? {};
    if (typeof given !== "object" || Array.isArray(given))
      throw new Error('"arguments" has to be an object.');
    const call = { tool: args.tool, arguments: given };

    const about = (await this.host.anyDevice(sessionId, "describe", call)) as Described;
    if (!isApp(about?.app)) throw new Error("The Karm app didn't say what this would do.");
    this.needOn(about.app);
    const before = about.always ? this.always.get(sessionId)?.get(about.app) : undefined;
    if (before) {
      try {
        return textOf(await this.host.run(sessionId, before, call));
      } catch (e) {
        if (!(e instanceof NotAllowedHere)) throw e;
        this.always.get(sessionId)?.delete(about.app);
      }
    }
    const { option, peer } = await this.questions.allowed(
      [sessionId, call],
      () => this.host.ask(sessionId, about, call),
      signal,
    );
    // Turned off while the question was open.
    this.needOn(about.app);
    if (option === "always" && about.always) {
      const apps = this.always.get(sessionId) ?? new Map<FormstrApp, string>();
      this.always.set(sessionId, apps.set(about.app, peer));
    }
    return textOf(await this.host.run(sessionId, peer, call));
  }

  private needOn(app: FormstrApp): void {
    if (!this.choices.isOn(app)) throw new Error(turnedOff(app));
  }
}

export const turnedOff = (app: FormstrApp) =>
  `The person turned off Formstr ${app[0].toUpperCase()}${app.slice(1)} for agents. They can turn it ` +
  "on in Karm, under Connections.";

function textOf(result: unknown): string {
  const text = (result as { text?: unknown } | undefined)?.text;
  if (typeof text !== "string") throw new Error("The Karm app gave no answer.");
  return text;
}
