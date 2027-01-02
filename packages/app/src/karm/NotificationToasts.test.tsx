import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";

const on = vi.hoisted(() => ({ toast: (_: object) => {} }));
vi.mock("./notifications", () => ({
  subscribeNotificationToasts: (f: (n: object) => void) => ((on.toast = f), () => {}),
  subscribeOpenNotification: () => () => {},
  subscribeOpenPage: () => () => {},
  watchNotificationTaps: async () => () => {},
}));
vi.mock("./agentStore", () => ({
  useAgentStore: (pick: (s: object) => unknown) => pick({ status: "ready" }),
}));

import { useOrgAsks, type BotAsk } from "./askStore";
import { NotificationToasts } from "./NotificationToasts";

afterEach(cleanup);

it("takes down the notification about a question once the question is there", async () => {
  render(
    <MemoryRouter>
      <NotificationToasts />
    </MemoryRouter>,
  );
  act(() => on.toast({ id: "1", kind: "organization", title: "Asha asks your bot" }));
  act(() => on.toast({ id: "2", kind: "finished", title: "Claude finished" }));
  expect(screen.getByText("Asha asks your bot")).toBeTruthy();
  act(() => useOrgAsks.setState({ botAsks: [{ id: "b" } as BotAsk] }));
  await waitFor(() => expect(screen.queryByText("Asha asks your bot")).toBeNull());
  expect(screen.getByText("Claude finished")).toBeTruthy();
});
