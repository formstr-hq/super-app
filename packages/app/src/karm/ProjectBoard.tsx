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
  MenuItem,
  TextField,
  Typography,
  useMediaQuery,
  useTheme,
} from "@mui/material";
import { Columns3, MessageSquare, Paperclip, Plus, Trash2 } from "lucide-react";
import { useContext, useEffect, useMemo, useState } from "react";

import { AssigneeStack } from "../components/kanban/AssigneeAvatar";
import { BoardView } from "../components/kanban/BoardView";

import { useAgentName } from "./AgentMenu";
import { CardWritesContext, useCardActivity, type CardActivity, type ProjectCard } from "./boards";
import { ColumnsContext, inOrder, isFinished, type Column } from "./columns";
import { ColumnsDialog } from "./ColumnsDialog";
import { EpicRow, useEpicsOn } from "./EpicRow";
import { GroupingContext, letGo } from "./epics";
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
  const { groups } = useContext(GroupingContext);
  const epic = groups.find(card.parent);
  const waits = isFinished(useContext(ColumnsContext), card.column) ? 0 : groups.waits(card).length;
  const publishing = !!useContext(PublishingContext)?.stateOf(card.id);
  if (
    !epic &&
    !waits &&
    !publishing &&
    !activity &&
    !agent &&
    !said &&
    !card.links.length &&
    !assignees.length
  )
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
      {epic && (
        <Box
          component="b"
          sx={{
            fontWeight: 400,
            minWidth: 0,
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
          }}
          title={`Part of ${epic.card.title}`}
        >
          {epic.card.title}
        </Box>
      )}
      {waits > 0 && <span title="Other cards have to be finished first">waiting</span>}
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

export function NewCardDialog({
  projectId,
  column,
  epic: chosenEpic,
  onClose,
}: {
  projectId: string;
  /** Left out when it's about an epic: then it asks which project, and it starts in To do. */
  column?: string;
  /** The one whose cards are being looked at. */
  epic?: string;
  onClose: () => void;
}) {
  const { groups, can, places = [], look } = useContext(GroupingContext);
  // Epics on other boards can be chosen too.
  useEffect(() => look?.(), [look]);
  const [where, setWhere] = useState(projectId);
  const epics = can ? groups.epics().filter((f) => !f.finished || f.card.id === chosenEpic) : [];
  const [parent, setParent] = useState(chosenEpic ?? "");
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
      // Somewhere else may have other rules on who signs.
      const add = places.find((p) => p.projectId === where)?.writes.addCard ?? addCard;
      await add(where, {
        id,
        title,
        description,
        ...(column ? { column } : {}),
        ...(parent ? { parent } : {}),
      });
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
          {!column && places.length > 1 && (
            <TextField
              select
              label="Project"
              value={where}
              onChange={(e) => setWhere(e.target.value)}
            >
              {places.map((p) => (
                <MenuItem key={p.projectId} value={p.projectId}>
                  {p.name}
                </MenuItem>
              ))}
            </TextField>
          )}
          {column && epics.length > 0 && (
            <TextField
              select
              label="Epic (optional)"
              value={epics.some((f) => f.card.id === parent) ? parent : ""}
              onChange={(e) => setParent(e.target.value)}
            >
              <MenuItem value="">None</MenuItem>
              {epics.map((f) => (
                <MenuItem key={`${f.projectId} ${f.card.id}`} value={f.card.id}>
                  {f.card.title}
                  {f.projectId !== projectId && ` · ${f.project}`}
                </MenuItem>
              ))}
            </TextField>
          )}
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
  cards: all,
  onMove: move,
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
    () => (["review", "doing", "todo"] as const).find((id) => has(all, id)) ?? "todo",
  );
  const epics = useEpicsOn(projectId, all);
  const grouping = useContext(GroupingContext);
  const { open } = grouping;
  const [chosenEpic, setEpic] = useState<string | null>(null);
  // It can be deleted meanwhile.
  const epic = epics.some((f) => f.card.id === chosenEpic) ? chosenEpic : null;
  /** What's in the columns: epics are above them. */
  const cards = useMemo(
    () => all.filter((c) => c.kind !== "epic" && (!epic || c.parent === epic)),
    [all, epic],
  );
  const onMove = (cardId: string, to: string, index: number) =>
    move(cardId, to, placeInAll(all, cards, cardId, to, index));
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
      await letGo(grouping, card.id);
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
      <EpicRow
        projectId={projectId}
        epics={epics}
        chosen={epic}
        onChoose={setEpic}
        onOpen={(f) => (f.projectId === projectId ? onOpen(f.card.id) : open(f))}
      />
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
          cards={all}
          onSave={onColumns}
          onClose={() => setEditing(false)}
        />
      )}
      {adding && (
        <NewCardDialog
          projectId={projectId}
          column={adding}
          epic={epic ?? undefined}
          onClose={() => setAdding(null)}
        />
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

/**
 * Where a card goes among all cards of a column, when it was put at `index`
 * among the ones shown. Neither counts the card itself.
 */
export function placeInAll(
  all: ProjectCard[],
  shown: ProjectCard[],
  cardId: string,
  column: string,
  index: number,
): number {
  const inColumn = (c: ProjectCard) => c.column === column && c.id !== cardId;
  const everyone = all.filter(inColumn);
  const visible = shown.filter(inColumn);
  const before = visible[index];
  if (before) return everyone.findIndex((c) => c.id === before.id);
  const last = visible.at(-1);
  return last ? everyone.findIndex((c) => c.id === last.id) + 1 : everyone.length;
}

const has = (cards: ProjectCard[], id: string) => cards.some((c) => c.column === id);

const EMPTY: Record<string, string> = {
  todo: "Nothing to do. Add a card.",
  doing: "Nothing in progress.",
  review: "Nothing waiting for you.",
  done: "Nothing done yet.",
};
