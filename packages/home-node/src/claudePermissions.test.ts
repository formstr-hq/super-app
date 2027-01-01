import { resolvePermissionMode } from "@zed-industries/claude-agent-acp/dist/acp-agent.js";
import { expect, it } from "vitest";

it("keeps normal prompts for Claude auto mode without accepting unknown modes", () => {
  expect(resolvePermissionMode("auto")).toBe("default");
  expect(resolvePermissionMode("plan")).toBe("plan");
  expect(() => resolvePermissionMode("unknown")).toThrow("Invalid permissions.defaultMode");
});
