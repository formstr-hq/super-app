import { ListItemText, Menu, MenuItem, Typography } from "@mui/material";
import { useState } from "react";

import { useAgentStore, type AboutProject } from "./agentStore";
import { savedHomeNode } from "./homeNodeLink";

/**
 * Start a new conversation. With one agent on the computer it just starts;
 * with several (Claude Code, Codex, opencode, …) it asks which.
 */
export function useNewConversation() {
  const agents = useAgentStore((s) => s.agents);
  const newConversation = useAgentStore((s) => s.newConversation);
  const [menu, setMenu] = useState<{
    anchor: HTMLElement;
    cwd?: string;
    after?: () => void;
    about?: AboutProject;
  } | null>(null);

  const start = (anchor: HTMLElement, cwd?: string, after?: () => void, about?: AboutProject) => {
    if (agents.length > 1) setMenu({ anchor, cwd, after, about });
    else {
      after?.();
      void newConversation(cwd, undefined, about);
    }
  };

  const computer = savedHomeNode()?.name;
  const element = (
    <Menu
      anchorEl={menu?.anchor}
      open={!!menu}
      onClose={() => setMenu(null)}
      slotProps={{ paper: { sx: { minWidth: 220 } } }}
    >
      <Typography sx={{ px: 2, pt: 0.5, pb: 0.75, fontSize: 12, color: "text.secondary" }}>
        New conversation with
      </Typography>
      {agents.map((a) => (
        <MenuItem
          key={a.id}
          onClick={() => {
            const { cwd, about } = menu ?? {};
            menu?.after?.();
            setMenu(null);
            void newConversation(cwd, a.id, about);
          }}
        >
          <ListItemText
            primary={a.name}
            secondary={[computer && `On ${computer}`, a.default && "Default"]
              .filter(Boolean)
              .join(" · ")}
            slotProps={{ primary: { sx: { fontSize: 14 } }, secondary: { sx: { fontSize: 12 } } }}
          />
        </MenuItem>
      ))}
    </Menu>
  );

  return { start, element };
}

/** An agent and the computer it runs on, e.g. "Claude Code on studio-pc". */
export function useAgentPlace(id: string | null | undefined): string | null {
  const agents = useAgentStore((s) => s.agents);
  const name = agents.find((a) => a.id === id)?.name;
  const computer = savedHomeNode()?.name;
  return name ? (computer ? `${name} on ${computer}` : name) : null;
}

/** The name of an agent by id, for labels. */
export function useAgentName(id: string | null | undefined): string | null {
  const agents = useAgentStore((s) => s.agents);
  if (!id || agents.length < 2) return null; // only worth saying when there's a choice
  return agents.find((a) => a.id === id)?.name ?? null;
}
