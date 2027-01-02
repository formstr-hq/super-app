import { Box, Button, ButtonBase, CircularProgress, Typography } from "@mui/material";
import { ChevronRight, Plus } from "lucide-react";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";

import { useAuthStore } from "../stores";

import { AgentAccessDialog } from "./AgentAccess";
import { useAgentStore } from "./agentStore";
import { useBoards } from "./boards";
import { Unread } from "./chat/OrgChat";
import { readColumns } from "./columns";
import { progressText } from "./EpicRow";
import { Groups } from "./epics";
import { savedHomeNode } from "./homeNodeLink";
import { Invitations } from "./Invitations";
import { ConnectPrompt, KarmScreen } from "./KarmScreen";
import { OrgProjects, OrgSwitcher } from "./Organizations";
import { PERSONAL, useOrgsStore } from "./orgs";
import { ProjectDialog } from "./ProjectDialog";
import { SearchField, Section } from "./projectParts";
import { matches, type Project } from "./projects";
import { OldBoards, SharedProjects, SharedProjectsList, useSharedProjects } from "./SharedProjects";
import { coordinateOf } from "./sharing";

/** Why projects can't be shown yet, or null when they can. */
export function ProjectsUnavailable() {
  const status = useAgentStore((s) => s.status);
  const problem = useAgentStore((s) => s.problem);
  const retryNow = useAgentStore((s) => s.retryNow);
  const signedIn = useAuthStore((s) => !!s.pubkey);
  const name = savedHomeNode()?.name ?? "your computer";
  if (status === "unpaired") return signedIn ? <SharedProjects unpaired /> : <ConnectPrompt />;
  if (problem && (status === "offline" || status === "connecting"))
    return (
      <>
        <Box sx={{ textAlign: "center", py: 6 }}>
          <Typography color="text.secondary" sx={{ mb: 1.5 }}>
            {problem}
          </Typography>
          <Button onClick={retryNow} disabled={status === "connecting"}>
            {status === "connecting" ? "Trying…" : "Try again"}
          </Button>
        </Box>
        {signedIn && <SharedProjects />}
      </>
    );
  if (status === "ready" || status === "working")
    return (
      <Typography color="text.secondary" sx={{ textAlign: "center", py: 6 }}>
        Projects need the latest Karm on {name}. Update it there, then come back.
      </Typography>
    );
  return (
    <Box sx={{ textAlign: "center", py: 6 }}>
      <CircularProgress size={24} />
      <Typography color="text.secondary" sx={{ mt: 1.5 }}>
        Connecting to {name}…
      </Typography>
    </Box>
  );
}

function useChosenOrg() {
  const pubkey = useAuthStore((s) => s.pubkey);
  const chosen = useOrgsStore((s) => s.chosen);
  const orgs = useOrgsStore((s) => s.orgs);
  return { pubkey, chosen, orgs };
}

/** The projects of the organization being looked at. Personal, the default, has the ones you made. */
export function ProjectsPage() {
  const projects = useAgentStore((s) => s.projects);
  const connect = useAgentStore((s) => s.connect);

  useEffect(() => {
    void connect();
  }, [connect]);

  const { chosen, orgs, pubkey } = useChosenOrg();
  // Those in an organization are shown there, for as long as they're in it.
  const elsewhere = (p: Project) =>
    !!p.shared?.org && !p.shared.removed && !!pubkey && p.account?.pubkey === pubkey;
  // One switcher for all of them: it has dialogs, which stay open when what's below it changes.
  return (
    <KarmScreen>
      {(pubkey || projects) && <OrgSwitcher />}
      {!!projects?.length && <AcrossProjects projects={projects} />}
      {pubkey && chosen !== PERSONAL ? (
        <OrgProjects key={chosen} org={orgs.find((o) => o.id === chosen)} />
      ) : projects ? (
        <ProjectsView projects={projects.filter((p) => !elsewhere(p))} />
      ) : (
        <ProjectsUnavailable />
      )}
    </KarmScreen>
  );
}

/** What's about several projects: which ones agents can use, and epics with cards in more than one. */
function AcrossProjects({ projects }: { projects: Project[] }) {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const withBoards = projects.filter((p) => p.cards);
  const { boards } = useBoards(withBoards.map((p) => p.id));
  const groups = new Groups(
    withBoards.flatMap((p) => {
      const b = boards[p.id];
      return b
        ? [{ projectId: p.id, name: p.name, cards: b.cards, columns: readColumns(b.columns) }]
        : [];
    }),
  );
  const epics = groups
    .epics()
    .filter((f) => !f.finished)
    .map((f) => ({
      f,
      names: [...new Set([f.project, ...groups.work(f.card.id).map((c) => c.project)])],
    }))
    .filter(({ names }) => names.length > 1);
  return (
    <Box sx={{ mb: 2 }}>
      <Box sx={{ display: "flex", justifyContent: "flex-end" }}>
        <Button size="small" color="inherit" onClick={() => setOpen(true)}>
          Projects agents can use
        </Button>
      </Box>
      {epics.length > 0 && (
        <Section title="Epics across projects">
          {epics.map(({ f, names }) => (
            <ButtonBase
              key={`${f.projectId} ${f.card.id}`}
              onClick={() => navigate(`/projects/${f.projectId}?tab=board&card=${f.card.id}`)}
              sx={{ display: "flex", width: "100%", textAlign: "left", gap: 1, px: 1, py: 1 }}
            >
              <Box sx={{ flex: 1, minWidth: 0 }}>
                <Typography noWrap sx={{ fontWeight: 600, fontSize: 14.5 }}>
                  {f.card.title}
                </Typography>
                <Typography noWrap sx={{ fontSize: 13, color: "text.secondary" }}>
                  {names.join(", ")}
                </Typography>
              </Box>
              <Typography sx={{ fontSize: 13, color: "text.secondary", flexShrink: 0 }}>
                {progressText(groups.progress(f.card.id))}
              </Typography>
            </ButtonBase>
          ))}
        </Section>
      )}
      {open && <AgentAccessDialog projects={projects} onClose={() => setOpen(false)} />}
    </Box>
  );
}

/** Projects on this computer, plus the account's shared ones it doesn't have. */
function ProjectsView({ projects }: { projects: Project[] }) {
  const [creating, setCreating] = useState(false);
  const [query, setQuery] = useState("");
  const q = query.trim();
  const navigate = useNavigate();
  const shared = useSharedProjects();
  // A shared project this computer already has is shown once, as a local project.
  const localShared = new Set(projects.flatMap((p) => (p.shared ? [p.shared.coordinate] : [])));
  const extraShared = shared.boards?.filter((b) => !localShared.has(coordinateOf(b))) ?? null;
  const hasExtraShared = !!extraShared?.length;
  const showShared =
    hasExtraShared ||
    !!shared.problem ||
    shared.missed ||
    (projects.length === 0 && (shared.pending || shared.locked));
  const shown = projects
    .filter((p) => matches(q, p.name, p.goal, p.status, p.folderLabel ?? p.folder))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const sharedMatch = !!extraShared?.some((b) => matches(q, b.title, b.description));

  const newButton = (
    <Button
      variant="contained"
      startIcon={<Plus size={16} />}
      onClick={() => setCreating(true)}
      sx={{ flexShrink: 0 }}
    >
      New project
    </Button>
  );

  return (
    <>
      <Box sx={{ display: "flex", alignItems: "center", gap: 2, mb: 2.5 }}>
        <Typography component="h1" variant="h5" sx={{ fontWeight: 600, flex: 1 }}>
          Projects
        </Typography>
        {(projects.length > 0 || showShared) && newButton}
      </Box>
      <Invitations projects={projects} onOpen={(id) => navigate(`/projects/${id}`)} />
      {projects.length + (extraShared?.length ?? 0) > 1 && (
        <SearchField label="Find a project" value={query} onChange={setQuery} />
      )}
      {q && !shown.length && !sharedMatch && !shared.incomplete && (
        <Typography role="status" color="text.secondary" sx={{ py: 2 }}>
          No project matches. To find cards and conversations, use Search at the top.
        </Typography>
      )}
      {projects.length === 0 && !showShared ? (
        <Box sx={{ textAlign: "center", py: 6 }}>
          <Typography sx={{ fontWeight: 600, mb: 0.5 }}>No projects yet</Typography>
          <Typography color="text.secondary" sx={{ mb: 2.5, maxWidth: 380, mx: "auto" }}>
            Make one for work with a goal that you’ll come back to. Conversations stay separate
            unless you add them.
          </Typography>
          {newButton}
        </Box>
      ) : shown.length > 0 ? (
        <Box sx={{ borderTop: 1, borderColor: "divider" }}>
          {shown.map((p) => (
            <ButtonBase
              key={p.id}
              onClick={() => navigate(`/projects/${p.id}`)}
              sx={{
                display: "flex",
                width: "100%",
                textAlign: "left",
                gap: 1,
                px: 1,
                py: 1.5,
                borderBottom: 1,
                borderColor: "divider",
                "&:hover": { bgcolor: "action.hover" },
              }}
            >
              <Box sx={{ flex: 1, minWidth: 0 }}>
                <Typography noWrap sx={{ fontWeight: 600 }}>
                  {p.name}
                </Typography>
                {(p.status || p.goal) && (
                  <Typography noWrap sx={{ fontSize: 14, color: "text.secondary" }}>
                    {p.status || p.goal}
                  </Typography>
                )}
              </Box>
              <Unread room={p.shared?.coordinate} />
              {!!p.cards?.review && (
                <Typography sx={{ fontSize: 13, color: "text.secondary", flexShrink: 0 }}>
                  {p.cards.review} to review
                </Typography>
              )}
              <ChevronRight size={16} />
            </ButtonBase>
          ))}
        </Box>
      ) : null}
      {(q ? sharedMatch || shared.incomplete : showShared) && (
        <Box sx={{ mt: shown.length > 0 ? 4 : 0 }}>
          <Typography
            component="h2"
            variant="subtitle1"
            sx={{ fontWeight: 600, mb: 1.5, color: "text.secondary" }}
          >
            Shared projects
          </Typography>
          <SharedProjectsList state={shared} exclude={localShared} query={query} />
        </Box>
      )}
      {!q && <OldBoards boards={shared.old} />}
      {creating && (
        <ProjectDialog
          onClose={() => setCreating(false)}
          onSaved={(p) => navigate(`/projects/${p.id}`)}
        />
      )}
    </>
  );
}
