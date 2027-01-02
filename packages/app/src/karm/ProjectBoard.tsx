import type { KanbanBoard, KanbanCard } from "@formstr/kanban-sdk";
import {
  Box,
  Button,
  ButtonBase,
  Card,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  TextField,
  Typography,
  useMediaQuery,
  useTheme,
} from "@mui/material";
import { Columns3, MessageSquare, Paperclip, Plus, Trash2 } from "lucide-react";
import { useContext, useMemo, useState } from "react";

import { AssigneeStack } from "../components/kanban/AssigneeAvatar";
import { BoardView } from "../components/kanban/BoardView";

import { useAgentName } from "./AgentMenu";
import { CardWritesContext, useCardActivity, type CardActivity, type ProjectCard } from "./boards";
import { ColumnsContext, inOrder, type Column } from "./columns";
import { ColumnsDialog } from "./ColumnsDialog";
import { notSaved, Problem } from "./projectParts";
import { PublishingContext, PublishStatus } from "./PublishStatus";

/** The project's board in the shape Karm's Kanban screens draw. */
const boardWith = (columns: Column[]): KanbanBoard => ({
  id: "project",
  pubkey: "",
  eventId: "",
  title: "",
  description: "",
  columns: inOrder(columns),
  maintainers: [],
  members: [],
  noZap: true,
  createdAt: 0,
  isPrivate: true, // a card's status is its column's id
  legacy: false,
  rawTags: [],
});

const asKanban = (c: ProjectCard, rank: number): KanbanCard => ({
  id: c.id,
  pubkey: "",
  authorPubkey: "",
  rotated: false,
  eventId: "",
  boardCoordinate: "",
  title: c.title,
  description: c.description,
  status: c.column,
  rank,
  attachments: [],
  assignees: [],
  labels: [],
  links: [],
  binned: false,
  isPrivate: true,
  createdAt: 0,
  rawTags: [],
});

export function ActivityLabel({ activity }: { activity: CardActivity }) {
  if (!activity) return null;
  const asking = activity === "asking";
  return (
    <Typography
      component="span"
      sx={{ fontSize: 12, fontWeight: 600, color: asking ? "warning.main" : "success.main" }}
    >
      {asking ? "needs your OK" : activity === "reviewing" ? "being reviewed" : "working now"}
    </Typography>
  );
}

function CardFooter({ card, activity }: { card: ProjectCard; activity: CardActivity }) {
  const agent = useAgentName(card.agent);
  const said = card.comments.length;
  const assignees = card.assignees ?? [];
  const publishing = !!useContext(PublishingContext)?.stateOf(card.id);
  if (!publishing && !activity && !agent && !said && !card.links.length && !assignees.length)
    return null;
  return (
    <Box
      sx={{
        display: "flex",
        alignItems: "center",
        gap: 1,
        fontSize: 12,
        color: "text.secondary",
        "& > span": { display: "inline-flex", alignItems: "center", gap: 0.375 },
      }}
    >
      <ActivityLabel activity={activity} />
      {!activity && agent && <span>{agent}</span>}
      <Box sx={{ flex: 1 }} />
      <PublishStatus card={card} />
      {card.links.length > 0 && (
        <span title="Links">
          <Paperclip size={12} aria-label="Links" /> {card.links.length}
        </span>
      )}
      {said > 0 && (
        <span title="Comments">
          <MessageSquare size={12} aria-label="Comments" /> {said}
        </span>
      )}
      <AssigneeStack pubkeys={assignees} max={3} />
    </Box>
  );
}

function NewCardDialog({
  projectId,
  column,
  onClose,
}: {
  projectId: string;
  column: string;
  onClose: () => void;
}) {
  const { addCard, away } = useContext(CardWritesContext);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [id] = useState(() => crypto.randomUUID());
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const save = async () => {
    setSaving(true);
    setProblem(null);
    try {
      await addCard(projectId, { id, title, description, column });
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
        <DialogTitle sx={{ fontSize: 18 }}>New card</DialogTitle>
        <DialogContent sx={{ display: "grid", gap: 2, pt: "8px !important" }}>
          <TextField
            label="What needs doing?"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            autoFocus
            required
          />
          <TextField
            label="Details (optional)"
            helperText={away ? undefined : "If you give the card to an agent, this is its task."}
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
            {saving ? "Adding…" : "Add card"}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

/** The board: every column side by side, or one at a time on a phone. */
export function ProjectBoard({
  projectId,
  cards,
  onMove,
  onOpen,
  onColumns,
}: {
  projectId: string;
  cards: ProjectCard[];
  onMove: (cardId: string, column: string, index: number) => void;
  onOpen: (cardId: string) => void;
  /** Not there if this person can't change them. */
  onColumns?: (columns: Column[], before: Column[]) => Promise<unknown>;
}) {
  const phone = useMediaQuery(useTheme().breakpoints.down("md"));
  const activity = useCardActivity();
  const columns = useContext(ColumnsContext);
  const { deleteCard } = useContext(CardWritesContext);
  const [editing, setEditing] = useState(false);
  const [adding, setAdding] = useState<string | null>(null);
  const [toDelete, setToDelete] = useState<ProjectCard | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [chosen, setColumn] = useState<string>(
    () => (["review", "doing", "todo"] as const).find((id) => has(cards, id)) ?? "todo",
  );
  const kanban = useMemo(() => cards.map(asKanban), [cards]);
  const byId = useMemo(() => new Map(cards.map((c) => [c.id, c])), [cards]);
  const askDelete = (cardId: string) => {
    const card = byId.get(cardId);
    if (!card) return;
    setDeleteError(null);
    setToDelete(card);
  };
  const remove = async () => {
    if (!toDelete) return;
    const card = toDelete;
    setDeleting(true);
    setDeleteError(null);
    try {
      await deleteCard(projectId, card.id);
      setToDelete(null);
    } catch (e) {
      setToDelete(null);
      setDeleteError(notSaved(e));
    } finally {
      setDeleting(false);
    }
  };
  const footer = (id: string) => {
    const card = byId.get(id);
    return card ? <CardFooter card={card} activity={activity(card)} /> : null;
  };

  const board = useMemo(() => boardWith(columns), [columns]);
  // The one being looked at can be removed meanwhile.
  const column = columns.some((c) => c.id === chosen) ? chosen : "todo";
  const shown = cards.filter((c) => c.column === column);
  return (
    <>
      {onColumns && (
        <Box sx={{ display: "flex", justifyContent: "flex-end" }}>
          <Button
            size="small"
            color="inherit"
            startIcon={<Columns3 size={15} />}
            onClick={() => setEditing(true)}
          >
            Columns
          </Button>
        </Box>
      )}
      <Problem text={deleteError} />
      {phone ? (
        <>
          <Box
            role="tablist"
            aria-label="Columns"
            sx={{ display: "flex", gap: 0.75, my: 1.5, overflowX: "auto" }}
          >
            {columns.map((c) => {
              const on = c.id === column;
              return (
                <ButtonBase
                  key={c.id}
                  role="tab"
                  aria-selected={on}
                  onClick={() => setColumn(c.id)}
                  sx={{
                    flex: "1 0 auto",
                    px: 1,
                    py: 0.875,
                    borderRadius: 1,
                    border: 1,
                    borderColor: on ? "text.primary" : "divider",
                    fontFamily: "inherit",
                    fontSize: 13,
                    fontWeight: on ? 600 : 400,
                    whiteSpace: "nowrap",
                  }}
                >
                  {c.name} {cards.filter((x) => x.column === c.id).length}
                </ButtonBase>
              );
            })}
          </Box>
          <Box sx={{ display: "grid", gap: 1 }}>
            {shown.map((c) => (
              <Card
                key={c.id}
                variant="outlined"
                sx={{ borderRadius: 1, display: "flex", alignItems: "flex-start" }}
              >
                <ButtonBase
                  onClick={() => onOpen(c.id)}
                  sx={{ display: "block", flex: 1, minWidth: 0, textAlign: "left", p: 1.5 }}
                >
                  <Typography sx={{ fontSize: 15, fontWeight: 500, mb: 0.5 }}>{c.title}</Typography>
                  {footer(c.id)}
                </ButtonBase>
                <IconButton
                  aria-label={`Delete card ${c.title}`}
                  title="Delete card"
                  onClick={() => askDelete(c.id)}
                  sx={{ mt: 0.25, mr: 0.25, p: 1.5, minWidth: 44, minHeight: 44 }}
                >
                  <Trash2 size={18} />
                </IconButton>
              </Card>
            ))}
            {shown.length === 0 && (
              <Typography color="text.secondary" sx={{ fontSize: 14, py: 2, textAlign: "center" }}>
                {EMPTY[column] ?? "Nothing here."}
              </Typography>
            )}
            <Button
              color="inherit"
              startIcon={<Plus size={16} />}
              onClick={() => setAdding(column)}
              sx={{ justifySelf: "start" }}
            >
              Add card
            </Button>
          </Box>
        </>
      ) : (
        <Box sx={{ mx: -2, display: "flex", minHeight: 320 }}>
          <BoardView
            board={board}
            cards={kanban}
            readOnly={false}
            onMoveCard={(id, col, index) => onMove(id, col, index)}
            onAddCard={(col) => setAdding(col.id)}
            onOpenCard={(c) => onOpen(c.id)}
            onDeleteCard={(c) => askDelete(c.id)}
            renderFooter={(c) => footer(c.id)}
          />
        </Box>
      )}
      {editing && onColumns && (
        <ColumnsDialog
          columns={columns}
          cards={cards}
          onSave={onColumns}
          onClose={() => setEditing(false)}
        />
      )}
      {adding && (
        <NewCardDialog projectId={projectId} column={adding} onClose={() => setAdding(null)} />
      )}
      <Dialog open={!!toDelete} onClose={() => !deleting && setToDelete(null)}>
        <DialogContent>
          <Typography sx={{ fontWeight: 600, mb: 0.5 }}>Delete this card?</Typography>
          <Typography sx={{ fontSize: 14, mb: 2 }}>
            Its comments go with it. Docs and conversations stay.
          </Typography>
          <Box sx={{ display: "flex", justifyContent: "flex-end", gap: 1 }}>
            <Button color="inherit" disabled={deleting} onClick={() => setToDelete(null)}>
              Keep it
            </Button>
            <Button
              color="error"
              variant="contained"
              disabled={deleting}
              onClick={() => void remove()}
            >
              {deleting ? "Deleting…" : "Delete"}
            </Button>
          </Box>
        </DialogContent>
      </Dialog>
    </>
  );
}

const has = (cards: ProjectCard[], id: string) => cards.some((c) => c.column === id);

const EMPTY: Record<string, string> = {
  todo: "Nothing to do. Add a card.",
  doing: "Nothing in progress.",
  review: "Nothing waiting for you.",
  done: "Nothing done yet.",
};
