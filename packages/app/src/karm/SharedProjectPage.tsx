import { Box, Button, CircularProgress, Tab, Tabs, Typography } from "@mui/material";
import { ArrowLeft, Trash2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";

import { karmRequest, useAgentStore } from "./agentStore";
import { AssignedToYou } from "./assignees";
import { CardWritesContext, giveCard, requestReview } from "./boards";
import { useChatStore } from "./chat/chatStore";
import { ProjectChat } from "./chat/ProjectChat";
import { COLUMNS, columnsOn, ColumnsContext } from "./columns";
import { DeleteProject, useWaysToDelete } from "./DeleteProject";
import { Groups, GroupingContext, type Found, type Grouping } from "./epics";
import { KarmAccount } from "./KarmAccount";
import { KarmScreen } from "./KarmScreen";
import { MovedNote } from "./MoveProject";
import {
  attachOrgProject,
  orgBoards,
  useBots,
  useComputerInOrg,
  useOrgs,
  useOrgsStore,
} from "./orgs";
import { ProjectBoard } from "./ProjectBoard";
import { ProjectCardDialog } from "./ProjectCardDialog";
import { message, Problem } from "./projectParts";
import { PublishingContext, type Publishing } from "./PublishStatus";
import { attachSharedProject, findSharedProject, peopleOn, mayChangeColumns } from "./sharing";
import { SyncLine } from "./SyncLine";
import { useSharedProject, type BoardSource } from "./useSharedProject";

/** A shared project on a device that isn't connected to a computer: its board. */
export function SharedProjectPage() {
  const { id = "" } = useParams();
  // It may have moved into one of them.
  useOrgs();
  return <BoardPage id={id} />;
}

/** The same for a project in an organization. */
export function OrgProjectPage() {
  const { org = "", id = "" } = useParams();
  const boards = useMemo(() => orgBoards(org), [org]);
  const name = useOrgsStore((s) => s.orgs.find((o) => o.id === org)?.name);
  return <BoardPage id={id} boards={boards} org={org} from={name} />;
}

function BoardPage({
  id,
  boards,
  org,
  from = "Projects",
}: {
  id: string;
  boards?: BoardSource;
  /** The organization it's in, if it's in one. */
  org?: string;
  /** Where the way back leads. */
  from?: string;
}) {
  const navigate = useNavigate();
  const bots = useBots(org);
  const computerInOrg = useComputerInOrg(org);
  const [params, setParams] = useSearchParams();
  const shared = useSharedProject(id, boards);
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
  const connect = useAgentStore((s) => s.connect);
  // Opened from a link, nothing has connected to the computer yet.
  useEffect(() => {
    void connect();
  }, [connect]);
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
  const [deleting, setDeleting] = useState(false);
  const [settingUp, setSettingUp] = useState(false);
  const [setUpProblem, setSetUpProblem] = useState<string | null>(null);
  /** Put the project on the computer: its page there has the folder, docs and conversations. */
  const setUp = async () => {
    setSettingUp(true);
    setSetUpProblem(null);
    try {
      navigate(`/projects/${await localProject()}`);
    } catch (e) {
      setSetUpProblem(message(e));
      setSettingUp(false);
    }
  };
  const ways = useWaysToDelete(coordinate ? { coordinate, org } : undefined, false);
  const localProject = async (folder?: string) => {
    if (!opened) throw new Error("The board isn't open yet. Try again.");
    return org
      ? attachOrgProject(org, opened.board, folder)
      : attachSharedProject(opened.board, await findSharedProject(id), folder);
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

  // Only this board is here, so cards on others are left out, and it says so.
  const grouping: Grouping = {
    groups: new Groups(
      opened ? [{ projectId: id, name: opened.board.title, cards: opened.cards, columns }] : [],
    ),
    can: !!opened,
    partly: true,
    alone: true,
    places: opened && writes ? [{ projectId: id, name: opened.board.title, writes }] : [],
    open: (f: Found) => setParams({ card: f.card.id }),
  };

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
          {from}
        </Button>
        {!pubkey && <KarmAccount />}
      </Box>
      {!pubkey && <Typography color="text.secondary">Sign in to see this project.</Typography>}
      {opened && writes && (
        <CardWritesContext.Provider value={writes}>
          <Box sx={{ display: "flex", alignItems: "flex-start", gap: 0.5 }}>
            <Typography
              component="h1"
              variant="h5"
              sx={{ fontWeight: 600, flex: 1, minWidth: 0, overflowWrap: "anywhere" }}
            >
              {opened.board.title}
            </Typography>
            {ways.length > 0 && (
              <Button
                size="small"
                color="inherit"
                startIcon={<Trash2 size={15} />}
                onClick={() => setDeleting(true)}
                sx={{ flexShrink: 0, mt: 0.25 }}
              >
                {ways[0] === "leave" ? "Leave" : "Delete"}
              </Button>
            )}
          </Box>
          {deleting && (
            <DeleteProject
              name={opened.board.title}
              shared={{ coordinate: coordinate!, org }}
              board={opened.board}
              onClose={() => setDeleting(false)}
              onDeleted={() => navigate("/projects")}
            />
          )}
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
              {org
                ? `Everyone in the organization sees this board. ${
                    onComputer
                      ? "Give your agent a card nobody has, and it’s assigned to you."
                      : "Connect to your computer to have your agents work on your cards."
                  }`
                : "Agents, docs and conversations are on your computer. Connect to it to use them."}
            </Typography>
            {onComputer && (
              <Button
                variant="contained"
                disabled={settingUp || !current}
                onClick={() => void setUp()}
                sx={{ mb: 1 }}
              >
                {settingUp ? "Setting it up on your computer…" : "Work on this with an agent"}
              </Button>
            )}
            {onComputer && org && computerInOrg === false && (
              <Typography sx={{ mb: 1, fontSize: 13, color: "text.secondary" }}>
                This adds your computer to the organization as your bot. Everyone in it sees that
                it’s yours; nobody else can. Only you can have it do things, unless you allow a
                request.
              </Typography>
            )}
            <Problem text={setUpProblem} />
            {!org && opened.board.team && (
              <MovedNote coordinate={coordinate!} firstKey={opened.board.team.firstKey} />
            )}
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
              // In an organization everyone's agents work only for them.
              board={org ? undefined : () => Promise.resolve(opened.board)}
              projectFolder={savedFolder}
              bots={bots}
              me={pubkey ?? undefined}
              loadPeople={() =>
                Promise.resolve(
                  peopleOn(opened.board)
                    // An organization's own key is nobody to give a card to.
                    .filter((p) => !org || p.role !== "owner")
                    .map((p) => p.pubkey),
                )
              }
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
      <PublishingContext.Provider value={publishing}>
        <GroupingContext.Provider value={grouping}>{page}</GroupingContext.Provider>
      </PublishingContext.Provider>
    </ColumnsContext.Provider>
  );
}
