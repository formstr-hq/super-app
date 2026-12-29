import {
  Box,
  Button,
  ButtonBase,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  TextField,
  Typography,
} from "@mui/material";
import { ArrowLeft, Plus } from "lucide-react";
import { useCallback, useContext, useEffect, useState } from "react";

import { useAgentStore } from "./agentStore";
import {
  createDoc,
  listDocs,
  readDoc,
  saveDoc,
  type Doc,
  type DocInfo,
  type ProjectCard,
} from "./boards";
import { columnName, ColumnsContext } from "./columns";
import { ago } from "./ConversationList";
import { EditableText, message, notSaved, Problem, Section } from "./projectParts";
import type { Project } from "./projects";

/** The project's docs, fetched again when the window comes back (files change outside Karm). */
export function useDocs(project: Project) {
  const [docs, setDocs] = useState<DocInfo[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const load = useCallback(() => {
    listDocs(project.id).then(
      (d) => {
        setDocs(d);
        setProblem(null);
      },
      (e) => setProblem(message(e)),
    );
  }, [project.id]);
  useEffect(() => {
    load();
    window.addEventListener("focus", load);
    return () => window.removeEventListener("focus", load);
  }, [load, project.folder]);
  // What agents read first comes first.
  const ordered =
    docs && project.context
      ? [...docs].sort(
          (a, b) => Number(b.path === project.context) - Number(a.path === project.context),
        )
      : docs;
  return { docs: ordered, problem };
}

export function DocRow({
  doc,
  project,
  onOpen,
}: {
  doc: DocInfo;
  project: Project;
  onOpen: (path: string) => void;
}) {
  const inFolder = doc.path.startsWith(".karm/")
    ? "not committed to git"
    : doc.path.includes("/")
      ? doc.path
      : null;
  return (
    <ButtonBase
      onClick={() => onOpen(doc.path)}
      sx={{
        display: "block",
        width: "100%",
        textAlign: "left",
        py: 1.25,
        borderTop: 1,
        borderColor: "divider",
      }}
    >
      <Typography noWrap sx={{ fontSize: 15 }}>
        {doc.title}
      </Typography>
      <Typography noWrap sx={{ fontSize: 12.5, color: "text.secondary" }}>
        {[
          doc.path === project.context && "Agents read this first",
          inFolder,
          `changed ${ago(doc.changedAt)}`,
        ]
          .filter(Boolean)
          .join(" · ")}
      </Typography>
    </ButtonBase>
  );
}

export function ProjectDocs({
  project,
  onOpen,
}: {
  project: Project;
  onOpen: (path: string) => void;
}) {
  const { docs, problem } = useDocs(project);
  const [title, setTitle] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const create = async () => {
    setSaving(true);
    try {
      onOpen((await createDoc(project.id, title ?? "")).path);
    } catch (e) {
      setFailed(notSaved(e));
      setSaving(false);
    }
  };
  return (
    <>
      <Box sx={{ display: "flex", alignItems: "center", gap: 2, my: 2 }}>
        <Typography sx={{ flex: 1, fontSize: 14, color: "text.secondary" }}>
          {project.folder
            ? `Markdown files in ${project.folderLabel ?? project.folder}`
            : "Your first doc makes a folder for this project on your computer."}
        </Typography>
        <Button
          variant="outlined"
          startIcon={<Plus size={16} />}
          onClick={() => setTitle("")}
          sx={{ flexShrink: 0 }}
        >
          New doc
        </Button>
      </Box>
      <Problem text={problem} />
      {!docs && !problem && <Typography color="text.secondary">Opening…</Typography>}
      {docs?.length === 0 && (
        <Typography color="text.secondary" sx={{ py: 4, textAlign: "center" }}>
          No docs yet. Write one, or let your agent write one for you.
        </Typography>
      )}
      {docs?.map((d) => (
        <DocRow key={d.path} doc={d} project={project} onOpen={onOpen} />
      ))}
      <Dialog open={title !== null} onClose={() => setTitle(null)} fullWidth maxWidth="xs">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void create();
          }}
        >
          <DialogTitle sx={{ fontSize: 18 }}>New doc</DialogTitle>
          <DialogContent>
            <TextField
              fullWidth
              autoFocus
              label="Name"
              value={title ?? ""}
              onChange={(e) => setTitle(e.target.value)}
              sx={{ mt: 1 }}
            />
            <Problem text={failed} />
          </DialogContent>
          <DialogActions>
            <Button color="inherit" onClick={() => setTitle(null)}>
              Cancel
            </Button>
            <Button type="submit" variant="contained" disabled={!title?.trim() || saving}>
              Create
            </Button>
          </DialogActions>
        </form>
      </Dialog>
    </>
  );
}

/** One doc: read it, edit it, and see the cards it belongs to. */
export function ProjectDoc({
  project,
  path,
  cards,
  onOpenCard,
  onBack,
}: {
  project: Project;
  path: string;
  cards: ProjectCard[];
  onOpenCard: (cardId: string) => void;
  onBack: () => void;
}) {
  const [doc, setDoc] = useState<Doc | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const load = useCallback(() => {
    readDoc(project.id, path).then(
      (d) => {
        setDoc(d);
        setProblem(null);
      },
      (e) => setProblem(message(e)),
    );
  }, [project.id, path]);
  // Also once connected, if there was no connection to open it with.
  const connected = useAgentStore((s) => s.status === "ready" || s.status === "working");
  const opened = !!doc;
  useEffect(() => {
    if (!opened) load();
  }, [load, connected, opened]);
  const columns = useContext(ColumnsContext);
  const linked = cards.filter((c) => c.links.some((l) => l.kind === "doc" && l.target === path));
  // About four characters to a token.
  const tokens = doc ? Math.max(1, Math.round(doc.text.length / 4000)) : 0;
  const context =
    path === project.context
      ? ` · agents read this first, about ${tokens}k tokens${tokens > 20 ? ". Shorter is better" : ""}`
      : "";
  return (
    <Box sx={{ maxWidth: 780, mx: "auto" }}>
      <Button
        size="small"
        color="inherit"
        startIcon={<ArrowLeft size={15} />}
        onClick={onBack}
        sx={{ ml: -0.5, mt: 1.5, mb: -2 }}
      >
        All docs
      </Button>
      <Problem text={problem} />
      {doc && (
        <>
          <EditableText
            key={path}
            title={doc.title}
            mono
            tall
            text={doc.text}
            empty="This doc is empty."
            note={`${doc.path} · changed ${ago(doc.changedAt)}${context}`}
            onSave={async (text) => setDoc(await saveDoc(project.id, path, text, doc.version))}
          />
          <Button size="small" color="inherit" onClick={load} sx={{ mt: 0.5, ml: -0.5 }}>
            Reload from the computer
          </Button>
        </>
      )}
      {linked.length > 0 && (
        <Section title="Cards">
          {linked.map((c) => (
            <Button key={c.id} size="small" onClick={() => onOpenCard(c.id)} sx={{ mr: 1 }}>
              {c.title} · {columnName(columns, c.column)}
            </Button>
          ))}
        </Section>
      )}
    </Box>
  );
}
