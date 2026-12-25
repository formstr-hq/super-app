import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PairPage } from "./PairPage";

const pointer = (coarse: boolean) =>
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(pointer: coarse)" && coarse,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));

const connect = () => {
  render(
    <MemoryRouter initialEntries={["/pair"]}>
      <PairPage />
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Connect to my computer" }));
};

describe("connecting a device", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("asks a computer for the link", () => {
    pointer(false);
    connect();
    expect(screen.getByRole("heading", { name: "Paste the link" })).toBeTruthy();
  });

  it("opens the camera on a phone or tablet", () => {
    pointer(true);
    connect();
    expect(screen.getByText("Point at the code on your computer")).toBeTruthy();
  });
});
