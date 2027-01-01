import { Box, Button, IconButton, Typography } from "@mui/material";
import { X } from "lucide-react";
import { SnackbarProvider, useSnackbar } from "notistack";
import { useEffect, useRef } from "react";
import { useNavigate } from "react-router-dom";

import { useAgentStore } from "./agentStore";
import { useOrgAsks } from "./askStore";
import {
  subscribeNotificationToasts,
  subscribeOpenNotification,
  subscribeOpenPage,
  watchNotificationTaps,
  type KarmNotification,
} from "./notifications";

const TOAST_MS = 6000;

function NotificationListener() {
  const { enqueueSnackbar, closeSnackbar } = useSnackbar();
  const navigate = useNavigate();
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const pendingOpen = useRef<Partial<KarmNotification> | null>(null);
  const status = useAgentStore((s) => s.status);

  useEffect(() => {
    if (status !== "ready" && status !== "working") return;
    const waiting = pendingOpen.current;
    if (!waiting?.sessionId) return;
    pendingOpen.current = null;
    const agent = useAgentStore.getState();
    void agent.openConversation(waiting.sessionId, undefined, waiting.agent).catch(() => {});
  }, [status]);

  useEffect(() => {
    const pendingTimers = timers.current;
    const open = (n: Partial<KarmNotification>) => {
      // The question itself shows up on any page, so there's no conversation to open.
      if (n.kind === "organization") return void navigate("/projects");
      navigate("/agent");
      const agent = useAgentStore.getState();
      if (n.sessionId && (agent.status === "ready" || agent.status === "working")) {
        pendingOpen.current = null;
        void agent.openConversation(n.sessionId, undefined, n.agent).catch(() => {});
      } else if (n.sessionId) {
        // App was closed or still connecting: open it once the connection is ready.
        pendingOpen.current = n;
      }
    };

    /** Toasts about a question, which goes away once the question itself is shown. */
    const questions = new Set<string>();
    const stopAsks = useOrgAsks.subscribe(({ asks, botAsks }) => {
      if (!asks.length && !botAsks.length) return;
      for (const key of questions) {
        clearTimeout(pendingTimers.get(key));
        pendingTimers.delete(key);
        closeSnackbar(key);
      }
      questions.clear();
    });
    const stopToasts = subscribeNotificationToasts((n) => {
      const { asks, botAsks } = useOrgAsks.getState();
      if (n.kind === "organization" && (asks.length || botAsks.length)) return;
      const key = `karm-${n.id}-${Date.now()}`;
      if (n.kind === "organization") questions.add(key);
      const close = () => {
        const timer = pendingTimers.get(key);
        if (timer) clearTimeout(timer);
        pendingTimers.delete(key);
        questions.delete(key);
        closeSnackbar(key);
      };
      pendingTimers.set(key, setTimeout(close, TOAST_MS));
      enqueueSnackbar(
        <Box sx={{ minWidth: 0 }}>
          <Typography sx={{ fontWeight: 600, fontSize: 14 }}>{n.title}</Typography>
          {n.body && (
            <Typography sx={{ fontSize: 13, opacity: 0.85, overflowWrap: "anywhere", mt: 0.25 }}>
              {n.body}
            </Typography>
          )}
        </Box>,
        {
          key,
          variant: "info",
          // We keep the timer ourselves so resting the mouse on it doesn't keep it open.
          autoHideDuration: null,
          action: (
            <Box sx={{ display: "flex", alignItems: "center", gap: 0.25 }}>
              <Button
                size="small"
                color="inherit"
                onClick={() => {
                  close();
                  open(n);
                }}
              >
                Open
              </Button>
              <IconButton
                size="small"
                color="inherit"
                aria-label="Close notification"
                onClick={close}
              >
                <X size={15} />
              </IconButton>
            </Box>
          ),
        },
      );
    });
    const stopOpen = subscribeOpenNotification(open);
    const stopPages = subscribeOpenPage((path) => navigate(path));
    let stopTaps = () => {};
    let active = true;
    void watchNotificationTaps(open).then((stop) => {
      if (active) stopTaps = stop;
      else stop();
    });
    return () => {
      active = false;
      stopToasts();
      stopAsks();
      stopOpen();
      stopPages();
      stopTaps();
      for (const timer of pendingTimers.values()) clearTimeout(timer);
      pendingTimers.clear();
    };
  }, [enqueueSnackbar, closeSnackbar, navigate]);

  return null;
}

/**
 * Shows the agent's notifications as toasts at the top anywhere in the app,
 * and opens their conversation when a system notification or "Open" is chosen.
 */
export function NotificationToasts() {
  return (
    <SnackbarProvider maxSnack={3} anchorOrigin={{ vertical: "top", horizontal: "right" }}>
      <NotificationListener />
    </SnackbarProvider>
  );
}
