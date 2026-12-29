import { ThemeProvider } from "@mui/material/styles";
import { render, cleanup } from "@testing-library/react";
import { afterEach, describe, it, expect } from "vitest";

import { accentInk } from "../lib/moduleAccent";
import { getTheme } from "../theme";

import { Wordmark } from "./Wordmark";

afterEach(cleanup);

function renderAt(mode: "light" | "dark" = "light") {
  return render(
    <ThemeProvider theme={getTheme(mode)}>
      <Wordmark />
    </ThemeProvider>,
  );
}

/** The asterisk is the last path; the first is the "form" lettering. */
const starFill = (c: HTMLElement) => {
  const paths = c.querySelectorAll("path");
  return paths[paths.length - 1].getAttribute("fill");
};

describe("Wordmark", () => {
  it("uses the neutral ink on both grounds", () => {
    const { container } = renderAt("light");
    // A light page draws a dark lozenge, so the asterisk takes the dark neutral.
    expect(starFill(container)).toBe(accentInk(null, "dark"));
    cleanup();
    const { container: dark } = renderAt("dark");
    expect(starFill(dark)).toBe(accentInk(null, "light"));
  });

  it("keeps the lettering readable against the lozenge", () => {
    const { container } = renderAt("light");
    const theme = getTheme("light");
    const paths = container.querySelectorAll("path");
    expect(paths[0].getAttribute("fill")).toBe(theme.palette.background.default);
    expect(container.querySelector("rect")?.getAttribute("fill")).toBe(theme.palette.text.primary);
  });
});
