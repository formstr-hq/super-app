import {
  Box,
  Dialog,
  Divider,
  InputBase,
  List,
  ListItemButton,
  ListItemIcon,
  ListItemText,
  ListSubheader,
  Typography,
} from "@mui/material";
import { useTheme } from "@mui/material/styles";
import {
  FolderKanban,
  Keyboard,
  LogOut,
  MessagesSquare,
  Moon,
  Search,
  Sparkles,
  SquareKanban,
  Sun,
} from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { useNavigate } from "react-router-dom";

import { useAgentStore } from "../karm/agentStore";
import { folderName } from "../karm/ConversationList";
import { matches } from "../karm/projects";
import { useSearch } from "../karm/search";
import { useAuthStore, useSettingsStore } from "../stores";

interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onLoginClick?: () => void;
  onOpenShortcuts?: () => void;
}

type CommandItem = {
  id: string;
  group: string;
  label: string;
  /** Where it is, or the words around what was found. */
  detail?: string;
  shortcut?: string;
  icon: React.ElementType;
  action: () => void;
  danger?: boolean;
};

const MAX_TITLES = 10;

export function CommandPalette({
  open,
  onOpenChange,
  onLoginClick,
  onOpenShortcuts,
}: CommandPaletteProps) {
  const navigate = useNavigate();
  const { isLoggedIn, openAuthModal } = useAuthStore();
  const { themeMode, toggleTheme } = useSettingsStore();
  const projects = useAgentStore((s) => s.projects);
  const sessions = useAgentStore((s) => s.sessions);
  const refreshSessions = useAgentStore((s) => s.refreshSessions);
  const openConversation = useAgentStore((s) => s.openConversation);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const theme = useTheme();
  const { found, searching, problem } = useSearch(open ? query : "");
  useEffect(() => {
    if (open) void refreshSessions();
  }, [open, refreshSessions]);

  const close = () => {
    onOpenChange(false);
    setQuery("");
  };
  const run = (fn: () => void) => {
    close();
    setTimeout(fn, 10);
  };

  const allItems: CommandItem[] = [
    {
      id: "nav-overview",
      group: "Navigate",
      label: "Overview",
      icon: Sparkles,
      action: () => run(() => navigate("/overview")),
    },
    {
      id: "nav-agent",
      group: "Navigate",
      label: "Conversations",
      shortcut: "G A",
      icon: Sparkles,
      action: () => run(() => navigate("/agent")),
    },
    {
      id: "nav-projects",
      group: "Navigate",
      label: "Projects",
      shortcut: "G P",
      icon: Sparkles,
      action: () => run(() => navigate("/projects")),
    },
    {
      id: "nav-chat",
      group: "Navigate",
      label: "Chat",
      icon: Sparkles,
      action: () => run(() => navigate("/chat")),
    },
    {
      id: "nav-meet",
      group: "Navigate",
      label: "Meet",
      icon: Sparkles,
      action: () => run(() => navigate("/meet")),
    },
    {
      id: "nav-scheduled",
      group: "Navigate",
      label: "Scheduled",
      shortcut: "G S",
      icon: Sparkles,
      action: () => run(() => navigate("/scheduled")),
    },
    {
      id: "nav-files",
      group: "Navigate",
      label: "Files",
      icon: Sparkles,
      action: () => run(() => navigate("/files")),
    },
    {
      id: "nav-connections",
      group: "Navigate",
      label: "Connections",
      icon: Sparkles,
      action: () => run(() => navigate("/connections")),
    },
    {
      id: "nav-devices",
      group: "Navigate",
      label: "Devices",
      shortcut: "G D",
      icon: Sparkles,
      action: () => run(() => navigate("/devices")),
    },
    {
      id: "toggle-theme",
      group: "Interface",
      label: `Switch to ${themeMode === "dark" ? "light" : "dark"} theme`,
      icon: themeMode === "dark" ? Sun : Moon,
      action: () => run(toggleTheme),
    },
    ...(onOpenShortcuts
      ? [
          {
            id: "help-shortcuts",
            group: "Help",
            label: "Keyboard shortcuts",
            shortcut: "?",
            icon: Keyboard,
            action: () => run(onOpenShortcuts),
          },
        ]
      : []),
    ...(isLoggedIn
      ? [
          {
            id: "logout",
            group: "Account",
            label: "Sign out",
            icon: LogOut,
            action: () => run(() => openAuthModal("signout")),
            danger: true,
          },
        ]
      : onLoginClick
        ? [
            {
              id: "login",
              group: "Account",
              label: "Sign in",
              icon: Sparkles,
              action: () => run(onLoginClick),
            },
          ]
        : []),
  ];

  // Only once you search: there can be many.
  const projectItems = (projects ?? [])
    .filter((p) => matches(query.trim(), p.name))
    .map(
      (p): CommandItem => ({
        id: `project-${p.id}`,
        group: "Projects",
        label: p.name,
        icon: FolderKanban,
        action: () => run(() => navigate(`/projects/${p.id}`)),
      }),
    );
  const conversation = (
    c: { sessionId: string; cwd?: string; agent?: string },
    more: Pick<CommandItem, "group" | "label" | "detail">,
  ): CommandItem => ({
    id: `${more.group}-${c.sessionId}`,
    icon: MessagesSquare,
    action: () =>
      run(() => {
        navigate("/agent");
        void openConversation(c.sessionId, c.cwd, c.agent);
      }),
    ...more,
  });
  const byTitle = (sessions ?? [])
    .filter((s) => s.title && matches(query.trim(), s.title))
    .slice(0, MAX_TITLES);
  const conversationItems = byTitle.map((s) =>
    conversation(s, {
      group: "Conversations",
      label: s.title!,
      detail: s.cwd && folderName(s.cwd),
    }),
  );
  // These come from the computer a moment later, so they're last: nothing moves under your cursor.
  const cardItems = found.cards.map((c): CommandItem => {
    const project = projects?.find((p) => p.id === c.projectId)?.name;
    return {
      id: `card-${c.projectId}-${c.cardId}`,
      group: "Cards",
      label: c.title,
      detail: [project, c.text].filter(Boolean).join(" · "),
      icon: SquareKanban,
      action: () =>
        run(() =>
          navigate(`/projects/${c.projectId}?tab=board&card=${encodeURIComponent(c.cardId)}`),
        ),
    };
  });
  const messageItems = found.messages
    .filter((m) => !byTitle.some((s) => s.sessionId === m.sessionId))
    .map((m) => {
      const known = sessions?.find((s) => s.sessionId === m.sessionId);
      return conversation(
        { ...m, cwd: known?.cwd ?? m.cwd, agent: known?.agent ?? m.agent },
        {
          group: "Said in conversations",
          label: known?.title || "Untitled conversation",
          detail: m.text,
        },
      );
    });
  const filtered = query.trim()
    ? [
        ...allItems.filter((i) => i.label.toLowerCase().includes(query.trim().toLowerCase())),
        ...projectItems,
        ...conversationItems,
        ...cardItems,
        ...messageItems,
      ]
    : allItems;

  const groups = [...new Set(filtered.map((i) => i.group))];

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);
  useEffect(() => {
    if (open) setTimeout(() => inputRef.current?.focus(), 50);
  }, [open]);

  const handleKeyDown = (e: KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIndex((i) => Math.min(i + 1, filtered.length - 1));
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIndex((i) => Math.max(i - 1, 0));
    }
    if (e.key === "Enter") {
      e.preventDefault();
      filtered[activeIndex]?.action();
    }
    if (e.key === "Escape") {
      close();
    }
  };

  let itemIndex = -1;

  return (
    <Dialog
      open={open}
      onClose={close}
      fullWidth
      maxWidth="sm"
      PaperProps={{
        sx: {
          borderRadius: 2,
          overflow: "hidden",
          mt: "10vh",
          verticalAlign: "top",
        },
      }}
    >
      {/* Search input */}
      <Box
        sx={{
          display: "flex",
          alignItems: "center",
          gap: 1.5,
          px: 2,
          py: 1.5,
          borderBottom: `1px solid ${theme.palette.divider}`,
        }}
      >
        <Search size={16} color={theme.palette.text.secondary} />
        <InputBase
          inputRef={inputRef}
          fullWidth
          placeholder="Search projects, cards and conversations…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={handleKeyDown}
          sx={{ fontSize: 14 }}
        />
      </Box>

      {/* Results */}
      <Box sx={{ maxHeight: 400, overflowY: "auto" }}>
        {filtered.length === 0 ? (
          <Box sx={{ py: 4, textAlign: "center" }}>
            <Typography role="status" variant="body2" sx={{ color: "text.secondary" }}>
              {searching ? "Searching…" : "No results."}
            </Typography>
          </Box>
        ) : (
          <List dense disablePadding>
            {groups.map((group, gi) => {
              const groupItems = filtered.filter((i) => i.group === group);
              return (
                <Box key={group}>
                  {gi > 0 && <Divider />}
                  <ListSubheader
                    disableSticky
                    sx={{
                      bgcolor: "transparent",
                      fontSize: 10,
                      fontWeight: 600,
                      textTransform: "uppercase",
                      letterSpacing: "0.06em",
                      color: "text.secondary",
                      lineHeight: "28px",
                      px: 2,
                    }}
                  >
                    {group}
                  </ListSubheader>
                  {groupItems.map((item) => {
                    itemIndex++;
                    const idx = itemIndex;
                    const Icon = item.icon;
                    return (
                      <ListItemButton
                        key={item.id}
                        selected={activeIndex === idx}
                        ref={activeIndex === idx ? showSelected : undefined}
                        onClick={item.action}
                        onMouseEnter={() => setActiveIndex(idx)}
                        sx={{
                          px: 2,
                          py: 0.75,
                          borderRadius: 0,
                          ...(item.danger && { color: "error.main" }),
                        }}
                      >
                        <ListItemIcon
                          sx={{
                            minWidth: 32,
                            color: item.danger ? "error.main" : "text.secondary",
                          }}
                        >
                          <Icon size={15} />
                        </ListItemIcon>
                        <ListItemText
                          primary={item.label}
                          secondary={item.detail}
                          primaryTypographyProps={{ variant: "body2" }}
                          secondaryTypographyProps={{
                            variant: "caption",
                            sx: { display: "block", overflowWrap: "anywhere" },
                          }}
                        />
                        {item.shortcut && (
                          <Typography
                            variant="caption"
                            sx={{
                              fontFamily: "monospace",
                              color: "text.secondary",
                              bgcolor: "background.paper",
                              px: 0.75,
                              py: 0.25,
                              borderRadius: "4px",
                              border: `1px solid ${theme.palette.divider}`,
                            }}
                          >
                            {item.shortcut}
                          </Typography>
                        )}
                      </ListItemButton>
                    );
                  })}
                </Box>
              );
            })}
          </List>
        )}
        {problem && (
          <Typography role="status" sx={{ px: 2, py: 1.5, fontSize: 13, color: "text.secondary" }}>
            {problem}
          </Typography>
        )}
      </Box>
    </Dialog>
  );
}

/** Keeps it in view when going through the list with the arrow keys. */
const showSelected = (el: HTMLElement | null) => el?.scrollIntoView?.({ block: "nearest" });

export function useCommandPaletteHotkey(open: boolean, onOpenChange: (open: boolean) => void) {
  useEffect(() => {
    const handler = (e: globalThis.KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        onOpenChange(!open);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [open, onOpenChange]);
}
