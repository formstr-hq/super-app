import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  TextField,
  Typography,
} from "@mui/material";
import { useState } from "react";

import { useAgentStore } from "./agentStore";
import { savedHomeNode } from "./homeNodeLink";
import { saveProject, type Project } from "./projects";

/** Create a project, or change its name, goal, folder and context file. */
export function ProjectDialog({
  project,
  onClose,
  onSaved,
}: {
  /** The project to change; none to create one. */
  project?: Project;
  onClose: () => void;
  onSaved?: (project: Project) => void;
}) {
  const [name, setName] = useState(project?.name ?? "");
  const [goal, setGoal] = useState(project?.goal ?? "");
  const [folder, setFolder] = useState(project?.folder ?? "");
  const [context, setContext] = useState(project?.context ?? "");
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const connected = useAgentStore((s) => s.status === "ready" || s.status === "working");
  const computer = savedHomeNode()?.name ?? "your computer";

  const save = async () => {
    setSaving(true);
    setProblem(null);
    try {
      const saved = await saveProject({
        id: project?.id,
        name,
        goal,
        folder,
        context: folder.trim() ? context : "",
      });
      onClose();
      onSaved?.(saved);
    } catch (e) {
      setProblem((e as Error)?.message ?? "Couldn't save the project.");
      setSaving(false);
    }
  };

  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="xs">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <DialogTitle sx={{ fontSize: 18 }}>{project ? "Edit project" : "New project"}</DialogTitle>
        <DialogContent sx={{ display: "grid", gap: 2, pt: "8px !important" }}>
          <TextField
            label="Name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            autoFocus
            required
          />
          <TextField
            label="What does done look like? (optional)"
            value={goal}
            onChange={(e) => setGoal(e.target.value)}
            multiline
            maxRows={4}
          />
          <TextField
            label={`Folder on ${computer} (optional)`}
            placeholder="~/Documents/launch"
            value={folder}
            onChange={(e) => setFolder(e.target.value)}
          />
          {folder.trim() && (
            <TextField
              label="Context file in that folder (optional)"
              placeholder="CONTEXT.md"
              helperText="Agents read this first when you start work from the project."
              value={context}
              onChange={(e) => setContext(e.target.value)}
            />
          )}
          {problem && (
            <Typography role="alert" sx={{ color: "error.main", fontSize: 14 }}>
              {problem}
            </Typography>
          )}
        </DialogContent>
        <DialogActions>
          <Button color="inherit" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="contained" disabled={!name.trim() || saving || !connected}>
            {project ? "Save" : "Create project"}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
