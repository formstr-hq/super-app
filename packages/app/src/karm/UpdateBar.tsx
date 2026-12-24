import { Box, Button, Typography } from "@mui/material";
import { useSnackbar } from "notistack";
import { useEffect } from "react";

import { isPhoneApp } from "./platform";
import { useUpdatesStore } from "./updates";

/** One line above the app while a new version is waiting. */
export function UpdateBar() {
  const { info, auto, state, version, error, updatedTo, apply } = useUpdatesStore();
  const { enqueueSnackbar } = useSnackbar();

  useEffect(() => {
    if (!updatedTo) return;
    enqueueSnackbar(`Karm was updated to ${updatedTo}`);
    useUpdatesStore.setState({ updatedTo: null });
  }, [updatedTo, enqueueSnackbar]);

  if (!version || (state !== "ready" && state !== "applying")) return null;
  const byItself = auto && !info?.asksFirst;
  const how = !byItself
    ? ""
    : isPhoneApp()
      ? " It installs when you leave the app."
      : " It restarts by itself when you’re away and no agent is working.";
  return (
    <Box
      role="status"
      sx={{
        display: "flex",
        alignItems: "center",
        gap: 1.5,
        px: 2,
        py: 0.5,
        flexShrink: 0,
        bgcolor: "background.paper",
        borderBottom: 1,
        borderColor: "divider",
      }}
    >
      <Typography sx={{ flex: 1, minWidth: 0, fontSize: 13 }}>
        {error
          ? `Karm ${version} couldn’t be installed: ${error}`
          : `Karm ${version} is ${byItself ? "ready" : "available"}.${how}`}
      </Typography>
      <Button size="small" disabled={state === "applying"} onClick={() => void apply()}>
        {state === "applying" ? "Updating…" : byItself ? "Restart now" : "Update"}
      </Button>
    </Box>
  );
}
