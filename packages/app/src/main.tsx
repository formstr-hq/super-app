import CssBaseline from "@mui/material/CssBaseline";
import { ThemeProvider } from "@mui/material/styles";
import { SnackbarProvider } from "notistack";
import { StrictMode, useMemo } from "react";
import { createRoot } from "react-dom/client";
import { RouterProvider } from "react-router-dom";

import "./index.css";
import { AuthDialogs } from "./components/AuthDialogs";
import { listenForPairLinks } from "./karm/deepLinks";
import { connectToOwnNode } from "./karm/desktopNode";
import { isDesktopApp } from "./karm/platform";
import { router } from "./router";
import { useAuthStore, useSettingsStore } from "./stores";
import { getTheme } from "./theme";

useAuthStore.getState().init();

// In the desktop app, connect to the home node bundled with it.
if (isDesktopApp()) void connectToOwnNode();
// In the phone app, pairing links (karm://pair…) open the pairing screen.
listenForPairLinks((to) => void router.navigate(to));

function ThemedApp() {
  const themeMode = useSettingsStore((s) => s.themeMode);
  const theme = useMemo(() => getTheme(themeMode), [themeMode]);
  return (
    <ThemeProvider theme={theme}>
      <CssBaseline />
      <SnackbarProvider maxSnack={3} anchorOrigin={{ vertical: "bottom", horizontal: "right" }}>
        <RouterProvider router={router} />
        <AuthDialogs />
      </SnackbarProvider>
    </ThemeProvider>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ThemedApp />
  </StrictMode>,
);
