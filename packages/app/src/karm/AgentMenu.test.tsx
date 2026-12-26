import { fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useSettingsStore } from "../stores/settingsStore";

import { useAgentPlace, useNewConversation } from "./AgentMenu";
import { useAgentStore } from "./agentStore";
import { forgetHomeNode, listHomeNodes, rememberHomeNode, saveHomeNode } from "./homeNodeLink";

function NewButton({ cwd }: { cwd?: string }) {
  const fresh = useNewConversation();
  return (
    <>
      <button onClick={(e) => fresh.start(e.currentTarget, cwd)}>New</button>
      {fresh.element}
    </>
  );
}

describe("which agent on which computer", () => {
  beforeEach(() => {
    for (const n of listHomeNodes()) forgetHomeNode(n.npub);
    saveHomeNode({ npub: "npub1x", relays: [], name: "studio-pc", cwd: "." });
    useAgentStore.setState({
      agents: [
        { id: "claude-code", name: "Claude Code", default: true },
        { id: "opencode", name: "opencode", default: false },
      ],
    });
  });
  afterEach(() => {
    for (const n of listHomeNodes()) forgetHomeNode(n.npub);
    useAgentStore.setState({ agents: [] });
  });

  it("names the agent and its computer", () => {
    expect(renderHook(() => useAgentPlace("opencode")).result.current).toBe(
      "opencode on studio-pc",
    );
    expect(renderHook(() => useAgentPlace("gone")).result.current).toBeNull();
  });

  it("says where each agent runs when you choose one", () => {
    render(<NewButton />);
    fireEvent.click(screen.getByText("New"));
    expect(screen.getByText("On studio-pc · Default")).toBeTruthy();
    expect(screen.getByText("On studio-pc")).toBeTruthy();
  });

  it("doesn't send this computer's folder to another computer", () => {
    const newConversationOn = vi.fn(async () => {});
    useAgentStore.setState({ newConversationOn });
    rememberHomeNode(
      {
        npub: "npub1y",
        relays: [],
        name: "drogon",
        cwd: "/work",
        agents: [{ id: "codex", name: "Codex" }],
      },
      false,
    );
    render(<NewButton cwd="/home/deck/super-app" />);
    fireEvent.click(screen.getByText("New"));
    fireEvent.click(screen.getByText("Codex"));
    expect(newConversationOn).toHaveBeenCalledWith("npub1y", undefined, "codex", undefined);
    expect(useSettingsStore.getState().homeNodes.map((n) => n.name)).toEqual([
      "studio-pc",
      "drogon",
    ]);
  });
});
