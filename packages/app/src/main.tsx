import CssBaseline from "@mui/material/CssBaseline";
import { ThemeProvider } from "@mui/material/styles";
import { SnackbarProvider } from "notistack";
import { StrictMode, useMemo } from "react";
import { createRoot } from "react-dom/client";
import { RouterProvider } from "react-router-dom";

import "./index.css";
import { AuthDialogs } from "./components/AuthDialogs";
import { SignerApprovalNotice } from "./components/SignerApprovalNotice";
import { useAgentStore, watchConnection } from "./karm/agentStore";
import { listenForPairLinks } from "./karm/deepLinks";
import { connectToOwnNode } from "./karm/desktopNode";
import { savedHomeNode } from "./karm/homeNodeLink";
import { resyncAccount, startHomeNodeSync } from "./karm/homeNodeSync";
import { isDesktopApp } from "./karm/platform";
import { tellRealVisibility } from "./karm/realVisibility";
import { startUpdates } from "./karm/updates";
import { router } from "./router";
import { useAuthStore, useSettingsStore } from "./stores";
import { getTheme } from "./theme";

// Before anything asks whether Karm is on the screen.
tellRealVisibility();
useAuthStore.getState().init();

// In the desktop app, connect to the home node bundled with it.
if (isDesktopApp())
  void connectToOwnNode().then(() => {
    resyncAccount();
  });
// Signed in: bring this device's home nodes and connect to one automatically.
startHomeNodeSync();
// In the phone app, pairing links (karm://pair…) open the pairing screen.
listenForPairLinks((to) => void router.navigate(to));
// Reconnect as soon as Karm is opened again or the network changes.
watchConnection();
// Stay connected while Karm is open so the computer can notify this device anywhere in the app.
if (savedHomeNode()) void useAgentStore.getState().connect();
// The desktop and phone apps keep themselves up to date.
void startUpdates();
// Streams uploaded Formstr Drive recordings straight into a media element.
if ("serviceWorker" in navigator && window.isSecureContext) {
  window.addEventListener("load", () => {
    void navigator.serviceWorker.register("/sw.js").catch((error) => {
      console.warn("Failed to register the media service worker", error);
    });
  });
}

function ThemedApp() {
  const themeMode = useSettingsStore((s) => s.themeMode);
  const theme = useMemo(() => getTheme(themeMode), [themeMode]);
  return (
    <ThemeProvider theme={theme}>
      <CssBaseline />
      <SnackbarProvider maxSnack={3} anchorOrigin={{ vertical: "bottom", horizontal: "right" }}>
        <RouterProvider router={router} />
        <AuthDialogs />
        <SignerApprovalNotice />
      </SnackbarProvider>
    </ThemeProvider>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ThemedApp />
  </StrictMode>,
);
