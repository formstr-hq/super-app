import { Box, Button, CircularProgress, Tab, Tabs, Typography } from "@mui/material";
import { ArrowLeft } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";

import { karmRequest, useAgentStore } from "./agentStore";
import { AssignedToYou } from "./assignees";
import { CardWritesContext, giveCard, requestReview } from "./boards";
import { useChatStore } from "./chat/chatStore";
import { ProjectChat } from "./chat/ProjectChat";
import { COLUMNS, columnsOn, ColumnsContext } from "./columns";
import { KarmAccount } from "./KarmAccount";
import { KarmScreen } from "./KarmScreen";
import { ProjectBoard } from "./ProjectBoard";
import { ProjectCardDialog } from "./ProjectCardDialog";
import { Problem } from "./projectParts";
import { PublishingContext, type Publishing } from "./PublishStatus";
import { attachSharedProject, findSharedProject, peopleOn, mayChangeColumns } from "./sharing";
import { SyncLine } from "./SyncLine";
import { useSharedProject } from "./useSharedProject";

/** A shared project on a device that isn't connected to a computer: its board. */
export function SharedProjectPage() {
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const shared = useSharedProject(id);
  const {
    opened,
    writes,
    move,
    problem,
    failedMove,
    moving,
    current,
    saving,
    again,
    pubkey,
    locked,
  } = shared;
  const columns = useMemo(() => (opened ? columnsOn(opened.board) : [...COLUMNS]), [opened]);
  const card = opened?.cards.find((c) => c.id === params.get("card"));
  const connected = useAgentStore((s) => s.status === "ready" || s.status === "working");
  const hasAgents = useAgentStore((s) => s.agents.length > 0);
  const onComputer = connected && hasAgents;
  const chatting = params.get("tab") === "chat";
  const [savedFolder, setSavedFolder] = useState<string | undefined>();
  const coordinate = opened?.board ? `32301:${opened.board.pubkey}:${opened.board.id}` : undefined;
  const unread = useChatStore((s) => s.chats.find((c) => c.key === coordinate)?.unread ?? 0);
  useEffect(() => {
    setSavedFolder(undefined);
    if (!connected || !coordinate || !pubkey || locked) return;
    let over = false;
    void (async () => {
      try {
        const res = await karmRequest<{
          project?: { folder?: string; folderLabel?: string } | null;
        }>("projects/linked", { coordinate });
        if (!over) setSavedFolder(res?.project?.folderLabel ?? res?.project?.folder);
      } catch {
        /* this computer may be older, or the page went away meanwhile */
      }
    })();
    return () => {
      over = true;
    };
  }, [connected, coordinate, pubkey, locked]);
  const localProject = async (folder?: string) => {
    if (!opened) throw new Error("The board isn't open yet. Try again.");
    return attachSharedProject(opened.board, await findSharedProject(id), folder);
  };
  const runOnComputer = async (
    what: "give" | "review",
    agent?: string,
    {
      instructions,
      model,
      folder,
    }: { instructions?: string; model?: string; folder?: string } = {},
  ) => {
    const projectId = await localProject(folder);
    if (!card) return;
    if (what === "give") await giveCard(projectId, card.id, agent, model);
    else await requestReview(projectId, card.id, agent ?? "", instructions ?? "");
    navigate(`/projects/${projectId}?tab=board&card=${card.id}`);
  };

  const publishing: Publishing | null =
    opened && current
      ? {
          // Read from the relays, except a move that's still being saved.
          stateOf: (cardId) => ({ state: cardId === moving ? "waiting" : "sent" }),
          openBoard: () => Promise.resolve(opened.board),
        }
      : null;

  const page = (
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
          <Tabs
            value={chatting ? "chat" : "board"}
            onChange={(_, tab: string) => setParams(tab === "chat" ? { tab } : {})}
            aria-label="Project"
            sx={{ mt: 1, mb: 1, borderBottom: 1, borderColor: "divider" }}
          >
            <Tab value="board" label="Board" />
            <Tab value="chat" label={unread ? `Chat · ${unread} new` : "Chat"} />
          </Tabs>
          {chatting && <ProjectChat room={coordinate!} />}
          <Box hidden={chatting}>
            <Typography role="note" sx={{ my: 1, fontSize: 14, color: "text.secondary" }}>
              Agents, docs and conversations are on your computer. Connect to it to use them.
            </Typography>
            <SyncLine
              current={current}
              saving={saving}
              problem={problem}
              board={opened.board}
              onCheck={() => void shared.check()}
              checking={shared.checking}
              checkedAt={shared.checkedAt}
            />
            <Problem text={failedMove} />
            <AssignedToYou
              cards={opened.cards}
              me={pubkey ?? undefined}
              onOpen={(cardId) => setParams({ card: cardId })}
            />
            <ProjectBoard
              projectId={id}
              cards={opened.cards}
              onMove={(cardId, column, index) => void move(cardId, column, index).catch(() => {})}
              onOpen={(cardId) => setParams({ card: cardId })}
              onColumns={mayChangeColumns(opened.board, pubkey) ? writes.setColumns : undefined}
            />
          </Box>
          {card && (
            <ProjectCardDialog
              key={card.id}
              project={{ id }}
              card={card}
              onMove={(column) => move(card.id, column)}
              onOpenDoc={() => {}}
              onClose={() => setParams({})}
              board={() => Promise.resolve(opened.board)}
              projectFolder={savedFolder}
              me={pubkey ?? undefined}
              loadPeople={() => Promise.resolve(peopleOn(opened.board).map((p) => p.pubkey))}
              onGive={
                onComputer
                  ? (agent, model, folder) => runOnComputer("give", agent, { model, folder })
                  : undefined
              }
              onAskReview={
                onComputer
                  ? (agent, instructions, folder) =>
                      runOnComputer("review", agent, { instructions, folder })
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
  return (
    <ColumnsContext.Provider value={columns}>
      <PublishingContext.Provider value={publishing}>{page}</PublishingContext.Provider>
    </ColumnsContext.Provider>
  );
}
