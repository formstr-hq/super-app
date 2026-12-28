import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { MAX_BODY, MAX_NOTIFICATIONS, MAX_TITLE, NotificationStore } from "./notifications";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("NotificationStore", () => {
  it("keeps recent notifications in order and cuts long text", () => {
    let now = 1000;
    const store = new NotificationStore(undefined, () => now++);
    const first = store.add({
      title: `  ${"t".repeat(MAX_TITLE + 50)}  `,
      body: ` ${"b".repeat(MAX_BODY + 50)} `,
      kind: "agent",
      sessionId: "s1",
      agent: "claude",
    });
    expect(first.title).toHaveLength(MAX_TITLE);
    expect(first.body).toHaveLength(MAX_BODY);
    expect(first).toMatchObject({ at: 1000, kind: "agent", sessionId: "s1", agent: "claude" });
    expect(first.id).toBeTruthy();
    expect(() => store.add({ title: "   " })).toThrow("title");
    for (let i = 0; i < MAX_NOTIFICATIONS; i++) store.add({ title: `n${i}` });
    const list = store.list();
    expect(list).toHaveLength(MAX_NOTIFICATIONS);
    expect(list.at(-1)?.title).toBe(`n${MAX_NOTIFICATIONS - 1}`);
    expect(list[0].title).toBe("n0");
  });

  it("survives a restart, and a damaged file starts empty", () => {
    const dir = mkdtempSync(join(tmpdir(), "karm-notifications-"));
    dirs.push(dir);
    const file = join(dir, "notifications.json");
    new NotificationStore(file).add({
      title: "Scheduled task failed",
      body: "offline",
      kind: "scheduled",
    });
    const loaded = new NotificationStore(file).list();
    expect(loaded).toMatchObject([
      { title: "Scheduled task failed", body: "offline", kind: "scheduled" },
    ]);
    expect(JSON.parse(readFileSync(file, "utf8")).notifications).toHaveLength(1);

    // A broken file doesn't stop notifications from being made.
    const damaged = join(dir, "damaged.json");
    writeFileSync(damaged, "{not json");
    expect(new NotificationStore(damaged).list()).toEqual([]);
    const store = new NotificationStore(file);
    store.add({ title: "Again" });
    expect(store.list().at(-1)?.title).toBe("Again");
  });

  it("removes one answered approval and keeps the others in its conversation", () => {
    const store = new NotificationStore();
    const first = store.add({ title: "First", kind: "permission", sessionId: "s1" });
    store.add({ title: "Second", kind: "permission", sessionId: "s1" });
    store.remove(first.id);
    expect(store.list().map((n) => n.title)).toEqual(["Second"]);
  });

  it("removes permission questions that were answered or cancelled", () => {
    const store = new NotificationStore();
    store.add({ title: "Needs approval", kind: "permission", sessionId: "s1" });
    store.add({ title: "Needs approval", kind: "permission", sessionId: "s2" });
    store.add({ title: "Claude finished", kind: "turn_done", sessionId: "s1" });
    store.removePermissions("s1");
    expect(store.list().map((n) => `${n.kind}:${n.sessionId}`)).toEqual([
      "permission:s2",
      "turn_done:s1",
    ]);
  });
});
