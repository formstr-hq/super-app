import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  resetSignerApprovals,
  SHOW_AFTER_MS,
  SLOW_AFTER_MS,
  trackSignerApproval,
  useSignerApproval,
} from "../auth/signerApproval";

import { SignerApprovalNotice } from "./SignerApprovalNotice";

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

afterEach(() => {
  resetSignerApprovals();
  vi.useRealTimers();
});

describe("SignerApprovalNotice", () => {
  it("stays hidden when nothing is waiting", () => {
    render(<SignerApprovalNotice />);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("does not flash for a quick approval, then says where to approve", async () => {
    vi.useFakeTimers();
    render(<SignerApprovalNotice />);
    const quickAnswer = deferred<string>();
    const quick = trackSignerApproval("extension", () => quickAnswer.promise);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(40);
      quickAnswer.resolve("ok");
      await quick;
    });
    expect(screen.queryByRole("status")).toBeNull();

    const answer = deferred<string>();
    const request = trackSignerApproval("extension", () => answer.promise);
    expect(screen.queryByRole("status")).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SHOW_AFTER_MS);
    });
    const notice = screen.getByRole("status");
    expect(notice.textContent).toContain("Waiting for signer approval");
    expect(notice.textContent).toContain("browser extension");

    await act(async () => {
      answer.resolve("ok");
      await request;
    });
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("is fixed above dialogs", () => {
    useSignerApproval.setState({ pending: 1, kind: "remote", slow: false });
    render(<SignerApprovalNotice />);
    const style = getComputedStyle(screen.getByRole("status"));
    expect(style.position).toBe("fixed");
    expect(Number(style.zIndex)).toBeGreaterThan(1300);
  });

  it("mentions remote signers and how many requests wait", () => {
    useSignerApproval.setState({ pending: 2, kind: "remote", slow: false });
    render(<SignerApprovalNotice />);
    const notice = screen.getByRole("status");
    expect(notice.textContent).toContain("remote signer");
    expect(notice.textContent).toContain("2 requests are waiting");
  });

  it("says the signer may be offline after a while and offers Hide", async () => {
    vi.useFakeTimers();
    const stuck = deferred<string>();
    trackSignerApproval("remote", () => stuck.promise);
    render(<SignerApprovalNotice />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SLOW_AFTER_MS);
    });
    const notice = screen.getByRole("status");
    expect(notice.textContent).toContain("may be offline");
    expect(screen.queryByRole("button", { name: "Hide" })).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Hide" }));
    expect(screen.queryByRole("status")).toBeNull();
    stuck.resolve("late");
  });

  it("names the signer app for NIP-55", () => {
    useSignerApproval.setState({ pending: 1, kind: "signer-app", slow: false });
    render(<SignerApprovalNotice />);
    expect(screen.getByRole("status").textContent).toContain("signer app");
  });
});
