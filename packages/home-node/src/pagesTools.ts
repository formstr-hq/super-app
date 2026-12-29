/**
 * Formstr Pages for agents: `@formstr/mcp`, built into the home node's own
 * program so that neither Node nor npx is needed. An agent starts it as
 * `karm-home-node pages-mcp <key file>`.
 */
import { ensureAgentKey, readAgentKey } from "./agentKey.js";

/** The first argument that makes this program the Pages tools instead of the home node. */
export const PAGES_COMMAND = "pages-mcp";

/** Not "formstr": the person may have that server themselves, signed in to their own account. */
export const PAGES_MCP_NAME = "karm-pages";

/** Tools Karm allows without asking, by the names Claude Code gives them. */
const ALLOWED = new Set(["publish_page", "read_page"].map((t) => `mcp__${PAGES_MCP_NAME}__${t}`));

/**
 * Is this permission question about publishing or reading a page with our own
 * tools? As with the board's, a shell command could have the same title, so the
 * kind has to be a plain tool too.
 *
 * opencode runs tools without asking, unless the person has set it to ask. Then
 * it asks about a piece of code that may call any tools, which is theirs to judge.
 */
export function isAllowedPagesTool(toolCall: { title?: string; kind?: string } | undefined) {
  return !!toolCall && ALLOWED.has(toolCall.title ?? "") && (toolCall.kind ?? "other") === "other";
}

/** An MCP server an agent starts itself, as ACP describes it. */
export interface StdioServer {
  name: string;
  command: string;
  args: string[];
  env: Array<{ name: string; value: string }>;
}

/** How to start this same program as something else than the home node. */
export function selfCommand(...args: string[]): { command: string; args: string[] } {
  // Compiled, the program is all there is; otherwise Node needs the script too.
  const script = process.argv[1] ?? "";
  const compiled = /\$bunfs|~BUN/.test(script);
  return {
    command: process.execPath,
    args: [...(compiled ? [] : [...process.execArgv, script]), ...args],
  };
}

/** The Pages tools for one conversation. Makes the agents' key the first time. */
export function pagesServer(keyFile: string): StdioServer {
  ensureAgentKey(keyFile);
  return {
    name: PAGES_MCP_NAME,
    // The key's file, not the key: Claude Code puts all this on a command line,
    // which other people on this computer can see.
    ...selfCommand(PAGES_COMMAND, keyFile),
    // The included Claude Code runs with BUN_BE_BUN=1 and passes it on; with it,
    // this program would be plain Bun.
    env: [{ name: "BUN_BE_BUN", value: "0" }],
  };
}

/** Be the Pages tools, on stdin and stdout, until the agent closes them. */
export async function runPagesTools(keyFile: string | undefined): Promise<void> {
  if (!keyFile) throw new Error(`Usage: ${PAGES_COMMAND} <key file>`);
  const key = readAgentKey(keyFile);
  process.env.FORMSTR_MCP_NCRYPTSEC = key.ncryptsec;
  process.env.FORMSTR_MCP_NCRYPTSEC_PASSPHRASE = key.passphrase;
  // Its relay connections would keep it running after the agent has gone.
  process.stdin.on("end", () => process.exit(0));
  process.stdin.on("close", () => process.exit(0));
  process.argv = [process.argv[0], process.argv[1], "--modules", "pages"];
  await import("@formstr/mcp");
}
