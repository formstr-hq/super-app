import { afterEach, describe, expect, it, vi } from "vitest";

import {
  approvalKindOf,
  hideSignerApprovals,
  resetSignerApprovals,
  SHOW_AFTER_MS,
  SLOW_AFTER_MS,
  trackSignerApproval,
  trackSignerApprovals,
  useSignerApproval,
} from "./signerApproval";

const deferred = <T>() => {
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

describe("signer approvals", () => {
  it("only external signers wait for the person", () => {
    expect(approvalKindOf("nip07")).toBe("extension");
    expect(approvalKindOf("nip46")).toBe("remote");
    expect(approvalKindOf("nip55")).toBe("signer-app");
    expect(approvalKindOf("local")).toBeNull();
    expect(approvalKindOf("guest")).toBeNull();
  });

  it("does not show for requests that answer quickly", async () => {
    vi.useFakeTimers();
    const quick = trackSignerApproval(
      "extension",
      () => new Promise<string>((resolve) => setTimeout(() => resolve("ok"), 40)),
    );
    await vi.advanceTimersByTimeAsync(40);
    expect(await quick).toBe("ok");
    expect(useSignerApproval.getState()).toEqual({ pending: 0, kind: null, slow: false });
    await vi.advanceTimersByTimeAsync(SHOW_AFTER_MS + 100);
    expect(useSignerApproval.getState()).toEqual({ pending: 0, kind: null, slow: false });
  });

  it("shows after a second of waiting, counts requests and stops when they settle", async () => {
    vi.useFakeTimers();
    const first = deferred<string>();
    const second = deferred<string>();
    const a = trackSignerApproval("remote", () => first.promise);
    const b = trackSignerApproval("remote", () => second.promise);
    expect(useSignerApproval.getState()).toEqual({ pending: 0, kind: null, slow: false });

    await vi.advanceTimersByTimeAsync(SHOW_AFTER_MS - 1);
    expect(useSignerApproval.getState().pending).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(useSignerApproval.getState()).toEqual({ pending: 2, kind: "remote", slow: false });

    first.resolve("yes");
    expect(await a).toBe("yes");
    expect(useSignerApproval.getState()).toEqual({ pending: 1, kind: "remote", slow: false });

    second.reject(new Error("Refused"));
    await expect(b).rejects.toThrow("Refused");
    expect(useSignerApproval.getState()).toEqual({ pending: 0, kind: null, slow: false });
  });

  it("says the signer may be offline after a while and can hide it until a new request", async () => {
    vi.useFakeTimers();
    const stuck = deferred<string>();
    const waiting = trackSignerApproval("remote", () => stuck.promise);
    await vi.advanceTimersByTimeAsync(SHOW_AFTER_MS);
    expect(useSignerApproval.getState()).toEqual({ pending: 1, kind: "remote", slow: false });

    await vi.advanceTimersByTimeAsync(SLOW_AFTER_MS - SHOW_AFTER_MS);
    expect(useSignerApproval.getState()).toEqual({ pending: 1, kind: "remote", slow: true });

    hideSignerApprovals();
    expect(useSignerApproval.getState()).toEqual({ pending: 0, kind: null, slow: false });
    await vi.advanceTimersByTimeAsync(SHOW_AFTER_MS);
    expect(useSignerApproval.getState().pending).toBe(0);

    const next = deferred<string>();
    const fresh = trackSignerApproval("extension", () => next.promise);
    expect(useSignerApproval.getState().pending).toBe(0);
    await vi.advanceTimersByTimeAsync(SHOW_AFTER_MS);
    expect(useSignerApproval.getState()).toEqual({ pending: 1, kind: "extension", slow: false });

    stuck.resolve("old");
    next.resolve("new");
    await Promise.all([waiting, fresh]);
    expect(useSignerApproval.getState()).toEqual({ pending: 0, kind: null, slow: false });
  });

  it("does not keep a notice for a request on a signer that was replaced", async () => {
    vi.useFakeTimers();
    const abandoned = deferred<string>();
    const stuck = trackSignerApproval("extension", () => abandoned.promise);
    await vi.advanceTimersByTimeAsync(SHOW_AFTER_MS);
    expect(useSignerApproval.getState().pending).toBe(1);

    resetSignerApprovals();
    expect(useSignerApproval.getState()).toEqual({ pending: 0, kind: null, slow: false });

    const next = deferred<string>();
    const current = trackSignerApproval("extension", () => next.promise);
    await vi.advanceTimersByTimeAsync(SHOW_AFTER_MS);
    abandoned.resolve("old");
    await stuck;
    expect(useSignerApproval.getState()).toEqual({ pending: 1, kind: "extension", slow: false });

    next.resolve("new");
    await current;
    expect(useSignerApproval.getState()).toEqual({ pending: 0, kind: null, slow: false });
  });

  it("leaves local signing alone and wraps every external signer operation", async () => {
    vi.useFakeTimers();
    const calls: string[] = [];
    const signer = {
      getPublicKey: async () => "pk",
      signEvent: async (e: object) => {
        calls.push("sign");
        return e;
      },
      encrypt: async () => "c04",
      decrypt: async () => "p04",
      nip44Encrypt: async () => "c44",
      nip44Decrypt: async () => "p44",
    };

    expect(trackSignerApprovals(signer as never, "local")).toBe(signer);

    const pending = deferred<string>();
    signer.signEvent = () => {
      calls.push("waiting");
      return pending.promise as never;
    };
    const wrapped = trackSignerApprovals(signer as never, "nip07");
    const signed = wrapped.signEvent({ kind: 1, content: "", tags: [], created_at: 0 });
    expect(useSignerApproval.getState().pending).toBe(0);
    await vi.advanceTimersByTimeAsync(SHOW_AFTER_MS);
    expect(useSignerApproval.getState()).toEqual({ pending: 1, kind: "extension", slow: false });
    pending.resolve("signed");
    await expect(signed).resolves.toBe("signed");
    expect(useSignerApproval.getState()).toEqual({ pending: 0, kind: null, slow: false });

    // Reading the public key doesn't ask for approval.
    await wrapped.getPublicKey();
    await wrapped.encrypt!("p", "x");
    await wrapped.decrypt!("p", "x");
    await wrapped.nip44Encrypt!("p", "x");
    await wrapped.nip44Decrypt!("p", "x");
    expect(calls).toContain("waiting");
    expect(useSignerApproval.getState()).toEqual({ pending: 0, kind: null, slow: false });
  });
});
