/**
 * The person's Formstr apps, used for an agent with this device's login.
 *
 * The computer only passes on what an agent wants (home-node/src/formstrApps.ts).
 * After you say yes here, this app does it itself, and only that: the yes is for
 * one call exactly as shown, or for reading in one app in one conversation.
 */
import { getToolSchemas, toolRegistry, type ToolEntry } from "@formstr/agent";

import { useAuthStore } from "../stores/authStore";

import { signedIn } from "./driveLogin";
import { FORMSTR_APPS } from "./formstrAppList";

/** "Allow once" is used right away. */
const ONCE_MS = 5 * 60_000;
/** What comes back goes over relays, and into the agent's memory. */
const MAX_ANSWER = 60_000;
const MAX_SHOWN = 20_000;

export interface AppCall {
  tool: string;
  arguments: Record<string, unknown>;
}

// Drive has tools of its own, which ask about each file (driveLogin.ts).
const tools = toolRegistry.filter((t) => t.module !== "drive");
const find = (name: unknown): ToolEntry => {
  const tool = tools.find((t) => t.name === name);
  if (!tool) throw new Error("There's no such tool. list_formstr_tools says which there are.");
  return tool;
};
const reads = (tool: ToolEntry) => !tool.write && /^(list|get|fetch)_/.test(tool.name);
/** `confirm` is the person's answer, not the agent's to give. */
const withoutConfirm = ({ confirm: _, ...args }: Record<string, unknown>) => args;
const keyOf = (sessionId: string, what: unknown) => JSON.stringify([sessionId, what]);

/** Calls allowed once, until when; and apps that may be read, by conversation. */
const once = new Map<string, number>();
const reading = new Set<string>();
useAuthStore.subscribe((s, before) => {
  // What you allowed was for the account you were using. (Signing in to answer is fine.)
  if (!before.pubkey || s.pubkey === before.pubkey) return;
  once.clear();
  reading.clear();
});

/** You answered yes to this call here. */
export function allowApp(sessionId: string, call: AppCall, always: boolean): void {
  const tool = find(call.tool);
  if (always && reads(tool)) reading.add(keyOf(sessionId, tool.module));
  else once.set(keyOf(sessionId, [call.tool, call.arguments]), Date.now() + ONCE_MS);
}

/** Answer the computer's `_karm/apps/<what>`. */
export async function formstrLogin(
  what: string,
  params: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  if (what === "tools") return { text: describeTools(String(params.app)) };
  const args = (params.arguments ?? {}) as Record<string, unknown>;
  if (what === "describe") return { ...describeCall(params.tool, args) };
  if (what === "run") return { text: await run(String(params.sessionId), params.tool, args) };
  throw new Error("Unknown request.");
}

function describeTools(app: string): string {
  const known = tools.filter((t) => t.module === app);
  const schemas = new Map(getToolSchemas().map((s) => [s.name, s.parameters]));
  return known
    .map((tool) => {
      const { properties, required } = schemas.get(tool.name) as {
        properties?: Record<string, unknown>;
        required?: string[];
      };
      const about = tool.description.replace(/\s*Requires confirm: ?true\.?/gi, "");
      return `${tool.name}: ${about}\n${JSON.stringify({ properties: withoutConfirm(properties ?? {}), required })}`;
    })
    .join("\n\n");
}

/** The question for the person, and whether "always here" can answer it. */
export function describeCall(name: unknown, args: Record<string, unknown>) {
  const tool = find(name);
  const app = FORMSTR_APPS.find((a) => a.id === tool.module)!.name;
  const verb = tool.name.replace(/_/g, " ");
  const only = reads(tool);
  const shown = lines(withoutConfirm(args)).join("\n");
  return {
    app: tool.module,
    wants: only ? `look in your ${app}: ${verb}` : `use your ${app}: ${verb}`,
    detail: visible(shown || (only ? "Only looks. Nothing is changed." : tool.description)),
    always: only,
  };
}

/** Arguments as lines to read. What's inside something is indented, so text can't pose as another. */
function lines(value: object): string[] {
  return Object.entries(value).flatMap(([name, v]) => {
    const label = Array.isArray(value) ? "-" : `${name}:`;
    if (v !== null && typeof v === "object")
      return Object.keys(v).length ? [label, ...lines(v).map((l) => `  ${l}`)] : [`${label} none`];
    return [`${label} ${String(v).replace(/\r\n?|\n/g, "\n    ")}`];
  });
}

/** The person decides by this: nothing in it may hide, or change the order of what it says. */
function visible(text: string): string {
  const plain = text.replace(/[^\P{C}\n\u200d]|[\u2028\u2029]/gu, (c) =>
    c === "\t" ? "  " : `\\u{${c.codePointAt(0)!.toString(16)}}`,
  );
  return plain.length > MAX_SHOWN
    ? `${plain.slice(0, MAX_SHOWN)}\n… and ${plain.length - MAX_SHOWN} more characters that aren't shown here.`
    : plain;
}

async function run(
  sessionId: string,
  name: unknown,
  args: Record<string, unknown>,
): Promise<string> {
  const tool = find(name);
  const call = keyOf(sessionId, [tool.name, args]);
  const mayRead = reads(tool) && reading.has(keyOf(sessionId, tool.module));
  // The computer asks you again when it hears this ("not allowed here").
  if (!mayRead && (once.get(call) ?? 0) < Date.now()) throw new Error("Not allowed here.");
  once.delete(call);
  await signedIn();
  const result = await tool.handler(
    { ...withoutConfirm(args), ...("confirm" in tool.inputSchema && { confirm: true }) },
    { allowWrites: true },
  );
  if (!result.ok) throw new Error(result.text);
  const text = [result.text, result.data !== undefined && JSON.stringify(result.data)]
    .filter(Boolean)
    .join("\n");
  return text.length > MAX_ANSWER
    ? `${text.slice(0, MAX_ANSWER)}\n… (cut off here: ${text.length} characters in all)`
    : text;
}
