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
import { Plus } from "lucide-react";
import { useContext, useState } from "react";

import { CardWritesContext, type ProjectCard } from "./boards";
import { GroupingContext, type Found } from "./epics";
import { notSaved, Problem } from "./projectParts";

/** The epics with cards on this board, and its own empty ones. */
export function useEpicsOn(projectId: string, cards: ProjectCard[]): Found[] {
  const { groups } = useContext(GroupingContext);
  const here = new Set(cards.map((c) => c.parent));
  return groups.epics().filter((f) => f.projectId === projectId || here.has(f.card.id));
}

export const progressText = ({ done, total }: { done: number; total: number }) =>
  total ? `${done}/${total}` : "empty";

/** Above the columns: pick an epic to see only its cards. */
export function EpicRow({
  projectId,
  epics,
  chosen,
  onChoose,
  onOpen,
}: {
  projectId: string;
  epics: Found[];
  chosen: string | null;
  onChoose: (id: string | null) => void;
  onOpen: (found: Found) => void;
}) {
  const { groups, can, partly } = useContext(GroupingContext);
  const [adding, setAdding] = useState(false);
  const [withClosed, setWithClosed] = useState(false);
  if (!can && !epics.length) return null;
  const closed = epics.filter((f) => f.finished && f.card.id !== chosen).length;
  const shown = epics.filter((f) => withClosed || !f.finished || f.card.id === chosen);
  const now = epics.find((f) => f.card.id === chosen);
  const elsewhere = now
    ? groups.work(now.card.id).filter((f) => f.projectId !== projectId).length
    : 0;
  const chip = (key: string, label: string, on: boolean, onClick: () => void, faded = false) => (
    <ButtonBase
      key={key}
      aria-pressed={on}
      onClick={onClick}
      sx={{
        flexShrink: 0,
        maxWidth: 260,
        px: 1.25,
        py: 0.75,
        borderRadius: 1,
        border: 1,
        borderColor: on ? "text.primary" : "divider",
        fontFamily: "inherit",
        fontSize: 13,
        fontWeight: on ? 600 : 400,
        color: faded ? "text.secondary" : "text.primary",
      }}
    >
      <Box
        component="span"
        sx={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
      >
        {label}
      </Box>
    </ButtonBase>
  );
  return (
    <Box sx={{ my: 1 }}>
      <Box
        role="group"
        aria-label="Epics"
        sx={{ display: "flex", alignItems: "center", gap: 0.75, overflowX: "auto", pb: 0.5 }}
      >
        {epics.length > 0 && chip("all", "All cards", !chosen, () => onChoose(null))}
        {shown.map((f) =>
          chip(
            f.card.id,
            `${f.card.title} · ${progressText(groups.progress(f.card.id))}${f.card.column === "review" ? " · to review" : ""}`,
            f.card.id === chosen,
            () => onChoose(f.card.id === chosen ? null : f.card.id),
            f.finished,
          ),
        )}
        {closed > 0 && !withClosed && (
          <Button
            size="small"
            color="inherit"
            onClick={() => setWithClosed(true)}
            sx={{ flexShrink: 0 }}
          >
            {closed} closed
          </Button>
        )}
        {can && (
          <Button
            size="small"
            color="inherit"
            startIcon={<Plus size={14} />}
            onClick={() => setAdding(true)}
            sx={{ flexShrink: 0 }}
          >
            Epic
          </Button>
        )}
      </Box>
      {now && (
        <Box sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 1, mt: 0.5 }}>
          <Typography sx={{ fontSize: 13, color: "text.secondary" }}>
            {elsewhere > 0 &&
              `${elsewhere} more ${elsewhere === 1 ? "card is" : "cards are"} in other projects. `}
            {partly && "Some projects couldn’t be read, so there may be more."}
          </Typography>
          <Button size="small" onClick={() => onOpen(now)}>
            Open epic
          </Button>
        </Box>
      )}
      {adding && <NewEpicDialog projectId={projectId} onClose={() => setAdding(false)} />}
    </Box>
  );
}

function NewEpicDialog({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const { addCard } = useContext(CardWritesContext);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [id] = useState(() => crypto.randomUUID());
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const save = async () => {
    setSaving(true);
    setProblem(null);
    try {
      await addCard(projectId, { id, title, description, kind: "epic" });
      onClose();
    } catch (e) {
      setProblem(notSaved(e));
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
        <DialogTitle sx={{ fontSize: 18 }}>New epic</DialogTitle>
        <DialogContent sx={{ display: "grid", gap: 2, pt: "8px !important" }}>
          <Typography sx={{ fontSize: 14, color: "text.secondary" }}>
            An epic holds cards that belong together, also from other projects.
          </Typography>
          <TextField
            label="Name"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            autoFocus
            required
          />
          <TextField
            label="What its cards have in common (optional)"
            helperText="Agents working on any of its cards read this too."
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            multiline
            minRows={3}
            maxRows={12}
          />
          <Problem text={problem} />
        </DialogContent>
        <DialogActions>
          <Button color="inherit" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="contained" disabled={!title.trim() || saving}>
            {saving ? "Adding…" : "Add epic"}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
