import { Box, Button, Typography } from "@mui/material";
import { useSnackbar } from "notistack";
import { useEffect } from "react";
import { useNavigate } from "react-router-dom";

import { useAgentStore } from "./agentStore";
import {
  subscribeNotificationToasts,
  subscribeOpenNotification,
  type KarmNotification,
} from "./notifications";

/**
 * Shows the agent's notifications as toasts anywhere in the app, and opens
 * their conversation when a system notification (or "Open") is chosen.
 */
export function NotificationToasts() {
  const { enqueueSnackbar } = useSnackbar();
  const navigate = useNavigate();

  useEffect(() => {
    const open = (n: KarmNotification) => {
      navigate("/agent");
      const agent = useAgentStore.getState();
      if (n.sessionId && (agent.status === "ready" || agent.status === "working")) {
        void agent.openConversation(n.sessionId, undefined, n.agent).catch(() => {});
      }
    };

    const stopToasts = subscribeNotificationToasts((n) => {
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
          variant: "info",
          autoHideDuration: 6000,
          action: (
            <Button size="small" color="inherit" onClick={() => open(n)}>
              Open
            </Button>
          ),
        },
      );
    });
    const stopOpen = subscribeOpenNotification(open);
    return () => {
      stopToasts();
      stopOpen();
    };
  }, [enqueueSnackbar, navigate]);

  return null;
}
