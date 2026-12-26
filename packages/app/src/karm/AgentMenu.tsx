import { ListItemText, Menu, MenuItem, Typography } from "@mui/material";
import { useState } from "react";

import { useSettingsStore, type HomeNodeAgent, type HomeNodeLink } from "../stores/settingsStore";

import { useAgentStore, type AboutProject } from "./agentStore";
import { savedHomeNode } from "./homeNodeLink";

interface AgentChoice {
  node: HomeNodeLink;
  agent: (HomeNodeAgent & { default?: boolean }) | null;
}

/**
 * Start a new conversation. With one agent on one computer it just starts;
 * with several (Claude Code, opencode, … on this or another computer) it asks
 * which one.
 */
export function useNewConversation() {
  const agents = useAgentStore((s) => s.agents);
  const homeNodes = useSettingsStore((s) => s.homeNodes);
  const activeNpub = useSettingsStore((s) => s.activeHomeNodeNpub);
  const newConversation = useAgentStore((s) => s.newConversation);
  const newConversationOn = useAgentStore((s) => s.newConversationOn);
  const [menu, setMenu] = useState<{
    anchor: HTMLElement;
    cwd?: string;
    after?: () => void;
    about?: AboutProject;
  } | null>(null);

  const choices: AgentChoice[] = [];
  for (const node of homeNodes) {
    const list: Array<HomeNodeAgent & { default?: boolean }> =
      node.npub === activeNpub && agents.length
        ? agents.map((a) => ({ id: a.id, name: a.name, default: a.default }))
        : (node.agents ?? []);
    if (list.length) for (const agent of list) choices.push({ node, agent });
    else if (node.npub !== activeNpub) choices.push({ node, agent: null });
  }

  // A folder from the conversation on screen belongs to the computer it came
  // from; another computer uses its own work folder instead.
  const cwdFor = (node: HomeNodeLink, cwd?: string) => (node.npub === activeNpub ? cwd : undefined);

  const start = (anchor: HTMLElement, cwd?: string, after?: () => void, about?: AboutProject) => {
    if (choices.length > 1) {
      setMenu({ anchor, cwd, after, about });
      return;
    }
    const only = choices[0];
    after?.();
    if (only)
      void newConversationOn(
        only.node.npub,
        cwdFor(only.node, cwd),
        only.agent?.id ?? undefined,
        about,
      );
    else void newConversation(cwd, undefined, about);
  };

  const element = (
    <Menu
      anchorEl={menu?.anchor}
      open={!!menu}
      onClose={() => setMenu(null)}
      slotProps={{ paper: { sx: { minWidth: 240 } } }}
    >
      <Typography sx={{ px: 2, pt: 0.5, pb: 0.75, fontSize: 12, color: "text.secondary" }}>
        New conversation with
      </Typography>
      {choices.map(({ node, agent: a }) => (
        <MenuItem
          key={`${node.npub}:${a?.id ?? "default"}`}
          onClick={() => {
            const { cwd, about } = menu ?? {};
            menu?.after?.();
            setMenu(null);
            void newConversationOn(node.npub, cwdFor(node, cwd), a?.id ?? undefined, about);
          }}
        >
          <ListItemText
            primary={a?.name ?? "New conversation"}
            secondary={[`On ${node.name}`, a?.default && "Default"].filter(Boolean).join(" · ")}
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
