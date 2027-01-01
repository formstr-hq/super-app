import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { KanbanCard } from "@formstr/kanban-sdk";
import { Box, Card, IconButton, Tooltip, Typography } from "@mui/material";
import { Link2, Paperclip, Trash2 } from "lucide-react";
import type { ReactNode } from "react";

import { shortCardKey } from "../../kanban/cardKey";

import { AssigneeStack } from "./AssigneeAvatar";

interface KanbanCardItemProps {
  card: KanbanCard;
  disabled: boolean;
  onOpen: () => void;
  /** Delete this card; not shown when absent. */
  onDelete?: () => void;
  /** Shown instead of the usual footer; null for none. */
  footer?: ReactNode;
}

export function KanbanCardItem({ card, disabled, onOpen, onDelete, footer }: KanbanCardItemProps) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: card.id,
    disabled,
  });

  return (
    <Card
      ref={setNodeRef}
      variant="outlined"
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === "Enter") onOpen();
      }}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      {...attributes}
      {...listeners}
      sx={{
        p: 1.125,
        borderRadius: 1,
        cursor: disabled ? "pointer" : "grab",
        opacity: isDragging ? 0.4 : 1,
        display: "flex",
        flexDirection: "column",
        gap: 0.75,
        "&:hover": { borderColor: "var(--fs-accent-line)" },
      }}
    >
      <Box sx={{ display: "flex", alignItems: "flex-start", gap: 0.5 }}>
        <Typography
          variant="body2"
          sx={{ fontWeight: 500, lineHeight: 1.35, flex: 1, minWidth: 0 }}
        >
          {card.title || "Untitled card"}
        </Typography>
        {onDelete && !disabled && (
          <Tooltip title="Delete card">
            <IconButton
              size="small"
              aria-label={`Delete card ${card.title || ""}`.trim()}
              onPointerDown={(e) => e.stopPropagation()}
              onKeyDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                onDelete();
              }}
              sx={{ mt: -0.5, mr: -0.5, p: 0.375 }}
            >
              <Trash2 size={13} />
            </IconButton>
          </Tooltip>
        )}
      </Box>

      {card.description && (
        <Typography
          variant="caption"
          color="text.secondary"
          sx={{
            display: "-webkit-box",
            WebkitLineClamp: 2,
            WebkitBoxOrient: "vertical",
            overflow: "hidden",
            lineHeight: 1.4,
          }}
        >
          {card.description}
        </Typography>
      )}

      {footer !== undefined ? footer : <DefaultFooter card={card} />}
    </Card>
  );
}

/** Identity and labels left, ownership and attachments right. */
function DefaultFooter({ card }: { card: KanbanCard }) {
  return (
    <Box sx={{ display: "flex", alignItems: "center", gap: 0.75, minWidth: 0 }}>
      <Tooltip title={card.id}>
        <Typography
          variant="caption"
          color="text.secondary"
          sx={{ fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", fontSize: 10.5 }}
        >
          {shortCardKey(card.id)}
        </Typography>
      </Tooltip>

      {card.labels.length > 0 && (
        <Box sx={{ display: "flex", gap: 0.5, minWidth: 0, overflow: "hidden" }}>
          {card.labels.slice(0, 2).map((label) => (
            <CardLabel key={label} label={label} />
          ))}
          {card.labels.length > 2 && (
            <Tooltip title={card.labels.slice(2).join(", ")}>
              <Box component="span">
                <CardLabel label={`+${card.labels.length - 2}`} />
              </Box>
            </Tooltip>
          )}
        </Box>
      )}

      <Box sx={{ flex: 1, minWidth: 4 }} />

      {card.links.length > 0 && <MetaCount icon={<Link2 size={11} />} value={card.links.length} />}
      {card.attachments.length > 0 && (
        <MetaCount icon={<Paperclip size={11} />} value={card.attachments.length} />
      )}
      <AssigneeStack pubkeys={card.assignees} />
    </Box>
  );
}

function CardLabel({ label }: { label: string }) {
  return (
    <Box
      sx={{
        height: 17,
        px: 0.625,
        borderRadius: "3px",
        bgcolor: "action.selected",
        color: "text.primary",
        fontSize: 10.5,
        fontWeight: 500,
        lineHeight: "17px",
        whiteSpace: "nowrap",
        maxWidth: 84,
        overflow: "hidden",
        textOverflow: "ellipsis",
      }}
    >
      {label}
    </Box>
  );
}

function MetaCount({ icon, value }: { icon: React.ReactNode; value: number }) {
  return (
    <Box
      sx={{
        display: "flex",
        alignItems: "center",
        gap: 0.25,
        color: "text.secondary",
        fontSize: 10.5,
      }}
    >
      {icon}
      {value}
    </Box>
  );
}
