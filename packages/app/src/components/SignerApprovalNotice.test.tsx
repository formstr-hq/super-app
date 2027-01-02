import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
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
  vi.restoreAllMocks();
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

  it("is fixed above dialogs, portaled out of #root and reserves space", () => {
    const rect = {
      height: 44,
      width: 390,
      top: 0,
      left: 0,
      bottom: 44,
      right: 390,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(rect);
    useSignerApproval.setState({ pending: 1, kind: "remote", slow: false });
    render(<SignerApprovalNotice />);
    const notice = screen.getByRole("status");
    const style = getComputedStyle(notice);
    expect(style.position).toBe("fixed");
    expect(Number(style.zIndex)).toBeGreaterThan(1300);
    expect(notice.parentElement).toBe(document.body);
    expect(document.documentElement.style.getPropertyValue("--signer-approval-space")).toBe("44px");
  });

  it("stays visible to screen readers when a dialog hides body siblings", async () => {
    useSignerApproval.setState({ pending: 1, kind: "remote", slow: false });
    render(<SignerApprovalNotice />);
    const notice = screen.getByRole("status");
    notice.setAttribute("aria-hidden", "true");
    await waitFor(() => expect(notice.getAttribute("aria-hidden")).toBeNull());
  });

  it("mentions remote signers and how many requests wait", () => {
    useSignerApproval.setState({ pending: 2, kind: "remote", slow: false });
    render(<SignerApprovalNotice />);
    const notice = screen.getByRole("status");
    expect(notice.textContent).toContain("remote signer");
    expect(notice.textContent).toContain("2 requests are waiting");
  });

  it("says a remote signer may be offline after a while and offers Hide", async () => {
    vi.useFakeTimers();
    const stuck = deferred<string>();
    trackSignerApproval("remote", () => stuck.promise);
    render(<SignerApprovalNotice />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SLOW_AFTER_MS);
    });
    const notice = screen.getByRole("status");
    expect(notice.textContent).toContain("Approve the request in your remote signer.");
    expect(notice.textContent).toContain("may be offline");
    expect(screen.queryByRole("button", { name: "Hide" })).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Hide" }));
    expect(screen.queryByRole("status")).toBeNull();
    stuck.resolve("late");
  });

  it("keeps telling you where to approve an extension after a while", async () => {
    vi.useFakeTimers();
    const stuck = deferred<string>();
    trackSignerApproval("extension", () => stuck.promise);
    render(<SignerApprovalNotice />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SLOW_AFTER_MS);
    });
    const notice = screen.getByRole("status");
    expect(notice.textContent).toContain("Approve the request in your browser extension.");
    expect(notice.textContent).not.toContain("offline");
    expect(screen.queryByRole("button", { name: "Hide" })).not.toBeNull();
    stuck.resolve("late");
  });

  it("lets the keyboard reach Hide while a dialog holds focus", () => {
    vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue({
      length: 1,
      item: () => null,
      [Symbol.iterator]: function* () {},
    } as unknown as DOMRectList);
    const dialog = document.createElement("div");
    dialog.className = "MuiDialog-root";
    const paper = document.createElement("div");
    paper.setAttribute("role", "dialog");
    const first = document.createElement("button");
    first.textContent = "First";
    const second = document.createElement("button");
    second.textContent = "Second";
    paper.append(first, second);
    dialog.append(paper);
    document.body.append(dialog);
    useSignerApproval.setState({ pending: 1, kind: "extension", slow: true });
    render(<SignerApprovalNotice />);
    const hide = screen.getByRole("button", { name: "Hide" });

    second.focus();
    fireEvent.keyDown(second, { key: "Tab" });
    expect(document.activeElement).toBe(hide);
    fireEvent.keyDown(hide, { key: "Tab" });
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(first, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(hide);
    dialog.remove();
  });

  it("lets the keyboard reach Hide inside a drawer", () => {
    vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue({
      length: 1,
      item: () => null,
      [Symbol.iterator]: function* () {},
    } as unknown as DOMRectList);
    const drawer = document.createElement("div");
    drawer.className = "MuiDrawer-root";
    const paper = document.createElement("div");
    paper.className = "MuiDrawer-paper";
    const first = document.createElement("button");
    first.textContent = "First";
    const second = document.createElement("button");
    second.textContent = "Second";
    paper.append(first, second);
    drawer.append(paper);
    document.body.append(drawer);
    useSignerApproval.setState({ pending: 1, kind: "extension", slow: true });
    render(<SignerApprovalNotice />);
    const hide = screen.getByRole("button", { name: "Hide" });

    second.focus();
    fireEvent.keyDown(second, { key: "Tab" });
    expect(document.activeElement).toBe(hide);
    fireEvent.keyDown(hide, { key: "Tab" });
    expect(document.activeElement).toBe(first);
    drawer.remove();
  });

  it("names the signer app for NIP-55", () => {
    useSignerApproval.setState({ pending: 1, kind: "signer-app", slow: false });
    render(<SignerApprovalNotice />);
    expect(screen.getByRole("status").textContent).toContain("signer app");
  });
});
