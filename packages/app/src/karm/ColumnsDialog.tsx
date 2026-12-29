import {
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  TextField,
  Typography,
} from "@mui/material";
import { ChevronDown, ChevronUp, Plus, X } from "lucide-react";
import { useState } from "react";

import type { ProjectCard } from "./boards";
import { columnsProblem, isFixed, MAX_COLUMN_NAME, MAX_COLUMNS, type Column } from "./columns";
import { notSaved, Problem } from "./projectParts";

/** Add columns to the board, and rename, move or remove the ones added. */
export function ColumnsDialog({
  columns: before,
  cards,
  onSave,
  onClose,
}: {
  columns: Column[];
  cards: ProjectCard[];
  onSave: (columns: Column[], before: Column[]) => Promise<unknown>;
  onClose: () => void;
}) {
  // As they were when this opened, even if the board changes behind it.
  const [opened] = useState(before);
  const [columns, setColumns] = useState(before);
  const [added, setAdded] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const add = () => {
    const id = crypto.randomUUID().slice(0, 8);
    const done = columns.findIndex((c) => c.id === "done");
    setColumns([...columns.slice(0, done), { id, name: "" }, ...columns.slice(done)]);
    setAdded(id);
  };
  const swap = (a: number, b: number) =>
    setColumns(columns.map((c, i) => (i === a ? columns[b] : i === b ? columns[a] : c)));
  /** The four stay in order; the others go anywhere. */
  const canSwap = (a: number, b: number) =>
    !!columns[a] && !!columns[b] && !(isFixed(columns[a].id) && isFixed(columns[b].id));
  const save = async () => {
    const wrong = columnsProblem(columns);
    if (wrong) return setProblem(wrong);
    setSaving(true);
    setProblem(null);
    try {
      await onSave(
        columns.map((c) => ({ ...c, name: c.name.trim() })),
        opened,
      );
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
        <DialogTitle sx={{ fontSize: 18 }}>Columns</DialogTitle>
        <DialogContent>
          <Typography sx={{ fontSize: 14, color: "text.secondary", mb: 1.5 }}>
            Agents use To do, Doing, Review and Done, so those stay. Put your own anywhere among
            them. A column after Done, like Wontfix, is for cards with nothing left to do.
          </Typography>
          {columns.map((c, i) => {
            const used = cards.some((x) => x.column === c.id);
            const name = c.name.trim() || "new column";
            return (
              <Box key={c.id} sx={{ display: "flex", alignItems: "center", gap: 0.5, mb: 0.75 }}>
                {isFixed(c.id) ? (
                  <Typography sx={{ flex: 1, px: 1.75, fontSize: 15 }}>{c.name}</Typography>
                ) : (
                  <TextField
                    size="small"
                    sx={{ flex: 1 }}
                    value={c.name}
                    autoFocus={c.id === added}
                    placeholder="Name, like Analysis"
                    onChange={(e) =>
                      setColumns(
                        columns.map((x) => (x.id === c.id ? { ...x, name: e.target.value } : x)),
                      )
                    }
                    slotProps={{
                      htmlInput: { "aria-label": "Column name", maxLength: MAX_COLUMN_NAME },
                    }}
                  />
                )}
                <IconButton
                  size="small"
                  aria-label={`Move ${name} earlier`}
                  disabled={!canSwap(i, i - 1)}
                  onClick={() => swap(i, i - 1)}
                >
                  <ChevronUp size={16} />
                </IconButton>
                <IconButton
                  size="small"
                  aria-label={`Move ${name} later`}
                  disabled={!canSwap(i, i + 1)}
                  onClick={() => swap(i, i + 1)}
                >
                  <ChevronDown size={16} />
                </IconButton>
                <IconButton
                  size="small"
                  aria-label={`Remove ${name}`}
                  sx={{ visibility: isFixed(c.id) ? "hidden" : undefined }}
                  onClick={() => {
                    if (used) return setProblem(`Move the cards out of ${name} first.`);
                    setProblem(null);
                    setColumns(columns.filter((x) => x.id !== c.id));
                  }}
                >
                  <X size={16} />
                </IconButton>
              </Box>
            );
          })}
          <Button
            size="small"
            color="inherit"
            startIcon={<Plus size={15} />}
            disabled={columns.length >= MAX_COLUMNS}
            onClick={add}
          >
            Add column
          </Button>
          <Problem text={problem} />
        </DialogContent>
        <DialogActions>
          <Button color="inherit" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="contained" disabled={saving}>
            {saving ? "Saving…" : "Save"}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
