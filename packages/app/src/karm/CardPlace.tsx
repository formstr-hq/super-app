import {
  Box,
  Button,
  Dialog,
  DialogContent,
  DialogTitle,
  IconButton,
  Link,
  MenuItem,
  Typography,
} from "@mui/material";
import { X } from "lucide-react";
import { useContext, useState } from "react";

import type { PlaceChange, ProjectCard } from "./boards";
import { columnName, ColumnsContext } from "./columns";
import { GroupingContext, MAX_AFTER, missing, type Found } from "./epics";
import { NewCardDialog } from "./ProjectBoard";
import { SearchField, Section } from "./projectParts";
import { matches } from "./projects";

const MAX_SHOWN = 50;

/** Pick a card from any board. */
function PickCard({
  title,
  empty,
  from,
  onPick,
  onClose,
}: {
  title: string;
  empty: string;
  from: Found[];
  onPick: (id: string) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const found = from.filter((f) => matches(query.trim(), f.card.title, f.project));
  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="xs">
      <DialogTitle sx={{ fontSize: 18 }}>{title}</DialogTitle>
      <DialogContent>
        {from.length > 0 && <SearchField label="Search" value={query} onChange={setQuery} />}
        {!found.length && (
          <Typography color="text.secondary" sx={{ fontSize: 14 }}>
            {from.length ? "Nothing matches." : empty}
          </Typography>
        )}
        {found.slice(0, MAX_SHOWN).map((f) => (
          <MenuItem
            key={`${f.projectId} ${f.card.id}`}
            onClick={() => onPick(f.card.id)}
            sx={{ px: 1 }}
          >
            <Box sx={{ minWidth: 0 }}>
              <Typography noWrap sx={{ fontSize: 14.5 }}>
                {f.card.title}
              </Typography>
              <Typography noWrap sx={{ fontSize: 12.5, color: "text.secondary" }}>
                {f.project}
              </Typography>
            </Box>
          </MenuItem>
        ))}
        {found.length > MAX_SHOWN && (
          <Typography color="text.secondary" sx={{ fontSize: 13, px: 1, py: 1 }}>
            And {found.length - MAX_SHOWN} more. Search to find them.
          </Typography>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** On a card: the epic it's part of, and what has to be finished first. */
export function CardPlace({
  projectId,
  card,
  busy,
  onChange,
}: {
  projectId: string;
  card: ProjectCard;
  busy: boolean;
  onChange: (change: PlaceChange) => void;
}) {
  const { groups, can, open } = useContext(GroupingContext);
  const [picking, setPicking] = useState<"epic" | "after" | null>(null);
  const after = card.after ?? [];
  if (card.kind === "epic" || (!can && !card.parent && !after.length)) return null;
  const epic = groups.find(card.parent);
  const waiting = new Set(groups.waits(card).map((w) => w.id));
  const where = (f: Found) => (f.projectId === projectId ? "" : ` · ${f.project}`);
  const row = { display: "flex", alignItems: "center", flexWrap: "wrap", gap: 0.5, minHeight: 32 };
  const label = (text: string) => (
    <Typography sx={{ fontSize: 13, color: "text.secondary", width: 76, flexShrink: 0 }}>
      {text}
    </Typography>
  );
  const pick = (id: string) => {
    onChange(picking === "epic" ? { parent: id } : { after: [...after, id] });
    setPicking(null);
  };
  return (
    <Box sx={{ mt: 1 }}>
      <Box sx={row}>
        {label("Epic")}
        {epic ? (
          <Link
            component="button"
            onClick={() => open(epic)}
            sx={{ fontSize: 14, textAlign: "left", overflowWrap: "anywhere" }}
          >
            {epic.card.title}
            {where(epic)}
          </Link>
        ) : (
          card.parent && (
            <Typography sx={{ fontSize: 14 }}>
              Part of an epic that you can’t open here, or that was deleted
            </Typography>
          )
        )}
        {can && (
          <Button size="small" disabled={busy} onClick={() => setPicking("epic")}>
            {card.parent ? "Change" : "Choose"}
          </Button>
        )}
        {can && card.parent && (
          <Button
            size="small"
            color="inherit"
            disabled={busy}
            onClick={() => onChange({ parent: null })}
          >
            Take out
          </Button>
        )}
        {can && !card.parent && (
          <Button
            size="small"
            color="inherit"
            disabled={busy}
            onClick={() => onChange({ kind: "epic" })}
          >
            Make this an epic
          </Button>
        )}
      </Box>
      <Box sx={{ ...row, alignItems: "flex-start" }}>
        <Box sx={{ pt: 0.75 }}>{label("Waits for")}</Box>
        <Box sx={{ flex: 1, minWidth: 0 }}>
          {after.map((id) => {
            const f = groups.find(id);
            const title = f ? f.card.title : "A card that you can’t open here, or that was deleted";
            return (
              <Box key={id} sx={{ display: "flex", alignItems: "center", gap: 0.5, minHeight: 32 }}>
                {f ? (
                  <Link
                    component="button"
                    onClick={() => open(f)}
                    sx={{ fontSize: 14, textAlign: "left", overflowWrap: "anywhere" }}
                  >
                    {title}
                    {where(f)}
                  </Link>
                ) : (
                  <Typography sx={{ fontSize: 14 }}>{title}</Typography>
                )}
                {!waiting.has(id) && (
                  <Typography sx={{ fontSize: 13, color: "success.main" }}>finished</Typography>
                )}
                {can && (
                  <IconButton
                    size="small"
                    disabled={busy}
                    aria-label={`Don’t wait for ${title}`}
                    title="Remove"
                    onClick={() => onChange({ after: after.filter((x) => x !== id) })}
                  >
                    <X size={14} />
                  </IconButton>
                )}
              </Box>
            );
          })}
          {can && after.length < MAX_AFTER && (
            <Button size="small" disabled={busy} onClick={() => setPicking("after")}>
              {after.length ? "Add another" : "Choose"}
            </Button>
          )}
        </Box>
      </Box>
      {picking && (
        <PickCard
          title={picking === "epic" ? "Which epic?" : "What has to be finished first?"}
          empty={
            picking === "epic"
              ? "There are no open epics yet. Add one above the board."
              : "There are no other open cards."
          }
          from={
            picking === "epic"
              ? groups.epics().filter((f) => !f.finished && f.card.id !== card.parent)
              : groups.all().filter(
                  (f) =>
                    !f.finished &&
                    f.card.kind !== "epic" &&
                    !after.includes(f.card.id) &&
                    // It would wait for itself.
                    !groups.reaches(f.card.id, card.id),
                )
          }
          onPick={pick}
          onClose={() => setPicking(null)}
        />
      )}
    </Box>
  );
}

/** In an open epic: its cards by project. */
export function EpicCards({
  projectId,
  epic,
  busy,
  onChange,
}: {
  projectId: string;
  epic: ProjectCard;
  busy: boolean;
  onChange: (change: PlaceChange) => void;
}) {
  const grouping = useContext(GroupingContext);
  const { groups, can, partly, alone, open } = grouping;
  const [adding, setAdding] = useState(false);
  const columns = useContext(ColumnsContext);
  const cards = groups.work(epic.id);
  const { done, total } = groups.progress(epic.id);
  const projects = [...new Map(cards.map((f) => [f.projectId, f.project]))];
  return (
    <Section
      title={total ? `Cards · ${done} of ${total} finished` : "Cards"}
      action={
        can && (
          <Button size="small" onClick={() => setAdding(true)}>
            Add card
          </Button>
        )
      }
    >
      {projects.map(([id, name]) => (
        <Box key={id} sx={{ mb: 1 }}>
          {projects.length > 1 && (
            <Typography sx={{ fontSize: 13, color: "text.secondary", mt: 0.5 }}>{name}</Typography>
          )}
          {cards
            .filter((f) => f.projectId === id)
            .map((f) => {
              const waits = groups.waits(f.card).length;
              return (
                <Box key={f.card.id} sx={{ display: "flex", gap: 1, py: 0.5 }}>
                  <Link
                    component="button"
                    onClick={() => open(f)}
                    sx={{
                      flex: 1,
                      minWidth: 0,
                      fontSize: 14.5,
                      textAlign: "left",
                      overflowWrap: "anywhere",
                    }}
                  >
                    {f.card.title}
                  </Link>
                  <Typography sx={{ fontSize: 13, color: "text.secondary", flexShrink: 0 }}>
                    {f.finished
                      ? "Finished"
                      : waits
                        ? "Waiting"
                        : (columnName(columns, f.card.column) ?? "Open")}
                  </Typography>
                </Box>
              );
            })}
        </Box>
      ))}
      {!total && (
        <Typography color="text.secondary" sx={{ fontSize: 14 }}>
          None yet. Add one, choose this epic on a card, or give the epic to an agent to plan it.
        </Typography>
      )}
      <Typography color="text.secondary" sx={{ fontSize: 13, mt: 0.5 }}>
        {missing(grouping) ||
          (total > 0 && "Only cards in projects you can open here are counted.")}
      </Typography>
      {can && !total && (
        <Button
          size="small"
          color="inherit"
          disabled={busy || (partly && !alone)}
          onClick={() => onChange({ kind: null })}
        >
          Make it an ordinary card
        </Button>
      )}
      {adding && (
        <NewCardDialog projectId={projectId} epic={epic.id} onClose={() => setAdding(false)} />
      )}
    </Section>
  );
}
