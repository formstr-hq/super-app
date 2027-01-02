import { expect, it, vi } from "vitest";

const app = vi.hoisted(() => ({ tell: (_: { isActive: boolean }) => {} }));
vi.mock("./platform", () => ({ isPhoneApp: () => true }));
vi.mock("@capacitor/app", () => ({
  App: {
    addListener: async (_: string, listener: typeof app.tell) => {
      app.tell = listener;
    },
  },
}));

import { tellRealVisibility } from "./realVisibility";

it("knows Karm is out of sight, also when the page thinks it's showing", () => {
  tellRealVisibility();
  const changed = vi.fn();
  document.addEventListener("visibilitychange", changed);
  expect(document.visibilityState).toBe("visible");
  app.tell({ isActive: false });
  expect([document.visibilityState, document.hidden]).toEqual(["hidden", true]);
  app.tell({ isActive: false });
  expect(changed).toHaveBeenCalledTimes(1);
  app.tell({ isActive: true });
  expect([document.visibilityState, document.hidden]).toEqual(["visible", false]);
  expect(changed).toHaveBeenCalledTimes(2);
});
