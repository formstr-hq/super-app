import { beforeEach, describe, expect, it, vi } from "vitest";

const { make, look, auth } = vi.hoisted(() => {
  const listeners = new Set<(s: object, before: object) => void>();
  return {
    make: vi.fn(),
    look: vi.fn(),
    auth: {
      switchTo: (pubkey: string) => listeners.forEach((l) => l({ pubkey }, { pubkey: "me" })),
      subscribe: (l: (s: object, before: object) => void) => void listeners.add(l),
    },
  };
});
vi.mock("../stores/authStore", () => ({ useAuthStore: auth }));
vi.mock("./driveLogin", () => ({ signedIn: async () => ({}) }));
vi.mock("./agentStore", () => ({ karmRequest: vi.fn() }));
vi.mock("@formstr/agent", () => {
  const tool = (name: string, module: string, handler: unknown, more = {}) => ({
    ...{ name, module, handler, description: `${name}. Requires confirm:true.`, inputSchema: {} },
    ...more,
  });
  return {
    toolRegistry: [
      tool("list_forms", "forms", look),
      tool("list_polls", "polls", look),
      tool("get_votes_away", "forms", look, { write: true }),
      tool("delete_form", "forms", make, { inputSchema: { confirm: {} } }),
      tool("browse_files", "drive", look),
    ],
    getToolSchemas: () =>
      ["list_forms", "get_votes_away", "delete_form"].map((name) => ({
        name,
        parameters: { properties: { formId: {}, confirm: {} } },
      })),
  };
});

import { allowApp, describeCall, formstrLogin } from "./formstrLogin";

let s = "";
let n = 0;
const run = (tool: string, args: object = {}, sessionId = s) =>
  formstrLogin("run", { sessionId, tool, arguments: args });

beforeEach(() => {
  s = `conversation-${++n}`;
  for (const f of [make, look]) f.mockReset().mockResolvedValue({ ok: true, text: "Done." });
});

describe("using a Formstr app for an agent", () => {
  it("runs only the call that was allowed, once, and only in that conversation", async () => {
    await expect(run("delete_form", { formId: "a" })).rejects.toThrow("Not allowed here");
    allowApp(s, { tool: "delete_form", arguments: { formId: "a" } }, false);
    await expect(run("delete_form", { formId: "b" })).rejects.toThrow("Not allowed here");
    await expect(run("delete_form", { formId: "a" }, "another")).rejects.toThrow("Not allowed");
    expect(await run("delete_form", { formId: "a" })).toEqual({ text: "Done." });
    // The person's yes is the confirmation.
    expect(make).toHaveBeenCalledExactlyOnceWith(
      { formId: "a", confirm: true },
      { allowWrites: true },
    );
    await expect(run("delete_form", { formId: "a" })).rejects.toThrow("Not allowed here");
  });

  it("keeps “always” to looking, in that app", async () => {
    allowApp(s, { tool: "list_forms", arguments: {} }, true);
    await run("list_forms");
    await run("list_forms");
    await expect(run("list_polls")).rejects.toThrow("Not allowed here");
    await expect(run("delete_form")).rejects.toThrow("Not allowed here");
    expect(describeCall("list_forms", {}).always).toBe(true);
    // Something that changes things isn't looking, whatever it's called.
    for (const tool of ["delete_form", "get_votes_away"]) {
      expect(describeCall(tool, {}).always).toBe(false);
      allowApp(s, { tool, arguments: {} }, true);
      await run(tool);
      await expect(run(tool)).rejects.toThrow("Not allowed here");
    }
  });

  it("forgets what was allowed when the account changes, and after a while", async () => {
    allowApp(s, { tool: "list_forms", arguments: {} }, true);
    auth.switchTo("someone else");
    await expect(run("list_forms")).rejects.toThrow("Not allowed here");
    allowApp(s, { tool: "list_forms", arguments: {} }, false);
    vi.useFakeTimers({ now: Date.now() + 6 * 60_000 });
    await expect(run("list_forms")).rejects.toThrow("Not allowed here");
    vi.useRealTimers();
  });

  it("shows everything the call would do, with nothing hidden in it", () => {
    const about = describeCall("delete_form", { formId: "a\u202eb\u0007", confirm: true });
    expect(about.wants).toBe("use your Formstr Forms: delete form");
    expect(about.detail).toBe("formId: a\\u{202e}b\\u{7}");
    const nested = {
      name: "Lunch\nfields: none",
      fields: [{ label: "Food", options: ["a", "b"] }],
    };
    expect(describeCall("delete_form", nested).detail.split("\n")).toEqual([
      ...["name: Lunch", "    fields: none", "fields:", "  -", "    label: Food"],
      ...["    options:", "      - a", "      - b"],
    ]);
    expect(describeCall("delete_form", { formId: "x".repeat(30_000) }).detail).toMatch(
      /10008 more characters that aren't shown/,
    );
  });

  it("offers no confirming to agents, and leaves Drive to its own tools", async () => {
    const { text } = await formstrLogin("tools", { app: "forms" });
    expect(text).toContain("list_forms");
    expect(text).not.toMatch(/confirm/);
    expect(() => describeCall("browse_files", {})).toThrow("no such tool");
  });

  it("passes on what went wrong, and cuts what's too long", async () => {
    look.mockResolvedValueOnce({ ok: false, text: "Form not found." });
    allowApp(s, { tool: "list_forms", arguments: {} }, true);
    await expect(run("list_forms")).rejects.toThrow("Form not found.");
    look.mockResolvedValueOnce({ ok: true, text: "x".repeat(70_000) });
    const { text } = await run("list_forms");
    expect(String(text).length).toBeLessThan(61_000);
    expect(text).toMatch(/cut off here: 70000/);
  });
});
