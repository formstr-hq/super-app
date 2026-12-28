import { ThemeProvider } from "@mui/material/styles";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { getTheme } from "../theme";

import { useAgentStore } from "./agentStore";
import { ConversationTabs } from "./ConversationTabs";
import { newConversationTab } from "./conversationTabState";

const a = newConversationTab({ key: "a", sessionId: "sa", title: "Fix tab loading state" });
const b = newConversationTab({ key: "b", sessionId: "sb", title: "Plan card assign dialog" });
const c = newConversationTab({ key: "c", sessionId: "sc", title: "Review relay retry logs" });
const selectTab = vi.fn(async (key: string) => {
  useAgentStore.setState({ activeTabKey: key });
});
const closeTab = vi.fn(async () => {});

function renderTabs(tabs = [a, b, c], activeTabKey = "a", onNew = vi.fn()) {
  useAgentStore.setState({
    tabs,
    activeTabKey,
    live: [{ sessionId: "sc", busy: true, devices: ["This computer"], waiting: false }],
    status: "ready",
    selectTab,
    closeTab,
  });
  render(
    <ThemeProvider theme={getTheme("light")}>
      <ConversationTabs onNew={onNew} />
    </ThemeProvider>,
  );
  return { onNew };
}

beforeEach(() => vi.clearAllMocks());

describe("ConversationTabs", () => {
  it("shows every open conversation, its title, and active / working / ready states", () => {
    const tabs = [a, { ...b, unread: true }, { ...c, title: "Review relay retry logs" }];
    renderTabs(tabs);
    const tablist = screen.getByRole("tablist", { name: "Open conversations" });
    const tabsUi = within(tablist).getAllByRole("tab");
    expect(tabsUi).toHaveLength(3);
    expect(tabsUi[0]).toHaveAccessibleName("Fix tab loading state");
    expect(tabsUi[0]).toHaveAttribute("aria-selected", "true");
    expect(tabsUi[1]).toHaveAccessibleName("Plan card assign dialog Response ready");
    expect(within(tabsUi[1]).getByRole("status", { name: "Response ready" })).toBeInTheDocument();
    expect(within(tabsUi[2]).getByLabelText("Working")).toBeInTheDocument();
  });

  it("switches tabs on click and on arrow keys", () => {
    renderTabs();
    fireEvent.click(screen.getByRole("tab", { name: /Plan card assign dialog/ }));
    expect(selectTab).toHaveBeenLastCalledWith("b");

    fireEvent.keyDown(screen.getByRole("tablist"), { key: "ArrowRight" });
    expect(selectTab).toHaveBeenLastCalledWith("c");
    fireEvent.keyDown(screen.getByRole("tablist"), { key: "ArrowLeft" });
    expect(selectTab).toHaveBeenLastCalledWith("b");
    fireEvent.keyDown(screen.getByRole("tablist"), { key: "End" });
    expect(selectTab).toHaveBeenLastCalledWith("c");
    fireEvent.keyDown(screen.getByRole("tablist"), { key: "Home" });
    expect(selectTab).toHaveBeenLastCalledWith("a");
  });

  it("closes a tab without selecting it, and starts a new conversation", () => {
    const { onNew } = renderTabs();
    fireEvent.click(screen.getByRole("button", { name: "Close Plan card assign dialog" }));
    expect(closeTab).toHaveBeenCalledWith("b");
    expect(selectTab).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "New conversation" }));
    expect(onNew).toHaveBeenCalledTimes(1);
  });

  it("has no close button on the last remaining tab", () => {
    renderTabs([a], "a");
    expect(screen.queryByRole("button", { name: /^Close / })).toBeNull();
  });
});
