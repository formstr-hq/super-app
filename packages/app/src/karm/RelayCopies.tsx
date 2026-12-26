import { hostOf, type Copies, type RelayCopy } from "@formstr/core";
import type { KanbanBoard } from "@formstr/kanban-team";
import { Box, Button, Typography } from "@mui/material";
import { useCallback, useEffect, useRef, useState } from "react";

import { message, Problem } from "./projectParts";
import { compareBoard, teamRelays } from "./sharing";

const howIs = (problem: string) =>
  /didn't answer|timed out/.test(problem)
    ? "doesn’t answer"
    : /connection failed|websocket closed|not connected/.test(problem)
      ? "can’t connect (down, or refusing connections)"
      : /created_at.*(past|old)|too old/i.test(problem)
        ? "only takes changes from the last hour"
        : problem;

function has({ missing, problem }: RelayCopy, total: number, refused?: string): string {
  if (!missing) return `not checked: ${howIs(problem ?? "didn't answer")}`;
  if (missing.length === 0) return "has everything";
  return `has ${total - missing.length} of ${total}${refused ? `, ${howIs(refused)}` : ""}`;
}

/** What each relay has of a shared board, asked when this opens, and a way to fill the gaps. */
export function RelayCopies({
  openBoard,
  onAgain,
}: {
  openBoard: () => Promise<KanbanBoard>;
  /** Asked to look again: also have the computer send what it still has. */
  onAgain?: () => void;
}) {
  const [copies, setCopies] = useState<Copies | null>(null);
  const [refused, setRefused] = useState(new Map<string, string>());
  const [busy, setBusy] = useState<string | null>("Checking each relay…");
  const [problem, setProblem] = useState<string | null>(null);
  const open = useRef(openBoard);
  open.current = openBoard;
  const gone = useRef(false);

  const work = useCallback(async (resend?: Copies) => {
    setProblem(null);
    try {
      if (resend)
        setRefused(
          await teamRelays.resend(resend, (done, total) => {
            if (!gone.current) setBusy(`Sending ${done} of ${total}…`);
          }),
        );
      if (gone.current) return;
      setBusy("Checking each relay…");
      const found = await compareBoard(await open.current());
      if (!gone.current) setCopies(found);
    } catch (e) {
      if (!gone.current) setProblem(message(e));
    } finally {
      if (!gone.current) setBusy(null);
    }
  }, []);
  useEffect(() => {
    gone.current = false;
    void work();
    return () => void (gone.current = true);
  }, [work]);

  const total = copies?.events.length ?? 0;
  const whole = copies?.relays.filter((r) => r.missing?.length === 0).length ?? 0;
  return (
    <Box sx={{ mt: 0.5, fontSize: 13, color: "text.secondary" }}>
      {copies && (
        <>
          <Typography sx={{ fontSize: 13 }}>
            {total === 0
              ? "None of the relays that answered have anything of this board."
              : `${whole} of ${copies.relays.length} relays have everything: ${total} items, counting cards, comments and changes to the project’s people.`}
          </Typography>
          <Box component="ul" aria-label="Relays" sx={{ m: 0, mt: 0.5, p: 0, listStyle: "none" }}>
            {copies.relays.map((r) => (
              <Typography
                key={r.url}
                component="li"
                sx={{ fontSize: 13, overflowWrap: "anywhere" }}
              >
                {hostOf(r.url)}:{" "}
                {total === 0 && r.missing ? "has nothing" : has(r, total, refused.get(r.url))}
              </Typography>
            ))}
          </Box>
        </>
      )}
      <Problem text={problem} />
      {busy ? (
        <Typography role="status" sx={{ fontSize: 13, mt: 0.5 }}>
          {busy}
        </Typography>
      ) : (
        <Box sx={{ display: "flex", flexWrap: "wrap", gap: 1, mt: 0.5, ml: -0.5 }}>
          {copies?.relays.some((r) => r.missing?.length) && (
            <Button
              size="small"
              onClick={() => {
                setBusy("Sending…");
                void work(copies);
              }}
            >
              Send what’s missing
            </Button>
          )}
          <Button
            size="small"
            color="inherit"
            onClick={() => {
              setBusy("Checking each relay…");
              onAgain?.();
              void work();
            }}
          >
            Check again
          </Button>
        </Box>
      )}
    </Box>
  );
}
