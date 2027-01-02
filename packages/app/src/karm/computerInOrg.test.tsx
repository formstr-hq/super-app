import type { Org } from "@formstr/concord";
import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  state: { status: "ready", trouble: null as string | null, projects: [] as unknown[] },
}));
vi.mock("./agentStore", () => {
  const useAgentStore = (pick: (s: typeof mocks.state) => unknown) => pick(mocks.state);
  return {
    karmRequest: mocks.request,
    useAgentStore: Object.assign(useAgentStore, { getState: () => mocks.state }),
  };
});

import { ConnectionLost } from "../ai/acp/jsonrpc";
import { useSettingsStore } from "../stores/settingsStore";

import { useComputerInOrg, useOrgsStore } from "./orgs";

const ACCOUNT = "a".repeat(64);
const org = (members: { pubkey: string; bot?: boolean; computerOf?: string }[]) =>
  ({
    id: "o1",
    ready: true,
    members: () => members,
  }) as unknown as Org;

beforeEach(() => {
  mocks.request.mockReset();
  mocks.state.status = "ready";
  mocks.state.trouble = null;
  useSettingsStore.setState({ activeHomeNodeNpub: "npub1node" });
  useOrgsStore.setState({ account: ACCOUNT, orgs: [org([])], version: 0 });
});

describe("whether the computer in use is already in the organization", () => {
  it("matches the connected computer's bot key", async () => {
    mocks.request.mockResolvedValue({ pubkey: "bot1", name: "laptop" });
    useOrgsStore.setState({
      orgs: [org([{ pubkey: "bot1", bot: true, computerOf: ACCOUNT }])],
    });
    const { result } = renderHook(() => useComputerInOrg("o1"));
    await waitFor(() => expect(result.current).toBe(true));
  });

  it("is false when only another computer of the account is in", async () => {
    mocks.request.mockResolvedValue({ pubkey: "bot1", name: "laptop" });
    useOrgsStore.setState({
      orgs: [org([{ pubkey: "other", bot: true, computerOf: ACCOUNT }])],
    });
    const { result } = renderHook(() => useComputerInOrg("o1"));
    await waitFor(() => expect(result.current).toBe(false));
  });

  it("doesn't call a lost connection 'not in', and asks again after trouble", async () => {
    mocks.state.trouble = "The computer isn't answering.";
    mocks.request.mockResolvedValue({ pubkey: "bot1", name: "laptop" });
    useOrgsStore.setState({
      orgs: [org([{ pubkey: "bot1", bot: true, computerOf: ACCOUNT }])],
    });
    const { result, rerender } = renderHook(() => useComputerInOrg("o1"));
    expect(result.current).toBeUndefined();
    expect(mocks.request).not.toHaveBeenCalled();
    mocks.state.trouble = null;
    rerender();
    await waitFor(() => expect(result.current).toBe(true));
    expect(mocks.request).toHaveBeenCalledTimes(1);
  });

  it("also leaves a ConnectionLost rejection unanswered", async () => {
    mocks.request.mockRejectedValue(new ConnectionLost());
    const { result } = renderHook(() => useComputerInOrg("o1"));
    await waitFor(() => expect(mocks.request).toHaveBeenCalled());
    expect(result.current).toBeUndefined();
  });

  it("falls back to the account's bots on a computer too old to name its own", async () => {
    mocks.request.mockRejectedValue(
      new Error("This computer's Karm doesn't know how to do that. Update it there."),
    );
    useOrgsStore.setState({
      orgs: [org([{ pubkey: "bot1", bot: true, computerOf: ACCOUNT }])],
    });
    const { result } = renderHook(() => useComputerInOrg("o1"));
    await waitFor(() => expect(result.current).toBe(true));
  });

  it("is false on an older computer when the account has no bot there", async () => {
    mocks.request.mockRejectedValue(
      new Error("This computer's Karm doesn't know how to do that. Update it there."),
    );
    const { result } = renderHook(() => useComputerInOrg("o1"));
    await waitFor(() => expect(result.current).toBe(false));
  });
});
