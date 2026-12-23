import {
  Box,
  Button,
  ButtonBase,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  TextField,
  Typography,
} from "@mui/material";
import { ArrowLeft, Pencil, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useNavigate, useParams } from "react-router-dom";

import { useAgentName, useNewConversation } from "./AgentMenu";
import { useAgentStore } from "./agentStore";
import { ago } from "./ConversationList";
import { KarmScreen } from "./KarmScreen";
import { Markdown } from "./Markdown";
import { ProjectDialog } from "./ProjectDialog";
import {
  deleteProject,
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

const message = (e: unknown) => (e as Error)?.message || "That didn't work. Try again.";

function Section({
  title,
  action,
  children,
}: {
  title: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Box component="section" sx={{ mt: 3.5 }}>
      <Box sx={{ display: "flex", alignItems: "center", minHeight: 34, mb: 0.5 }}>
        <Typography component="h2" sx={{ fontWeight: 600, fontSize: 15, flex: 1 }}>
          {title}
        </Typography>
        {action}
      </Box>
      {children}
    </Box>
  );
}

function Problem({ text }: { text: string | null }) {
  if (!text) return null;
  return (
    <Typography role="alert" sx={{ color: "error.main", fontSize: 14, my: 1 }}>
      {text}
    </Typography>
  );
}

/** Text shown formatted, with Edit → Save / Cancel. */
function EditableText({
  title,
  text,
  empty,
  mono,
  note,
  onSave,
}: {
  title: string;
  text: string;
  empty?: string;
  mono?: boolean;
  note?: string;
  onSave: (text: string) => Promise<unknown>;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const stop = () => {
    setDraft(null);
    setProblem(null);
  };
  const save = async () => {
    if (draft === null) return;
    setSaving(true);
    try {
      await onSave(draft);
      stop();
    } catch (e) {
      setProblem(message(e));
    } finally {
      setSaving(false);
    }
  };
  return (
    <Section
      title={title}
      action={
        draft === null ? (
          <Button size="small" onClick={() => setDraft(text)} aria-label={`Edit ${title}`}>
            Edit
          </Button>
        ) : (
          <>
            <Button size="small" color="inherit" onClick={stop}>
              Cancel
            </Button>
            <Button size="small" disabled={saving} onClick={() => void save()}>
              Save
            </Button>
          </>
        )
      }
    >
      {note && (
        <Typography sx={{ fontSize: 13, color: "text.secondary", mb: 1, wordBreak: "break-all" }}>
          {note}
        </Typography>
      )}
      <Problem text={problem} />
      {draft !== null ? (
        <TextField
          fullWidth
          multiline
          autoFocus
          minRows={mono ? 10 : 3}
          maxRows={24}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          slotProps={{
            htmlInput: {
              "aria-label": title,
              style: mono ? { fontFamily: "monospace", fontSize: 13 } : undefined,
            },
          }}
        />
      ) : text.trim() ? (
        <Box sx={mono ? { maxHeight: 420, overflowY: "auto" } : undefined}>
          <Markdown text={text} />
        </Box>
      ) : (
        <Typography color="text.secondary" sx={{ fontSize: 14 }}>
          {empty}
        </Typography>
      )}
    </Section>
  );
}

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

/** One project: its goal, where it stands, its context, and what you kept. */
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
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    void connect();
  }, [connect]);

  const project = projects?.find((p) => p.id === id);
  const back = (
    <Button
      size="small"
      color="inherit"
      startIcon={<ArrowLeft size={15} />}
      onClick={() => navigate("/projects")}
      sx={{ ml: -0.5, mb: 1 }}
    >
      Projects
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

  return (
    <KarmScreen>
      {back}
      <Box sx={{ display: "flex", alignItems: "flex-start", gap: 0.5 }}>
        <Typography
          component="h1"
          variant="h5"
          sx={{ fontWeight: 600, flex: 1, minWidth: 0, overflowWrap: "anywhere" }}
        >
          {project.name}
        </Typography>
        <IconButton onClick={() => setEditing(true)} aria-label="Edit project" title="Edit">
          <Pencil size={17} />
        </IconButton>
        <IconButton onClick={() => setDeleting(true)} aria-label="Delete project" title="Delete">
          <Trash2 size={17} />
        </IconButton>
      </Box>
      {project.goal && (
        <Typography sx={{ mt: 0.5, whiteSpace: "pre-wrap" }}>{project.goal}</Typography>
      )}
      {project.folder && (
        <Typography sx={{ mt: 0.5, fontSize: 13, color: "text.secondary", wordBreak: "break-all" }}>
          {project.folderLabel ?? project.folder}
        </Typography>
      )}
      <Button
        variant="contained"
        disabled={!connected}
        sx={{ mt: 2 }}
        onClick={(e) =>
          fresh.start(e.currentTarget, project.folder, () => navigate("/agent"), {
            name: project.name,
            intro: projectIntro(project),
          })
        }
      >
        Work on this with an agent
      </Button>
      {fresh.element}
      <Problem text={problem} />

      <EditableText
        key={project.id}
        title="Where it stands"
        text={project.status ?? ""}
        empty="Write a line or two, so you and your agent can pick it up later."
        onSave={(status) => saveProject({ id: project.id, status })}
      />

      {project.context && <Context project={project} />}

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
                unkeepConversation(project.id, c.sessionId).catch((e) => setProblem(message(e)));
              }}
            />
          ))
        )}
      </Section>

      {editing && <ProjectDialog project={project} onClose={() => setEditing(false)} />}
      <Dialog open={deleting} onClose={() => setDeleting(false)}>
        <DialogTitle sx={{ fontSize: 17 }}>Delete “{project.name}”?</DialogTitle>
        <DialogContent>
          <Typography sx={{ fontSize: 14 }}>
            The project is removed from every device. Its folder, files and conversations stay.
          </Typography>
        </DialogContent>
        <DialogActions>
          <Button color="inherit" onClick={() => setDeleting(false)}>
            Keep it
          </Button>
          <Button
            color="error"
            variant="contained"
            onClick={() => {
              setDeleting(false);
              deleteProject(project.id).then(
                () => navigate("/projects"),
                (e) => setProblem(message(e)),
              );
            }}
          >
            Delete
          </Button>
        </DialogActions>
      </Dialog>
    </KarmScreen>
  );
}
