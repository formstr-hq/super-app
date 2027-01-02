import { Box, Button, Paper, Typography } from "@mui/material";
import { useState } from "react";

import { AccountName } from "./accounts";
import { karmRequest } from "./agentStore";
import type { AskAnswer, BotAsk } from "./askStore";
import { ago } from "./ConversationList";
import { message, Problem } from "./projectParts";

/** Somebody else wants this account's bot to do something: nothing starts before a yes. */
export function BotAskPanel({
  ask,
  more,
  inCard,
}: {
  ask: BotAsk;
  more: number;
  inCard?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const answer = async (how: AskAnswer) => {
    setBusy(true);
    setProblem(null);
    try {
      await karmRequest("bot/answer", { id: ask.id, answer: how, account: ask.account });
    } catch (e) {
      setProblem(message(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Paper
      role="region"
      aria-label="Your bot got a request"
      elevation={inCard ? 0 : 8}
      variant={inCard ? "outlined" : "elevation"}
      sx={{
        display: "flex",
        flexDirection: "column",
        p: 2,
        ...(inCard
          ? { mt: 2 }
          : {
              position: "fixed",
              zIndex: (t) => t.zIndex.modal + 1,
              right: { xs: 8, sm: 20 },
              left: { xs: 8, sm: "auto" },
              bottom: { xs: 8, sm: 20 },
              width: { sm: 420 },
              maxHeight: "70dvh",
            }),
      }}
    >
      <Typography sx={{ fontWeight: 600, overflowWrap: "anywhere" }}>
        {ask.late ? (
          "You asked your bot this while your computer was off. Still do it?"
        ) : ask.botOf ? (
          <>
            A bot of <AccountName account={{ pubkey: ask.botOf }} /> asks your bot to do this
          </>
        ) : (
          <>
            <AccountName account={ask.from} /> asks your bot to do this
          </>
        )}
      </Typography>
      <Typography sx={{ fontSize: 13, color: "text.secondary", overflowWrap: "anywhere" }}>
        On “{ask.card}” in {ask.project} · {ago(new Date(ask.at * 1000).toISOString())}
      </Typography>
      <Box sx={{ overflowY: "auto", minHeight: 0, my: 1 }} tabIndex={0}>
        <Typography sx={{ fontSize: 14, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
          {ask.text}
        </Typography>
      </Box>
      {!ask.late && (
        <Typography sx={{ fontSize: 13, color: "text.secondary", mb: 1 }}>
          It runs on your computer with your AI account, and can use the project’s files there. It
          doesn’t get your connections or your Drive.
        </Typography>
      )}
      <Problem text={problem} />
      <Box sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 1 }}>
        <Button variant="contained" disabled={busy} onClick={() => void answer("once")}>
          {ask.late ? "Do it" : "Allow once"}
        </Button>
        {!ask.late && !ask.botOf && (
          <Button
            variant="outlined"
            disabled={busy}
            title="Whatever they ask on this card, until it’s done"
            onClick={() => void answer("card")}
          >
            Allow for this card
          </Button>
        )}
        <Button color="inherit" disabled={busy} onClick={() => void answer("deny")}>
          {ask.late ? "Don’t" : "Deny"}
        </Button>
        {more > 0 && (
          <Typography sx={{ fontSize: 13, color: "text.secondary", ml: "auto" }}>
            {more} more
          </Typography>
        )}
      </Box>
    </Paper>
  );
}
