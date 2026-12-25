import { fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { useAgentPlace, useNewConversation } from "./AgentMenu";
import { useAgentStore } from "./agentStore";
import { forgetHomeNode, saveHomeNode } from "./homeNodeLink";

function NewButton() {
  const fresh = useNewConversation();
  return (
    <>
      <button onClick={(e) => fresh.start(e.currentTarget)}>New</button>
      {fresh.element}
    </>
  );
}

describe("which agent on which computer", () => {
  beforeEach(() => {
    saveHomeNode({ npub: "npub1x", relays: [], name: "studio-pc", cwd: "." });
    useAgentStore.setState({
      agents: [
        { id: "claude-code", name: "Claude Code", default: true },
        { id: "opencode", name: "opencode", default: false },
      ],
    });
  });
  afterEach(() => {
    forgetHomeNode();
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
});
