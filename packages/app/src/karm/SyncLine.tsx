import { hostOf, type RelayState } from "@formstr/core";
import { Box, Link, Typography } from "@mui/material";
import { useState, useSyncExternalStore } from "react";

import { teamRelays } from "./sharing";

const howIs = ({ ok, problem }: RelayState) =>
  ok === undefined
    ? "not tried yet"
    : ok
      ? "answers"
      : problem === "didn't answer" || problem === "connection timed out"
        ? "doesn’t answer"
        : problem === "connection failed" || problem === "websocket closed"
          ? "can’t connect (down, or refusing connections)"
          : (problem ?? "doesn’t work");

/** Whether what you see and what you changed is on the relays. Tap for each relay. */
export function SyncLine({
  current,
  saving,
  problem,
}: {
  /** The relays have answered: this is the board as it is now. */
  current: boolean;
  saving: boolean;
  problem: string | null;
}) {
  const [open, setOpen] = useState(false);
  const { relays, sent } = useSyncExternalStore(teamRelays.onStatus, teamRelays.status);
  const text = saving
    ? "Saving…"
    : problem
      ? `This is the copy on this device. ${problem} Trying again.`
      : !current
        ? "This is the copy on this device. Checking for changes…"
        : sent
          ? `Saved on ${sent.accepted.length} of ${sent.asked} relays`
          : "Up to date";
  return (
    // Stays in view: a card is often added at the end of a long list.
    <Box
      sx={{ my: 1, py: 0.5, position: "sticky", top: 0, zIndex: 2, bgcolor: "background.default" }}
    >
      <Typography
        sx={{ fontSize: 13, color: problem && !saving ? "warning.main" : "text.secondary" }}
      >
        <span role="status">{text}</span>
        {" · "}
        <Link
          component="button"
          color="inherit"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          sx={{ fontSize: "inherit", verticalAlign: "baseline" }}
        >
          {open ? "Hide details" : "Details"}
        </Link>
      </Typography>
      {open && (
        <Box component="ul" aria-label="Relays" sx={{ m: 0, mt: 0.5, p: 0, listStyle: "none" }}>
          {relays.map((r) => (
            <Typography
              key={r.url}
              component="li"
              sx={{ fontSize: 13, color: "text.secondary", overflowWrap: "anywhere" }}
            >
              {hostOf(r.url)}: {howIs(r)}
              {sent?.accepted.includes(r.url) && ", has your last change"}
            </Typography>
          ))}
        </Box>
      )}
    </Box>
  );
}
