import { Box, Button, CircularProgress, Typography } from "@mui/material";
import { ArrowLeft } from "lucide-react";
import { useEffect, useRef } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";

import { useAgentStore } from "./agentStore";
import { CardWritesContext, giveCard, requestReview } from "./boards";
import { KarmAccount } from "./KarmAccount";
import { KarmScreen } from "./KarmScreen";
import { ProjectBoard } from "./ProjectBoard";
import { ProjectCardDialog } from "./ProjectCardDialog";
import { Problem } from "./projectParts";
import { attachSharedProject, findSharedProject } from "./sharing";
import { SyncLine } from "./SyncLine";
import { useSharedProject } from "./useSharedProject";

/** A shared project on a device that isn't connected to a computer: its board. */
export function SharedProjectPage() {
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const { opened, writes, move, problem, failedMove, current, saving, again, pubkey, locked } =
    useSharedProject(id);
  const card = opened?.cards.find((c) => c.id === params.get("card"));
  const connected = useAgentStore((s) => s.status === "ready" || s.status === "working");
  const hasAgents = useAgentStore((s) => s.agents.length > 0);
  const onComputer = connected && hasAgents;
  const localProject = async () => {
    if (!opened) throw new Error("The board isn't open yet. Try again.");
    return attachSharedProject(opened.board, await findSharedProject(id));
  };
  const runOnComputer = async (what: "give" | "review", agent?: string, instructions?: string) => {
    const projectId = await localProject();
    if (!card) return;
    if (what === "give") await giveCard(projectId, card.id, agent);
    else await requestReview(projectId, card.id, agent ?? "", instructions ?? "");
    navigate(`/projects/${projectId}?tab=board&card=${card.id}`);
  };

  // A connected computer makes a local copy of a shared board the first time
  // it's opened, so its agents (review, docs, conversations) work on any computer.
  const attachedFor = useRef<string | null>(null);
  const openCard = params.get("card");
  useEffect(() => {
    if (!opened || !onComputer || attachedFor.current === id) return;
    attachedFor.current = id;
    let cancelled = false;
    void (async () => {
      try {
        const projectId = await attachSharedProject(opened.board, await findSharedProject(id));
        if (cancelled) return;
        const q = new URLSearchParams({ tab: "board" });
        if (openCard) q.set("card", openCard);
        navigate(`/projects/${projectId}?${q.toString()}`, { replace: true });
      } catch {
        // Not now (locked, account not on the computer, offline): stay on the
        // relay-backed board; the buttons still try again when asked.
        attachedFor.current = null;
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [opened, onComputer, id, openCard, navigate]);

  return (
    <KarmScreen wide>
      <Box sx={{ display: "flex", justifyContent: "space-between", mb: 1 }}>
        <Button
          size="small"
          color="inherit"
          startIcon={<ArrowLeft size={15} />}
          onClick={() => navigate("/projects")}
          sx={{ ml: -0.5 }}
        >
          Projects
        </Button>
        {!pubkey && <KarmAccount />}
      </Box>
      {!pubkey && <Typography color="text.secondary">Sign in to see this project.</Typography>}
      {opened && writes && (
        <CardWritesContext.Provider value={writes}>
          <Typography
            component="h1"
            variant="h5"
            sx={{ fontWeight: 600, overflowWrap: "anywhere" }}
          >
            {opened.board.title}
          </Typography>
          {opened.board.description && (
            <Typography sx={{ mt: 0.5, whiteSpace: "pre-wrap" }}>
              {opened.board.description}
            </Typography>
          )}
          <Typography role="note" sx={{ my: 1, fontSize: 14, color: "text.secondary" }}>
            Agents, docs and conversations are on your computer. Connect to it to use them.
          </Typography>
          <SyncLine current={current} saving={saving} problem={problem} />
          <Problem text={failedMove} />
          <ProjectBoard
            projectId={id}
            cards={opened.cards}
            onMove={(cardId, column, index) => void move(cardId, column, index).catch(() => {})}
            onOpen={(cardId) => setParams({ card: cardId })}
          />
          {card && (
            <ProjectCardDialog
              key={card.id}
              project={{ id }}
              card={card}
              onMove={(column) => move(card.id, column)}
              onOpenDoc={() => {}}
              onClose={() => setParams({})}
              onGive={onComputer ? (agent) => runOnComputer("give", agent) : undefined}
              onAskReview={
                onComputer
                  ? (agent, instructions) => runOnComputer("review", agent, instructions)
                  : undefined
              }
            />
          )}
        </CardWritesContext.Provider>
      )}
      {!opened && <Problem text={problem} />}
      {pubkey && !opened && !problem && !locked && (
        <CircularProgress size={22} aria-label="Opening the board" />
      )}
      {pubkey && (problem || (locked && !opened)) && (
        <Button size="small" sx={{ mt: 1 }} onClick={again}>
          {locked ? "Unlock to see it" : "Try again"}
        </Button>
      )}
    </KarmScreen>
  );
}
