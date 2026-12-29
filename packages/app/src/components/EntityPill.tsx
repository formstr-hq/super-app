import { parseRef, type ModuleType } from "@formstr/core";
import { Box, Chip, Tooltip, Typography } from "@mui/material";
import { useTheme } from "@mui/material/styles";
import { Calendar, ClipboardList, FolderOpen, SquareKanban, X } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useMemo } from "react";

import { accentInk } from "../lib/moduleAccent";

import { DataText } from "./DataText";

const MODULE_META: Record<ModuleType, { icon: LucideIcon; label: string }> = {
  forms: { icon: ClipboardList, label: "Form" },
  calendar: { icon: Calendar, label: "Event" },
  kanban: { icon: SquareKanban, label: "Board" },
  drive: { icon: FolderOpen, label: "File" },
};

interface EntityPillProps {
  naddr: string;
  onRemove?: () => void;
  size?: "sm" | "md";
  /** Kept for callers that embed the pill in editable content. */
  readOnly?: boolean;
}

/** Lightweight cross-module reference chip (the referenced app opens standalone). */
export function EntityPill({ naddr, onRemove, size = "sm" }: EntityPillProps) {
  const mode = useTheme().palette.mode;
  const ref = useMemo(() => parseRef(naddr), [naddr]);

  if (!ref) {
    return (
      <Chip
        size="small"
        label={<DataText variant="caption">{`${naddr.slice(0, 10)}…`}</DataText>}
        variant="outlined"
        sx={{ verticalAlign: "baseline", cursor: "default" }}
      />
    );
  }

  const meta = MODULE_META[ref.module];
  const ink = accentInk(ref.module, mode);
  const Icon = meta.icon;

  return (
    <Tooltip title={`${meta.label}: ${naddr}`}>
      <Chip
        size={size === "sm" ? "small" : "medium"}
        label={
          <Box sx={{ display: "flex", alignItems: "center", gap: 0.5 }}>
            <Icon size={size === "sm" ? 12 : 14} />
            <Typography variant={size === "sm" ? "caption" : "body2"} noWrap>
              {meta.label}
            </Typography>
          </Box>
        }
        variant="outlined"
        onDelete={onRemove ? () => onRemove() : undefined}
        deleteIcon={onRemove ? <X size={12} /> : undefined}
        sx={{
          verticalAlign: "baseline",
          cursor: "default",
          fontWeight: 500,
          color: ink,
          borderColor: ink,
          bgcolor: "transparent",
          "& .MuiChip-deleteIcon": { color: ink, opacity: 0.7 },
          "& .MuiChip-label": { px: 1 },
        }}
      />
    </Tooltip>
  );
}
