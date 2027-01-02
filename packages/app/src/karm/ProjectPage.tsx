import type { Org } from "@formstr/concord";
import {
  Box,
  Button,
  ButtonBase,
  CircularProgress,
  IconButton,
  Tab,
  Tabs,
  Typography,
} from "@mui/material";
import { ArrowLeft, Pencil, Trash2, X } from "lucide-react";
import { useCallback, useContext, useEffect, useMemo, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";

import { useAuthStore } from "../stores";

import { AccountName, useComputerAccounts } from "./accounts";
import { useAgentName, useNewConversation } from "./AgentMenu";
import { karmRequest, useAgentStore } from "./agentStore";
import { AssignedToYou, assignedTo, CardRow } from "./assignees";
import {
  CardWritesContext,
  saveColumns,
  useBoard,
  useBoards,
  useCardActivity,
  type ProjectCard,
} from "./boards";
import { useChatStore } from "./chat/chatStore";
import { ProjectChat } from "./chat/ProjectChat";
import { ColumnsContext, readColumns, type Column } from "./columns";
import { ago } from "./ConversationList";
import { DeleteProject } from "./DeleteProject";
import { Groups, GroupingContext, type Found, type Grouping, type Place } from "./epics";
import { FolderField } from "./FolderPicker";
import { savedHomeNode } from "./homeNodeLink";
import { KarmScreen } from "./KarmScreen";
import { MovedNote, MoveProject, useMoveTargets } from "./MoveProject";
import { OrgPeople } from "./OrgPeople";
import { chooseOrg, letBotIn, useBots, useOrgs, useOrgsStore } from "./orgs";
import { ownWrites } from "./orgSync";
import { PeopleDialog } from "./PeopleDialog";
import { ProjectBoard } from "./ProjectBoard";
import { ProjectCardDialog } from "./ProjectCardDialog";
import { ProjectDialog } from "./ProjectDialog";
import { DocRow, ProjectDoc, ProjectDocs, useDocs } from "./ProjectDocs";
import { EditableText, message, notSaved, Problem, Section } from "./projectParts";
import {
  projectIntro,
  readContext,
  saveContext,
  saveProject,
  unkeepConversation,
  type ContextFile,
  type KeptConversation,
  type Project,
} from "./projects";
import { ProjectsUnavailable } from "./ProjectsPage";
import { PublishingContext, type Publishing } from "./PublishStatus";
import { RelayCopies } from "./RelayCopies";
import {
  boardOf,
  changeProjectColumns,
  mayChangeProjectColumns,
  peopleIn,
  sendingText,
} from "./sharing";
import { CHECKING, StatusLine, upToDate } from "./SyncLine";

/** What agents read first in this project: the file itself, editable here. */
function Context({ project }: { project: Project }) {
  const [file, setFile] = useState<ContextFile | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      setFile(await readContext(project.id));
      setProblem(null);
    } catch (e) {
      setProblem(message(e));
    }
  }, [project.id]);
  useEffect(() => {
    void load();
  }, [load, project.context, project.folder]);

  if (!file)
    return (
      <Section title="Context">
        <Problem text={problem} />
        {!problem && (
          <Typography color="text.secondary" sx={{ fontSize: 14 }}>
            Opening {project.context}…
          </Typography>
        )}
      </Section>
    );
  // About four characters to a token.
  const tokens = Math.max(1, Math.round(file.text.length / 4000));
  return (
    <>
      <EditableText
        title="Context"
        mono
        text={file.text}
        empty="This file is empty."
        note={`${file.path} · about ${tokens}k tokens${tokens > 20 ? ". Shorter is better: agents read all of it." : ""}`}
        onSave={async (text) => setFile(await saveContext(project.id, text, file.version))}
      />
      <Button size="small" color="inherit" onClick={() => void load()} sx={{ mt: 0.5, ml: -0.5 }}>
        Reload from the computer
      </Button>
    </>
  );
}

function Kept({
  conversation: c,
  onOpen,
  onRemove,
}: {
  conversation: KeptConversation;
  onOpen: () => void;
  onRemove: () => void;
}) {
  const agent = useAgentName(c.agent);
  return (
    <Box
      sx={{ display: "flex", alignItems: "center", borderTop: 1, borderColor: "divider", gap: 0.5 }}
    >
      <ButtonBase
        onClick={onOpen}
        sx={{ flex: 1, minWidth: 0, display: "block", textAlign: "left", py: 1.25 }}
      >
        <Typography noWrap sx={{ fontSize: 14.5 }}>
          {c.title}
        </Typography>
        <Typography sx={{ fontSize: 12.5, color: "text.secondary" }}>
          {[agent, `added ${ago(c.addedAt)}`].filter(Boolean).join(" · ")}
        </Typography>
      </ButtonBase>
      <IconButton
        size="small"
        onClick={onRemove}
        aria-label={`Remove ${c.title} from the project`}
        title="Remove from project"
      >
        <X size={15} />
      </IconButton>
    </Box>
  );
}

type View = "overview" | "board" | "docs" | "chat";

/** What needs you first, then the board and docs in brief. */
function Glance({
  project,
  cards,
  go,
}: {
  project: Project;
  cards: ProjectCard[] | null;
  go: (to: { tab?: View; card?: string; doc?: string }) => void;
}) {
  const activity = useCardActivity();
  const { docs } = useDocs(project);
  const columns = useContext(ColumnsContext);
  const me = project.shared && project.account?.pubkey;
  // Yours are listed as such already.
  const mine = new Set(assignedTo(cards ?? [], me, columns));
  const waiting = (cards ?? []).filter(
    (c) => !mine.has(c) && (activity(c) === "asking" || (c.column === "review" && !activity(c))),
  );
  return (
    <>
      <AssignedToYou cards={cards ?? []} me={me} onOpen={(card) => go({ tab: "board", card })} />
      {waiting.length > 0 && (
        <Section title="Waiting for you">
          {waiting.map((c) => (
            <CardRow key={c.id} card={c} onOpen={() => go({ tab: "board", card: c.id })} />
          ))}
        </Section>
      )}
      <Section
        title="Board"
        action={
          <Button size="small" onClick={() => go({ tab: "board" })}>
            Open board
          </Button>
        }
      >
        <Typography sx={{ fontSize: 14, color: "text.secondary" }}>
          {cards?.length === 0
            ? "No cards yet. Add what needs doing, and give cards to an agent."
            : columns
                .map((c) => `${c.name} ${(cards ?? []).filter((x) => x.column === c.id).length}`)
                .join(" · ")}
        </Typography>
      </Section>
      <Section
        title="Docs"
        action={
          <Button size="small" onClick={() => go({ tab: "docs" })}>
            {docs && docs.length > 3 ? `All ${docs.length}` : "Open docs"}
          </Button>
        }
      >
        {docs?.length === 0 && (
          <Typography sx={{ fontSize: 14, color: "text.secondary" }}>No docs yet.</Typography>
        )}
        {docs?.slice(0, 3).map((d) => (
          <DocRow
            key={d.path}
            doc={d}
            project={project}
            onOpen={(doc) => go({ tab: "docs", doc })}
          />
        ))}
      </Section>
    </>
  );
}

/** Shown on a project that has no folder yet, so it can be given one where it lives. */
export function ProjectFolderPrompt({
  project,
  disabled,
}: {
  project: Project;
  disabled?: boolean;
}) {
  const [folder, setFolder] = useState("");
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const dismissedKey = `karm:project-folder-dismissed:${project.id}`;
  const [dismissed, setDismissed] = useState(() => {
    try {
      return localStorage.getItem(dismissedKey) === "1";
    } catch {
      return false;
    }
  });
  const computer = savedHomeNode()?.name ?? "your computer";
  const dismiss = () => {
    try {
      localStorage.setItem(dismissedKey, "1");
    } catch {
      /* storage unavailable: hide for now */
    }
    setDismissed(true);
  };
  const save = async () => {
    const chosen = folder.trim();
    if (!chosen) return;
    setSaving(true);
    setProblem(null);
    try {
      await saveProject({ id: project.id, folder: chosen });
      setFolder("");
    } catch (e) {
      setProblem(notSaved(e));
    } finally {
      setSaving(false);
    }
  };
  if (dismissed) return null;
  return (
    <Box
      sx={{ mt: 1.5, p: 1.5, border: 1, borderColor: "divider", borderRadius: 2 }}
      aria-label="Choose the project's folder"
    >
      <Typography sx={{ fontWeight: 600, fontSize: 14 }}>Choose this project's folder</Typography>
      <Typography sx={{ fontSize: 13, color: "text.secondary", mt: 0.25, mb: 1 }}>
        Agents on {computer} work in this folder for this project. Leave it empty to use {computer}
        's work folder instead.
      </Typography>
      <FolderField
        label="Project folder (optional)"
        placeholder="~/Documents/launch"
        helperText={`On ${computer}. Choose an existing folder, or type its path.`}
        value={folder}
        disabled={disabled || saving}
        onChange={setFolder}
      />
      <Box sx={{ display: "flex", justifyContent: "flex-end", gap: 1, mt: 1 }}>
        <Button size="small" color="inherit" onClick={dismiss}>
          Not now
        </Button>
        <Button
          size="small"
          variant="contained"
          disabled={disabled || saving || !folder.trim()}
          onClick={() => void save()}
        >
          {saving ? "Saving…" : "Save folder"}
        </Button>
      </Box>
      <Problem text={problem} />
    </Box>
  );
}

/** On a shared project only its owner and admins may; until that's known, nobody. */
function useMayChangeColumns(project: Project | undefined, showing: boolean): boolean {
  const [may, setMay] = useState(false);
  const shared = !!project?.shared;
  const ask = showing && shared && !project?.shared?.removed;
  useEffect(() => {
    setMay(false);
    if (!ask) return;
    let current = true;
    mayChangeProjectColumns(project!).then(
      (yes) => current && setMay(yes),
      () => {
        /* it can't be changed now either */
      },
    );
    return () => {
      current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the project changes with every card
  }, [ask, project?.id, project?.account?.pubkey]);
  return !!project && (!shared || may);
}

/** Which there are, and what changes in them. */
function KeepOrgsUpToDate() {
  useOrgs();
  return null;
}

/** One project: an overview, its board and its docs. */
export function ProjectPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const projects = useAgentStore((s) => s.projects);
  const connected = useAgentStore((s) => s.status === "ready" || s.status === "working");
  const connect = useAgentStore((s) => s.connect);
  const openConversation = useAgentStore((s) => s.openConversation);
  const fresh = useNewConversation();
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [people, setPeople] = useState(false);
  const [moving, setMoving] = useState(false);
  const signedIn = useAuthStore((s) => !!s.pubkey);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    void connect();
  }, [connect]);

  const project = projects?.find((p) => p.id === id);
  const [params, setParams] = useSearchParams();
  const mayMove = useMoveTargets(project).length > 0;
  const { org: orgId, coordinate, removed } = project?.shared ?? {};
  const owner = project?.account?.pubkey;
  /** In an organization what you change is signed here, not by way of the computer. */
  const own = useMemo(
    () =>
      id && orgId && coordinate && owner && !removed
        ? ownWrites(id, { org: orgId, coordinate }, owner)
        : undefined,
    [id, orgId, coordinate, owner, removed],
  );
  const board = useBoard(id ?? "", own?.move);
  const [looking, setLooking] = useState(false);
  const look = useCallback(() => setLooking(true), []);
  const onComputer = useContext(CardWritesContext);
  /** Other boards are only read when something here may be about them. */
  const across =
    board.canGroup &&
    params.get("tab") === "board" &&
    (looking ||
      !!params.get("card") ||
      !!board.cards?.some((c) => c.kind || c.parent || c.after?.length));
  const others = across ? (projects ?? []).filter((p) => p.id !== id && p.cards) : [];
  const more = useBoards(others.map((p) => p.id));
  const places = [
    ...(id && project ? [{ projectId: id, name: project.name, writes: own ?? onComputer }] : []),
    ...others.flatMap((p) => {
      if (!more.boards[p.id]?.grouping || p.shared?.removed) return [];
      const { org, coordinate } = p.shared ?? {};
      if (!org) return [{ projectId: p.id, name: p.name, writes: onComputer }];
      const owner = p.account?.pubkey;
      if (!coordinate || !owner) return [];
      // Signed here, like on its own page.
      const signed = () => ownWrites(p.id, { org, coordinate }, owner);
      const writes: Place["writes"] = {
        addCard: (...what) => signed().addCard(...what),
        updateCard: (...what) => signed().updateCard(...what),
      };
      return [{ projectId: p.id, name: p.name, writes }];
    }),
  ];
  const grouping: Grouping = {
    look,
    places,
    groups: new Groups([
      ...(id && project && board.cards
        ? [{ projectId: id, name: project.name, cards: board.cards, columns: board.columns }]
        : []),
      ...others.flatMap((p) => {
        const there = more.boards[p.id];
        return there
          ? [
              {
                projectId: p.id,
                name: p.name,
                cards: there.cards,
                columns: readColumns(there.columns),
              },
            ]
          : [];
      }),
    ]),
    can: board.canGroup,
    partly: more.loading || more.failed.length > 0,
    open: (f: Found) => navigate(`/projects/${f.projectId}?tab=board&card=${f.card.id}`),
  };
  const bots = useBots(removed ? undefined : orgId);
  const mayChange = useMayChangeColumns(project, params.get("tab") === "board");
  const accounts = useComputerAccounts();
  const unread = useChatStore((s) => s.chats.find((c) => c.key === coordinate)?.unread ?? 0);
  // In the address, so Back works and a card can be reopened.
  const go = ({ tab, card, doc }: { tab?: View; card?: string; doc?: string }) =>
    setParams({
      ...(tab && tab !== "overview" ? { tab } : {}),
      ...(card ? { card } : {}),
      ...(doc ? { doc } : {}),
    });
  const org = useOrgsStore((s) => s.orgs.find((o) => o.id === project?.shared?.org));
  const back = (
    <Button
      size="small"
      color="inherit"
      startIcon={<ArrowLeft size={15} />}
      onClick={() => {
        if (org) chooseOrg(org.id);
        navigate("/projects");
      }}
      sx={{ ml: -0.5, mb: 1 }}
    >
      {org?.name ?? "Projects"}
    </Button>
  );

  if (!projects)
    return (
      <KarmScreen>
        <ProjectsUnavailable />
      </KarmScreen>
    );
  if (!project)
    return (
      <KarmScreen>
        {back}
        <Typography color="text.secondary">This project no longer exists.</Typography>
      </KarmScreen>
    );

  const setColumns = (columns: Column[], before: Column[]) =>
    project.shared
      ? changeProjectColumns(project, columns, before)
      : saveColumns(project.id, columns);

  // A computer with an older Karm has projects but no boards or docs.
  const older = !project.cards;
  const asked = params.get("tab");
  // Every shared project has one.
  const room = project.shared && !project.shared.removed ? project.shared.coordinate : undefined;
  const view: View =
    !older && (asked === "board" || asked === "docs" || (asked === "chat" && room))
      ? (asked as View)
      : "overview";
  const cards = board.cards ?? [];
  const card = cards.find((c) => c.id === params.get("card"));
  const doc = params.get("doc");
  const { unpublished } = board;
  const publishing: Publishing | null =
    project.shared && !project.shared.removed && unpublished
      ? {
          stateOf: (cardId) => unpublished[cardId] ?? { state: "sent" },
          openBoard: () => boardOf(project),
          onAgain: () =>
            void karmRequest("share/refresh", { projectId: project.id }).catch(() => {}),
        }
      : null;

  const page = (
    <KarmScreen wide={view === "board"}>
      {signedIn && <KeepOrgsUpToDate />}
      {back}
      <Box sx={{ display: "flex", alignItems: "flex-start", gap: 0.5 }}>
        <Typography
          component="h1"
          variant="h5"
          sx={{ fontWeight: 600, flex: 1, minWidth: 0, overflowWrap: "anywhere" }}
        >
          {project.name}
        </Typography>
        {!older && (org || !project.shared?.org) && (
          <Button size="small" onClick={() => setPeople(true)} sx={{ flexShrink: 0, mt: 0.25 }}>
            {project.shared ? "People" : "Share"}
          </Button>
        )}
        {!older && mayMove && (
          <Button size="small" onClick={() => setMoving(true)} sx={{ flexShrink: 0, mt: 0.25 }}>
            Move
          </Button>
        )}
        <IconButton onClick={() => setEditing(true)} aria-label="Edit project" title="Edit">
          <Pencil size={17} />
        </IconButton>
        <IconButton onClick={() => setDeleting(true)} aria-label="Delete project" title="Delete">
          <Trash2 size={17} />
        </IconButton>
      </Box>
      {older ? (
        <Typography sx={{ mt: 1, fontSize: 14, color: "text.secondary" }}>
          The board and docs need the latest Karm on your computer.
        </Typography>
      ) : (
        <Tabs
          value={view}
          onChange={(_, tab: View) => go({ tab })}
          aria-label="Project"
          sx={{ mt: 1, mb: 1, borderBottom: 1, borderColor: "divider" }}
        >
          <Tab value="overview" label="Overview" />
          <Tab
            value="board"
            label={project.cards?.review ? `Board · ${project.cards.review} to review` : "Board"}
          />
          <Tab value="docs" label="Docs" />
          {room && <Tab value="chat" label={unread ? `Chat · ${unread} new` : "Chat"} />}
        </Tabs>
      )}
      <Problem text={problem ?? (older ? null : board.problem)} />
      {view === "chat" && room && <ProjectChat room={room} account={project.account?.pubkey} />}
      {project.shared && !project.shared.org && !project.shared.removed && !moving && (
        <MovedNote key={project.id} coordinate={project.shared.coordinate} project={project} />
      )}
      {project.shared && view !== "chat" && (
        <SharedNote project={project} shared={project.shared} onChecked={board.reload} />
      )}

      {org && project.shared && !project.shared.bot && !project.shared.removed && (
        <LetBotIn org={org} projectId={project.id} />
      )}

      {view === "board" && !board.cards && !board.problem && (
        <CircularProgress size={22} aria-label="Opening the board" />
      )}
      {view === "board" && board.cards && (
        <ProjectBoard
          projectId={project.id}
          cards={cards}
          onMove={(cardId, column, index) => void board.move(cardId, column, index).catch(() => {})}
          onOpen={(cardId) => go({ tab: "board", card: cardId })}
          onColumns={board.canHaveColumns && mayChange ? setColumns : undefined}
        />
      )}
      {view === "docs" &&
        (doc ? (
          <ProjectDoc
            key={doc}
            project={project}
            path={doc}
            cards={cards}
            onOpenCard={(cardId) => go({ tab: "board", card: cardId })}
            onBack={() => go({ tab: "docs" })}
          />
        ) : (
          <ProjectDocs project={project} onOpen={(path) => go({ tab: "docs", doc: path })} />
        ))}
      {view === "overview" && (
        <>
          {project.goal && (
            <Typography sx={{ mt: 0.5, whiteSpace: "pre-wrap" }}>{project.goal}</Typography>
          )}
          {project.folder ? (
            <Typography
              sx={{ mt: 0.5, fontSize: 13, color: "text.secondary", wordBreak: "break-all" }}
            >
              {project.folderLabel ?? project.folder}
            </Typography>
          ) : (
            // Not the same key as "Where it stands" below: React would leave copies of it behind.
            <ProjectFolderPrompt
              key={`folder-${project.id}`}
              project={project}
              disabled={!connected}
            />
          )}
          {project.account && (
            <Typography sx={{ mt: 0.5, fontSize: 13, color: "text.secondary" }}>
              {accounts && !accounts.includes(project.account.pubkey) ? (
                <>
                  <AccountName account={project.account} /> was removed from the computer, so work
                  here isn’t recorded as it. Edit the project to choose another.
                </>
              ) : (
                <>
                  Work from this computer is recorded as <AccountName account={project.account} />
                </>
              )}
            </Typography>
          )}
          <Button
            variant="contained"
            disabled={!connected}
            sx={{ mt: 2 }}
            onClick={(e) =>
              fresh.start(e.currentTarget, project.folder, () => navigate("/agent"), {
                id: project.id,
                name: project.name,
                intro: projectIntro(project),
              })
            }
          >
            Work on this with an agent
          </Button>
          {fresh.element}

          {!older && <Glance project={project} cards={board.cards} go={go} />}
          <EditableText
            key={project.id}
            title="Where it stands"
            text={project.status ?? ""}
            empty="Write a line or two, so you and your agent can pick it up later."
            onSave={(status) => saveProject({ id: project.id, status })}
          />

          {project.context && (older || !/\.(md|markdown)$/i.test(project.context)) && (
            <Context project={project} />
          )}

          <Section title="Kept conversations">
            {project.conversations.length === 0 ? (
              <Typography color="text.secondary" sx={{ fontSize: 14 }}>
                None. In Conversations, use “Add to project” on the ones worth keeping here.
              </Typography>
            ) : (
              project.conversations.map((c) => (
                <Kept
                  key={c.sessionId}
                  conversation={c}
                  onOpen={() => {
                    navigate("/agent");
                    void openConversation(c.sessionId, c.cwd, c.agent);
                  }}
                  onRemove={() => {
                    setProblem(null);
                    unkeepConversation(project.id, c.sessionId).catch((e) =>
                      setProblem(message(e)),
                    );
                  }}
                />
              ))
            )}
          </Section>
        </>
      )}

      {card && (
        <ProjectCardDialog
          key={card.id}
          project={project}
          card={card}
          onMove={(column) => board.move(card.id, column)}
          // In an organization everyone's agents work only for them.
          board={
            project.shared && !project.shared.removed && !project.shared.org
              ? () => boardOf(project)
              : undefined
          }
          me={project.shared && project.account?.pubkey}
          bots={bots}
          loadPeople={
            project.shared && !project.shared.removed ? () => peopleIn(project) : undefined
          }
          onOpenDoc={(path) => go({ tab: "docs", doc: path })}
          onClose={() => go({ tab: "board" })}
        />
      )}
      {people &&
        (org ? (
          <OrgPeople org={org} onClose={() => setPeople(false)} />
        ) : (
          <PeopleDialog project={project} onClose={() => setPeople(false)} />
        ))}
      {moving && <MoveProject project={project} onClose={() => setMoving(false)} />}
      {editing && <ProjectDialog project={project} onClose={() => setEditing(false)} />}
      {deleting && (
        <DeleteProject
          name={project.name}
          project={project}
          shared={project.shared?.removed ? undefined : project.shared}
          onClose={() => setDeleting(false)}
          onDeleted={() => {
            if (org) chooseOrg(org.id);
            navigate("/projects");
          }}
        />
      )}
    </KarmScreen>
  );
  return (
    <ColumnsContext.Provider value={board.columns}>
      <PublishingContext.Provider value={publishing}>
        <GroupingContext.Provider value={grouping}>
          <CardWritesContext.Provider value={own ?? onComputer}>{page}</CardWritesContext.Provider>
        </GroupingContext.Provider>
      </PublishingContext.Provider>
    </ColumnsContext.Provider>
  );
}

/** Until the person's bot is in the organization, this app asks about everything their agents change there. */
function LetBotIn({ org, projectId }: { org: Org; projectId: string }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const letIn = async () => {
    setBusy(true);
    setProblem(null);
    try {
      await letBotIn(org, projectId);
    } catch (e) {
      setProblem(message(e));
      setBusy(false);
    }
  };
  return (
    <Box sx={{ my: 1 }}>
      <Typography sx={{ fontSize: 14 }}>
        Your bot doesn’t work on this project yet, so you’re asked about each thing your agents
        change here.
      </Typography>
      <Button size="small" disabled={busy} onClick={() => void letIn()} sx={{ ml: -0.5 }}>
        {busy ? "Adding your bot…" : "Add your bot"}
      </Button>
      <Problem text={problem} />
    </Box>
  );
}

/** Whether others see the board as it is here, and why not. */
function SharedNote({
  project,
  shared,
  onChecked,
}: {
  project: Project;
  shared: NonNullable<Project["shared"]>;
  /** The computer has asked the relays: get its board again. */
  onChecked: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [checking, setChecking] = useState(false);
  const [checkedAt, setCheckedAt] = useState<Date | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const check = async () => {
    setChecking(true);
    setFailed(null);
    try {
      const now = await karmRequest<{ problem?: string }>("share/refresh", {
        projectId: project.id,
      });
      // What went wrong comes with the project, and is said below.
      if (!now?.problem) setCheckedAt(new Date());
      onChecked();
    } catch (e) {
      setFailed(message(e));
    } finally {
      setChecking(false);
    }
  };
  const text = shared.deleted
    ? "This project was deleted for everyone. This is the board as it was, and changes stay on this computer."
    : shared.removed
      ? "You’re no longer on this shared project. This is the board as it was, and changes stay on this computer."
      : shared.problem
        ? `${shared.problem}${shared.waiting ? " Your changes are kept here and sent later." : ""}`
        : shared.waiting
          ? sendingText(shared)
          : upToDate("The shared board is up to date", checkedAt);
  if (shared.removed)
    return (
      <Typography role="status" sx={{ my: 1, fontSize: 13, color: "text.secondary" }}>
        {text}
      </Typography>
    );
  return (
    <Box sx={{ my: 1 }}>
      <StatusLine
        text={checking ? CHECKING : text}
        open={open}
        onToggle={() => setOpen(!open)}
        onCheck={() => void check()}
        checking={checking}
      />
      <Problem text={failed} />
      {open && (
        <RelayCopies
          openBoard={() => boardOf(project)}
          onAgain={() =>
            void karmRequest("share/refresh", { projectId: project.id }).catch(() => {})
          }
        />
      )}
    </Box>
  );
}
