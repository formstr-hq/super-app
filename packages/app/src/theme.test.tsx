import { IconButton } from "@mui/material";
import { ThemeProvider } from "@mui/material/styles";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { getTheme } from "./theme";

afterEach(() => {
  cleanup();
  localStorage.removeItem("formstr:theme");
  document.documentElement.classList.remove("dark");
});

it.each([
  ["light", "light"],
  ["dark", "dark"],
  ["system", "light"],
])("renders icon buttons with the saved theme %s", async (saved, expected) => {
  localStorage.setItem("formstr:theme", saved);
  vi.resetModules();
  const { useSettingsStore } = await import("./stores/settingsStore");
  const theme = getTheme(useSettingsStore.getState().themeMode);

  render(
    <ThemeProvider theme={theme}>
      <IconButton aria-label="Previous month" />
    </ThemeProvider>,
  );
  expect(screen.getByRole("button", { name: "Previous month" })).toBeVisible();
  expect(theme.palette.mode).toBe(expected);
});
