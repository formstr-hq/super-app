import { Box, Button, Paper, Typography, type Theme } from "@mui/material";
import { useEffect, useState } from "react";

import { useAuthStore } from "../stores";

import { useAgentStore } from "./agentStore";
import { useOrgAsks, type Ask, type AskAnswer } from "./askStore";
import { BotAskPanel } from "./BotAskPanel";
import { message, Problem } from "./projectParts";

/** What agents want to change on the card that's open. */
export function CardAsks({ projectId, cardId }: { projectId: string; cardId: string }) {
  const all = useOrgAsks((s) => s.asks);
  useEffect(() => {
    useOrgAsks.setState({ openCard: cardId });
    return () => useOrgAsks.setState({ openCard: null });
  }, [cardId]);
  // The organization's own page of a project knows it by another id than the computer does.
  const projects = useAgentStore((s) => s.projects);
  const here = (id: string) =>
    id === projectId ||
    !!projects?.some(
      ({ id: local, shared }) =>
        local === id && !!shared?.org && shared.coordinate.split(":")[2] === projectId,
    );
  const asks = all.filter((a) => here(a.projectId) && a.request.cardId === cardId);
  const account = useAuthStore((s) => s.pubkey);
  const bots = useOrgAsks((s) => s.botAsks).filter(
    (a) => here(a.projectId) && a.cardId === cardId && a.account === account,
  );
  if (bots.length && !asks.length)
    return <BotAskPanel key={bots[0].id} ask={bots[0]} more={bots.length - 1} inCard />;
  if (!asks.length) return null;
  return <AskPanel key={asks[0].request.id} ask={asks[0]} more={asks.length - 1} inCard />;
}

/**
 * Questions that go together: an agent adding several cards, or putting them in
 * an epic. Nothing else is asked about this way, and each is shown whole.
 */
export const together = (asks: Ask[]): Ask[] => {
  const fits = ({ request, problem }: Ask) =>
    !problem && (request.kind === "create" || request.kind === "content");
  const [first] = asks;
  return first && fits(first) ? asks.filter((a) => a.projectId === first.projectId && fits(a)) : [];
};

/** Several questions with one answer, or one at a time. */
export function AskTogether({ asks, onOneByOne }: { asks: Ask[]; onOneByOne: () => void }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // Only what was there when it was read: one that comes later isn't part of this yes.
  const [shown] = useState(asks);
  const answer = async (how: "once" | "deny") => {
    setBusy(true);
    setProblem(null);
    try {
      await (await import("./orgSync")).answerAsks(shown, how);
    } catch (e) {
      setProblem(message(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Paper
      role="region"
      aria-label="An agent needs your OK"
      elevation={8}
      sx={{ display: "flex", flexDirection: "column", p: 2, ...FLOATING }}
    >
      <Typography sx={{ fontWeight: 600 }}>{shown.length} changes to cards</Typography>
      <Typography sx={{ fontSize: 13, color: "text.secondary", overflowWrap: "anywhere" }}>
        {shown[0].project}, in {shown[0].org}. They’re sent under your name.
      </Typography>
      <Box sx={{ overflowY: "auto", minHeight: 0, my: 1 }} tabIndex={0}>
        {shown.map((a) => (
          <Box key={a.request.id} sx={{ py: 1, borderTop: 1, borderColor: "divider" }}>
            <Typography sx={{ fontSize: 14, fontWeight: 600, overflowWrap: "anywhere" }}>
              {a.says}
            </Typography>
            <Details of={a} />
          </Box>
        ))}
      </Box>
      <Problem text={problem} />
      <Box sx={{ display: "flex", flexWrap: "wrap", gap: 1 }}>
        <Button variant="contained" disabled={busy} onClick={() => void answer("once")}>
          Allow all {shown.length}
        </Button>
        <Button variant="outlined" disabled={busy} onClick={onOneByOne}>
          One by one
        </Button>
        <Button color="inherit" disabled={busy} onClick={() => void answer("deny")}>
          Deny all
        </Button>
      </Box>
    </Paper>
  );
}

const FLOATING = {
  position: "fixed",
  zIndex: (t: Theme) => t.zIndex.modal + 1,
  right: { xs: 8, sm: 20 },
  left: { xs: 8, sm: "auto" },
  bottom: { xs: 8, sm: 20 },
  width: { sm: 420 },
  maxHeight: "70dvh",
} as const;

function Details({ of }: { of: Ask }) {
  return of.details.map((d) => (
    <Box key={d.label} sx={{ mb: 1 }}>
      <Typography sx={{ fontSize: 12.5, color: "text.secondary" }}>{d.label}</Typography>
      <Typography sx={{ fontSize: 14, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
        {d.text}
      </Typography>
    </Box>
  ));
}

/**
 * One question. It floats over the page, or is part of an open card: a dialog
 * keeps the keyboard and screen readers to itself.
 */
export function AskPanel({ ask, more, inCard }: { ask: Ask; more: number; inCard?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const answer = async (how: AskAnswer) => {
    setBusy(true);
    setProblem(null);
    try {
      // Loaded when needed: it brings everything for signing along.
      await (await import("./orgSync")).answerAsk(ask, how);
    } catch (e) {
      setProblem(message(e));
    } finally {
      setBusy(false);
    }
  };
  // Adding or deleting a card is only ever allowed once.
  const once = ask.request.kind === "create" || ask.request.kind === "delete";
  return (
    <Paper
      role="region"
      aria-label="An agent needs your OK"
      elevation={inCard ? 0 : 8}
      variant={inCard ? "outlined" : "elevation"}
      sx={{
        display: "flex",
        flexDirection: "column",
        p: 2,
        ...(inCard ? { mt: 2 } : FLOATING),
      }}
    >
      <Typography sx={{ fontWeight: 600, overflowWrap: "anywhere" }}>{ask.says}</Typography>
      <Typography sx={{ fontSize: 13, color: "text.secondary", overflowWrap: "anywhere" }}>
        {ask.project}, in {ask.org}. It’s sent under your name.
      </Typography>
      <Box sx={{ overflowY: "auto", minHeight: 0, my: 1 }} tabIndex={0}>
        <Details of={ask} />
      </Box>
      <Problem text={problem ?? ask.problem ?? null} />
      <Box sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 1 }}>
        {!once && (
          <Button variant="contained" disabled={busy} onClick={() => void answer("card")}>
            Allow for this card
          </Button>
        )}
        <Button
          variant={once ? "contained" : "outlined"}
          disabled={busy}
          onClick={() => void answer("once")}
        >
          Allow once
        </Button>
        <Button color="inherit" disabled={busy} onClick={() => void answer("deny")}>
          Deny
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
