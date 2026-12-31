/** What needs you, across all projects and conversations on the connected computer. */
import { Box, Button, ButtonBase, CircularProgress, Typography } from "@mui/material";
import { useEffect, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";

import { projectNames } from "./AddToProject";
import { useAgentStore } from "./agentStore";
import { assignedTo } from "./assignees";
import { useBoards, useCardActivity, type ProjectCard } from "./boards";
import { useChatStore } from "./chat/chatStore";
import { roomPath } from "./chat/rooms";
import { readColumns } from "./columns";
import { ago, folderName } from "./ConversationList";
import { InvitationRows, useInvitations } from "./Invitations";
import { KarmScreen } from "./KarmScreen";
import { linkedSecret } from "./meet/room";
import { Section } from "./projectParts";
import type { Project } from "./projects";
import { ProjectsUnavailable } from "./ProjectsPage";

/** One thing to look at: what it is, where it belongs, and since when. */
function Row({
  title,
  where,
  when,
  warn,
  onOpen,
}: {
  title: string;
  where?: ReactNode;
  when?: string;
  warn?: boolean;
  onOpen: () => void;
}) {
  return (
    <ButtonBase
      onClick={onOpen}
      sx={{
        display: "flex",
        width: "100%",
        textAlign: "left",
        alignItems: "baseline",
        gap: 1.5,
        px: 1,
        py: 1.25,
        borderTop: 1,
        borderColor: "divider",
        "&:hover": { bgcolor: "action.hover" },
      }}
    >
      <Box sx={{ flex: 1, minWidth: 0 }}>
        <Typography sx={{ fontSize: 15, overflowWrap: "anywhere" }}>{title}</Typography>
        {where && (
          <Typography
            sx={{
              fontSize: 13,
              overflowWrap: "anywhere",
              color: warn ? "warning.main" : "text.secondary",
            }}
          >
            {where}
          </Typography>
        )}
      </Box>
      {when && (
        <Typography sx={{ flexShrink: 0, fontSize: 13, color: "text.secondary" }}>
          {ago(when)}
        </Typography>
      )}
    </ButtonBase>
  );
}

/** A section with its number of rows, or nothing without any. */
function Group({
  title,
  action,
  children,
}: {
  title: string;
  action?: ReactNode;
  children: ReactNode[];
}) {
  if (!children.length) return null;
  return (
    <Section title={`${title} · ${children.length}`} action={action}>
      {children}
    </Section>
  );
}

export function OverviewPage() {
  const projects = useAgentStore((s) => s.projects);
  const connect = useAgentStore((s) => s.connect);
  useEffect(() => {
    void connect();
  }, [connect]);
  return (
    <KarmScreen>{projects ? <Overview projects={projects} /> : <ProjectsUnavailable />}</KarmScreen>
  );
}

const newestFirst = (a: { card: ProjectCard }, b: { card: ProjectCard }) =>
  b.card.updatedAt.localeCompare(a.card.updatedAt);

function Overview({ projects }: { projects: Project[] }) {
  const navigate = useNavigate();
  const live = useAgentStore((s) => s.live);
  const sessions = useAgentStore((s) => s.sessions);
  const tabs = useAgentStore((s) => s.tabs);
  const repliedElsewhere = useAgentStore((s) => s.replied);
  const markRead = useAgentStore((s) => s.markRead);
  const scheduled = useAgentStore((s) => s.scheduled);
  const connected = useAgentStore((s) => s.status === "ready" || s.status === "working");
  const refreshSessions = useAgentStore((s) => s.refreshSessions);
  const openConversation = useAgentStore((s) => s.openConversation);
  const activity = useCardActivity();
  const invitations = useInvitations(projects);
  const chats = useChatStore((s) => s.chats);

  useEffect(() => {
    if (connected) void refreshSessions();
  }, [connected, refreshSessions]);

  // Others have no card that could need you: only shared ones have people to assign.
  const relevant = projects.filter((p) => p.cards && (p.shared || p.cards.review > 0));
  const { boards, failed, loading, retry } = useBoards(relevant.map((p) => p.id));

  const cardsOf = relevant.flatMap((project) =>
    (boards[project.id]?.cards ?? []).map((card) => ({ project, card })),
  );
  // Not while an agent is on it: then it's under "Needs your answer" or "Working now".
  const toReview = cardsOf
    .filter(({ card }) => card.column === "review" && !activity(card))
    .sort(newestFirst);
  const assigned = relevant.flatMap((project) =>
    assignedTo(
      boards[project.id]?.cards ?? [],
      project.shared && project.account?.pubkey,
      readColumns(boards[project.id]?.columns),
    )
      .filter((card) => card.column !== "review" && !activity(card))
      .map((card) => ({ project, card })),
  );

  /** A conversation, called what its card is called if it's an agent's work on one. */
  const conversation = (id: string, cwd?: string, agent?: string, title?: string) => {
    const known = sessions?.find((s) => s.sessionId === id);
    const on = cardsOf.find(({ card }) => card.sessionId === id || card.review?.sessionId === id);
    const folder = cwd ?? known?.cwd;
    return (
      <Row
        key={id}
        title={on?.card.title || known?.title || title || "Untitled conversation"}
        where={
          on?.project.name ||
          projectNames(projects, id).join(", ") ||
          (folder ? folderName(folder) : undefined)
        }
        when={known?.updatedAt}
        onOpen={() => {
          navigate("/agent");
          void openConversation(id, folder, agent ?? known?.agent);
        }}
      />
    );
  };
  const card = ({ project, card: c }: { project: Project; card: ProjectCard }) => (
    <Row
      key={`${project.id} ${c.id}`}
      title={c.title}
      where={project.name}
      when={c.updatedAt}
      onOpen={() => navigate(`/projects/${project.id}?tab=board&card=${c.id}`)}
    />
  );

  const asking = live.filter((l) => l.waiting);
  const working = live.filter((l) => l.busy && !l.waiting);
  // Each thing is listed once: not if it's asking or at work again, or its card is to be reviewed.
  const listed = new Set([
    ...[...asking, ...working].map((l) => l.sessionId),
    ...toReview.flatMap(({ card: c }) => [c.sessionId, c.review?.sessionId]),
  ]);
  const replied: { sessionId: string; cwd?: string; agent?: string; title?: string }[] = [
    ...tabs.flatMap((t) => (t.unread && t.sessionId ? [{ ...t, sessionId: t.sessionId }] : [])),
    ...repliedElsewhere,
  ].filter((r) => !listed.has(r.sessionId));
  const problems = [
    ...projects
      .filter((p) => p.shared?.problem)
      .map((p) => (
        <Row
          key={p.id}
          title={p.name}
          where={p.shared!.problem}
          warn
          onOpen={() => navigate(`/projects/${p.id}`)}
        />
      )),
    // Until it goes well again, or is turned off.
    ...(scheduled || [])
      .filter((t) => t.on && t.runs[0]?.state === "failed")
      .map((t) => (
        <Row
          key={t.id}
          title={t.name}
          where={["Scheduled task failed", t.runs[0].problem].filter(Boolean).join(" · ")}
          when={t.runs[0].at}
          warn
          onOpen={() => navigate(`/scheduled?task=${encodeURIComponent(t.id)}`)}
        />
      )),
  ];
  const unread = chats.filter((c) => c.unread);
  const nothing =
    !unread.length &&
    !invitations.found.length &&
    !asking.length &&
    !replied.length &&
    !toReview.length &&
    !assigned.length &&
    !problems.length;
  // Without an account nobody can invite you.
  const unchecked = invitations.signedIn && !invitations.looking && !invitations.looked;

  return (
    <>
      <Typography component="h1" variant="h5" sx={{ fontWeight: 600 }}>
        Overview
      </Typography>
      {!connected && (
        <Typography role="status" sx={{ mt: 1, fontSize: 14, color: "text.secondary" }}>
          Your computer isn’t connected right now. This is how things last were.
        </Typography>
      )}
      {invitations.found.length > 0 && (
        <Section title={`Invitations · ${invitations.found.length}`}>
          <InvitationRows invitations={invitations} onOpen={(id) => navigate(`/projects/${id}`)} />
        </Section>
      )}
      <Group title="Needs your answer">
        {asking.map((l) => conversation(l.sessionId, l.cwd, l.agent))}
      </Group>
      <Group
        title="New replies"
        action={
          <Button size="small" onClick={() => markRead(replied.map((r) => r.sessionId))}>
            Mark all as read
          </Button>
        }
      >
        {replied.map((r) => conversation(r.sessionId, r.cwd, r.agent, r.title))}
      </Group>
      <Group title="New messages">
        {unread.map((c) => (
          <Row
            key={c.key}
            title={c.last && !linkedSecret(c.last.text) ? c.last.text.slice(0, 140) : "Call"}
            where={
              <>
                {c.key.startsWith("everyone:") ? "Everyone" : c.name} · {c.unread} new
              </>
            }
            when={c.last && new Date(c.last.at * 1000).toISOString()}
            onOpen={() => navigate(roomPath(c.key, projects))}
          />
        ))}
      </Group>
      <Group title="To review">{toReview.map(card)}</Group>
      <Group title="Assigned to you">{assigned.map(card)}</Group>
      <Group title="Problems">{problems}</Group>
      {(loading && connected) || invitations.looking ? (
        <CircularProgress size={22} aria-label="Looking for what needs you" sx={{ mt: 3 }} />
      ) : (
        nothing &&
        connected &&
        !failed.length &&
        !unchecked && (
          <Typography color="text.secondary" sx={{ mt: 3 }}>
            Nothing needs you right now.
          </Typography>
        )
      )}
      {unchecked && (
        <Typography role="status" sx={{ mt: 2, fontSize: 14, color: "text.secondary" }}>
          {invitations.problem
            ? `Couldn’t check for invitations. ${invitations.problem}`
            : "Invitations to projects haven’t been checked: your account is locked."}{" "}
          <Button size="small" onClick={invitations.check}>
            {invitations.problem ? "Try again" : "Unlock and check"}
          </Button>
        </Typography>
      )}
      {connected && failed.length > 0 && (
        <Typography role="alert" sx={{ mt: 2, fontSize: 14, color: "text.secondary" }}>
          Couldn’t look at{" "}
          {relevant
            .filter((p) => failed.includes(p.id))
            .map((p) => p.name)
            .join(", ")}
          .{" "}
          <Button size="small" onClick={retry}>
            Try again
          </Button>
        </Typography>
      )}
      <Group title="Working now">
        {working.map((l) => conversation(l.sessionId, l.cwd, l.agent))}
      </Group>
    </>
  );
}
