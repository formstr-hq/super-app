import { Box, Button, Switch, Typography } from "@mui/material";
import { useEffect, useState } from "react";

import {
  notificationPermission,
  readBackgroundNotificationsEnabled,
  readNotificationsEnabled,
  requestNotificationPermission,
  setBackgroundNotificationsEnabled,
  setNotificationsEnabled,
  syncBackgroundWatching,
  type NotificationPermissionStatus,
} from "../../karm/notifications";
import { isPhoneApp } from "../../karm/platform";

import { Row } from "./Row";

/** Device-local switch for agent notifications, and the system permission they need. */
export function NotificationSettings() {
  const [enabled, setEnabled] = useState(readNotificationsEnabled());
  const [background, setBackground] = useState(readBackgroundNotificationsEnabled());
  const [permission, setPermission] = useState<NotificationPermissionStatus>("default");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    void notificationPermission().then((p) => {
      if (live) setPermission(p);
    });
    return () => {
      live = false;
    };
  }, []);

  const ask = async () => {
    setBusy(true);
    try {
      const next = await requestNotificationPermission();
      setPermission(next);
      if (next === "granted") {
        setNotificationsEnabled(true);
        setEnabled(true);
        syncBackgroundWatching();
      }
    } finally {
      setBusy(false);
    }
  };

  const toggle = (on: boolean) => {
    setNotificationsEnabled(on);
    setEnabled(on);
    syncBackgroundWatching();
    if (on && permission === "default") void ask();
  };

  const toggleBackground = (on: boolean) => {
    setBackgroundNotificationsEnabled(on);
    setBackground(on);
    syncBackgroundWatching();
  };

  const hint = !enabled
    ? "Off on this device; your other devices still get them."
    : permission === "unsupported"
      ? "This device can't show system alerts; notifications still appear inside Karm."
      : permission === "granted"
        ? isPhoneApp()
          ? "Agent updates and requests on this device."
          : "Agent updates and requests, on all your devices."
        : permission === "denied"
          ? "System alerts are blocked in this device's settings."
          : "Allow Karm to show agent updates on this device.";

  const backgroundHint =
    permission === "granted"
      ? "Keeps a connection open in the background. Uses more battery."
      : "Needs system notifications allowed above first.";

  return (
    <>
      <Row title="Notifications" hint={hint}>
        <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
          {permission === "default" && (
            <Button size="small" variant="outlined" disabled={busy} onClick={() => void ask()}>
              Allow
            </Button>
          )}
          {permission === "denied" && (
            <Typography variant="caption" color="text.secondary">
              Blocked
            </Typography>
          )}
          <Switch
            checked={enabled}
            disabled={busy}
            onChange={(e) => toggle(e.target.checked)}
            inputProps={{ "aria-label": "Notifications" }}
          />
        </Box>
      </Row>
      {isPhoneApp() && (
        <Row title="Notify me in the background" hint={backgroundHint}>
          <Switch
            checked={background}
            disabled={!enabled || permission !== "granted"}
            onChange={(e) => toggleBackground(e.target.checked)}
            inputProps={{ "aria-label": "Notify me in the background" }}
          />
        </Row>
      )}
    </>
  );
}
