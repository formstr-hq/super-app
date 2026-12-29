import type { KanbanBoard } from "@formstr/kanban-team";
import { Box, Link, Typography } from "@mui/material";
import { useState, useSyncExternalStore } from "react";

import { RelayCopies } from "./RelayCopies";
import { teamRelays } from "./sharing";

/** Whether what you see and what you changed is on the relays. Details say what each relay has. */
export function SyncLine({
  current,
  saving,
  problem,
  board,
  onCheck,
  checking,
  checkedAt,
}: {
  /** The relays have answered: this is the board as it is now. */
  current: boolean;
  saving: boolean;
  problem: string | null;
  board: KanbanBoard;
  onCheck: () => void;
  checking: boolean;
  /** When the relays last said what's on it. */
  checkedAt: Date | null;
}) {
  const [open, setOpen] = useState(false);
  const { sent } = useSyncExternalStore(teamRelays.onStatus, teamRelays.status);
  const text = saving
    ? "Saving…"
    : checking
      ? CHECKING
      : problem
        ? `This is the copy on this device. ${problem} Trying again.`
        : !current
          ? "This is the copy on this device. Checking for changes…"
          : upToDate(
              sent ? `Saved on ${sent.accepted.length} of ${sent.asked} relays` : "Up to date",
              checkedAt,
            );
  return (
    // Stays in view: a card is often added at the end of a long list.
    <Box
      sx={{ my: 1, py: 0.5, position: "sticky", top: 0, zIndex: 2, bgcolor: "background.default" }}
    >
      <StatusLine
        text={text}
        warn={!!problem && !saving}
        open={open}
        onToggle={() => setOpen(!open)}
        onCheck={onCheck}
        checking={checking}
      />
      {open && <RelayCopies openBoard={async () => board} />}
    </Box>
  );
}

export const CHECKING = "Checking for changes…";
/** So it's clear that checking did something, also when nothing had changed. */
export const upToDate = (text: string, at: Date | null) =>
  at ? `${text}, checked ${at.toLocaleTimeString([], { timeStyle: "short" })}` : text;

/** A line that says how sharing is going, with the relays behind "Details". */
export function StatusLine({
  text,
  warn = false,
  open,
  onToggle,
  onCheck,
  checking,
}: {
  text: string;
  warn?: boolean;
  open: boolean;
  onToggle: () => void;
  /** Ask the relays now whether anyone changed something. */
  onCheck: () => void;
  checking: boolean;
}) {
  const link = { fontSize: "inherit", verticalAlign: "baseline" };
  return (
    <Typography sx={{ fontSize: 13, color: warn ? "warning.main" : "text.secondary" }}>
      <span role="status">{text}</span>
      {" · "}
      {!checking && (
        <>
          <Link component="button" color="inherit" onClick={onCheck} sx={link}>
            Check for changes
          </Link>
          {" · "}
        </>
      )}
      <Link component="button" color="inherit" onClick={onToggle} aria-expanded={open} sx={link}>
        {open ? "Hide details" : "Details"}
      </Link>
    </Typography>
  );
}
