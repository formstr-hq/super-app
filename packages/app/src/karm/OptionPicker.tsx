import { Box, ButtonBase, ListItemText, Menu, MenuItem, TextField } from "@mui/material";
import { Check, ChevronDown } from "lucide-react";
import { useState } from "react";

import type { ConfigOption } from "../ai/acp/acpClient";

import { useAgentStore } from "./agentStore";

/**
 * Plain words for Claude Code's permission modes. Other agents' modes show
 * under their own names.
 */
const MODE_WORDS: Record<string, { name: string; description: string }> = {
  default: { name: "Ask first", description: "Asks before running commands or editing files." },
  acceptEdits: {
    name: "Edit freely",
    description: "Edits files without asking; still asks before running commands.",
  },
  plan: { name: "Plan only", description: "Reads and plans. Changes nothing until you approve." },
  dontAsk: {
    name: "Don't ask",
    description: "Never asks. Does only what you've already allowed; skips the rest.",
  },
  bypassPermissions: {
    name: "Do anything",
    description: "Runs commands and edits files without asking. Only for trusted work.",
  },
};

function words(option: ConfigOption, value: string) {
  const o = option.options.find((x) => x.value === value);
  const isMode = option.id === "mode" || option.category === "mode";
  const friendly = isMode ? MODE_WORDS[value] : undefined;
  if (friendly) return friendly;
  // Claude Code describes models as "Opus 5.6 · For complex work…": show the
  // version as the name, the rest as the description.
  const split = /^(.+?) · (.+)$/.exec(o?.description ?? "");
  if (split && (option.id === "model" || option.category === "model"))
    return {
      name: value === "default" ? `Default (${split[1]})` : split[1],
      description: split[2],
    };
  // "ollama-cloud/DeepSeek V4.1 Flash 1214": the model first, where it runs after.
  const name = o?.name ?? value;
  const slash = name.indexOf("/");
  if (slash > 0 && (option.id === "model" || option.category === "model"))
    return {
      name: name.slice(slash + 1),
      description: [`via ${name.slice(0, slash)}`, o?.description].filter(Boolean).join(" · "),
    };
  return { name, description: o?.description };
}

/** A small menu for one of the agent's choices (model, mode, …). */
export function OptionPicker({ option }: { option: ConfigOption }) {
  const setOption = useAgentStore((s) => s.setOption);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [query, setQuery] = useState("");
  if (option.type !== "select" || option.options.length < 2) return null;
  // Some agents offer dozens of models (opencode: 100+): let people search.
  const searchable = option.options.length > 10;
  const q = query.trim().toLowerCase();
  const shown = q
    ? option.options.filter((o) =>
        `${o.value} ${o.name} ${o.description ?? ""}`.toLowerCase().includes(q),
      )
    : option.options;
  const current = words(option, option.currentValue);
  return (
    <>
      <ButtonBase
        onClick={(e) => setAnchor(e.currentTarget)}
        aria-label={`${option.name}: ${current.name}`}
        title={option.name}
        sx={{
          px: 1,
          py: 0.4,
          borderRadius: 2,
          fontSize: 12.5,
          color: "text.secondary",
          gap: 0.4,
          maxWidth: 180,
          "&:hover": { bgcolor: "action.hover", color: "text.primary" },
        }}
      >
        <Box
          component="span"
          sx={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
        >
          {current.name}
        </Box>
        <ChevronDown size={13} style={{ flexShrink: 0 }} />
      </ButtonBase>
      <Menu
        anchorEl={anchor}
        open={!!anchor}
        onClose={() => {
          setAnchor(null);
          setQuery("");
        }}
        autoFocus={!searchable}
        disableAutoFocusItem={searchable}
        anchorOrigin={{ vertical: "top", horizontal: "left" }}
        transformOrigin={{ vertical: "bottom", horizontal: "left" }}
        slotProps={{ paper: { sx: { maxWidth: 340, maxHeight: 420 } } }}
      >
        {searchable && (
          <Box sx={{ px: 1.5, pb: 1, pt: 0.5 }}>
            <TextField
              size="small"
              fullWidth
              autoFocus
              placeholder={`Find a ${option.name.toLowerCase()}`}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              // Keep the menu's type-to-select from eating the keys.
              onKeyDown={(e) => {
                if (e.key !== "Escape") e.stopPropagation();
              }}
            />
          </Box>
        )}
        {shown.map((o) => {
          const w = words(option, o.value);
          return (
            <MenuItem
              key={o.value}
              selected={o.value === option.currentValue}
              onClick={() => {
                setAnchor(null);
                setQuery("");
                if (o.value !== option.currentValue) void setOption(option.id, o.value);
              }}
              sx={{ alignItems: "flex-start", gap: 1, whiteSpace: "normal" }}
            >
              <Box sx={{ width: 16, pt: 0.4, flexShrink: 0 }}>
                {o.value === option.currentValue && <Check size={14} />}
              </Box>
              <ListItemText
                primary={w.name}
                secondary={w.description}
                slotProps={{
                  primary: { sx: { fontSize: 14 } },
                  secondary: { sx: { fontSize: 12 } },
                }}
              />
            </MenuItem>
          );
        })}
      </Menu>
    </>
  );
}
