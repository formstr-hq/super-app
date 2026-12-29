import { render, screen, cleanup, waitFor } from "@testing-library/react";
import { MemoryRouter, Outlet, useLocation, useRoutes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

// The shell pulls in the whole app (relays, signer, AI panel). Only routing is
// under test here, so stand in a marker that reports the resolved path.
vi.mock("./layout", () => ({
  AppShell: () => (
    <div>
      <PathMarker />
      <Outlet />
    </div>
  ),
}));

import { routes } from "./router";

function PathMarker() {
  return <span data-testid="path">{useLocation().pathname}</span>;
}

function RoutedApp() {
  return useRoutes(routes);
}

afterEach(cleanup);

/**
 * Renders the real route tree at `from` and waits for the resolved path.
 * `<Navigate>` redirects commit on a later tick, so the assertion — not the
 * marker's presence — is what has to be waited on.
 */
async function expectPath(from: string, to: string): Promise<void> {
  render(
    <MemoryRouter initialEntries={[from]}>
      <RoutedApp />
    </MemoryRouter>,
  );
  await waitFor(() => expect(screen.getByTestId("path")).toHaveTextContent(to));
}

describe("removed standalone app routes", () => {
  it.each([
    "/forms",
    "/forms/fill/naddr1abc",
    "/calendar",
    "/calendar/anything",
    "/kanban",
    "/kanban/30301%3Apk%3Aboard-1",
    "/drive",
    "/drive/work",
    "/pages",
    "/pages/naddr1abc",
    "/polls",
    "/polls/nevent1abc",
  ])("redirects %s to /projects", async (from) => {
    await expectPath(from, "/projects");
  });
});
