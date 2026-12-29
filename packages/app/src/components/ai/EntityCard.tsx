import { Box, Typography } from "@mui/material";
import { useTheme } from "@mui/material/styles";
import { Calendar, ClipboardList, FileText, FolderOpen } from "lucide-react";

import type { EntityRef } from "../../ai/types";

const MODULE_ICONS: Record<string, typeof FileText> = {
  forms: ClipboardList,
  calendar: Calendar,
  drive: FolderOpen,
};

const MODULE_TEXT: Record<string, { light: string; dark: string }> = {
  forms: { light: "#1d4ed8", dark: "#93c5fd" },
  calendar: { light: "#c2410c", dark: "#fdba74" },
  drive: { light: "#7e22ce", dark: "#d8b4fe" },
};

/** A created entity; it lives in the standalone app, so this is just a label. */
export function EntityCard({ entity }: { entity: EntityRef }) {
  const theme = useTheme();
  const mode = theme.palette.mode;
  const Icon = MODULE_ICONS[entity.module] ?? FileText;
  const textColor = MODULE_TEXT[entity.module]?.[mode] ?? theme.palette.text.secondary;

  return (
    <Box
      title={`${entity.module}: ${entity.label}`}
      sx={{
        display: "inline-flex",
        alignItems: "center",
        gap: 0.75,
        flexShrink: 0,
        border: `1px solid ${textColor}44`,
        borderRadius: 1,
        px: 1,
        py: 0.5,
        fontSize: 12,
        color: textColor,
        bgcolor: `${textColor}11`,
      }}
    >
      <Icon size={12} />
      <Typography
        component="span"
        variant="caption"
        noWrap
        sx={{ maxWidth: 120, color: "inherit", fontSize: 12 }}
      >
        {entity.label}
      </Typography>
    </Box>
  );
}
