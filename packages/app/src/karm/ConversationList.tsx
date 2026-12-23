import {
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Drawer,
  IconButton,
  InputAdornment,
  TextField,
  Typography,
  useMediaQuery,
} from "@mui/material";
import { Folder, Plus, Search, Trash2, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import type { LiveSession, SessionSummary } from "../ai/acp/acpClient";

import { AddToProject, projectNames } from "./AddToProject";
import { useNewConversation } from "./AgentMenu";
import { useAgentStore } from "./agentStore";

/** "3m", "2h", "Tue", "12 Dec". */
export function ago(iso?: string): string {
  if (!iso) return "";
  const t = new Date(iso).getTime();
  const s = (Date.now() - t) / 1000;
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  if (s < 6 * 86400) return new Date(t).toLocaleDateString(undefined, { weekday: "short" });
  return new Date(t).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

export const folderName = (cwd: string) => cwd.split(/[\\/]/).filter(Boolean).pop() ?? cwd;

/** What's happening in a conversation right now, in a few words. */
function liveLabel(live: LiveSession | undefined, me: string | null): string | null {
  if (!live) return null;
  if (live.waiting) return "Needs you";
  if (live.busy) return "Working…";
  const others = live.devices.filter((d) => d !== me);
  if (others.length) return `Open on ${others.join(", ")}`;
  return null;
}

const PER_FOLDER = 6;

/**
 * Every conversation with the agent on your computer (including ones started
 * in a terminal), grouped by folder, newest first. Shows which are open on
 * which device, working, or waiting for you.
 */
export function ConversationList({ open, onClose }: { open: boolean; onClose: () => void }) {
  const phone = useMediaQuery("(max-width:700px)");
  const sessions = useAgentStore((s) => s.sessions);
  const live = useAgentStore((s) => s.live);
  const current = useAgentStore((s) => s.sessionId);
  const refresh = useAgentStore((s) => s.refreshSessions);
  const openConversation = useAgentStore((s) => s.openConversation);
  const agents = useAgentStore((s) => s.agents);
  const projects = useAgentStore((s) => s.projects);
  const fresh = useNewConversation();
  const agentName = (id?: string) =>
    agents.length > 1 && id ? (agents.find((a) => a.id === id)?.name ?? id) : null;
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (open) void refresh();
  }, [open, refresh]);

  const groups = useMemo(() => {
    const liveById = new Map(live.map((l) => [l.sessionId, l]));
    const q = query.trim().toLowerCase();
    const byFolder = new Map<string, Array<SessionSummary & { live?: LiveSession }>>();
    for (const s of sessions ?? []) {
      if (q && !`${s.title ?? ""} ${s.cwd}`.toLowerCase().includes(q)) continue;
      const list = byFolder.get(s.cwd) ?? [];
      list.push({ ...s, live: liveById.get(s.sessionId) ?? s.live });
      byFolder.set(s.cwd, list);
    }
    // Folders with something happening first, then by latest activity.
    return [...byFolder.entries()]
      .map(([cwd, list]) => ({
        cwd,
        list,
        active: list.some((s) => s.live?.busy || s.live?.waiting),
        latest: list[0]?.updatedAt ?? "",
      }))
      .sort((a, b) => Number(b.active) - Number(a.active) || b.latest.localeCompare(a.latest));
  }, [sessions, live, query]);

  const deleteConversation = useAgentStore((s) => s.deleteConversation);
  const [deleting, setDeleting] = useState<SessionSummary | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const confirmDelete = async () => {
    if (!deleting) return;
    try {
      await deleteConversation(deleting.sessionId, deleting.agent);
      setDeleting(null);
      setDeleteError(null);
    } catch (e) {
      setDeleteError((e as Error)?.message ?? "Couldn't delete it.");
    }
  };

  const pick = (s: SessionSummary) => {
    onClose();
    void openConversation(s.sessionId, s.cwd, s.agent);
  };

  return (
    <Drawer
      anchor="left"
      open={open}
      onClose={onClose}
      PaperProps={{ sx: { width: phone ? "100%" : 380, maxWidth: "100%" } }}
    >
      <Box sx={{ display: "flex", alignItems: "center", gap: 1, px: 2, pt: 2, pb: 1 }}>
        <Typography variant="h6" sx={{ fontWeight: 600, flex: 1 }}>
          Conversations
        </Typography>
        <IconButton onClick={onClose} aria-label="Close">
          <X size={18} />
        </IconButton>
      </Box>
      <Box sx={{ px: 2, pb: 1, display: "flex", gap: 1 }}>
        <Button
          variant="contained"
          startIcon={<Plus size={16} />}
          onClick={(e) => fresh.start(e.currentTarget, undefined, onClose)}
          sx={{ flexShrink: 0 }}
        >
          New
        </Button>
        <TextField
          size="small"
          fullWidth
          placeholder="Find a conversation"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          slotProps={{
            input: {
              startAdornment: (
                <InputAdornment position="start">
                  <Search size={15} />
                </InputAdornment>
              ),
            },
          }}
        />
      </Box>
      <Box sx={{ overflowY: "auto", flex: 1, pb: 2 }}>
        {sessions === null && (
          <Typography color="text.secondary" sx={{ px: 2, py: 3, fontSize: 14 }}>
            Loading…
          </Typography>
        )}
        {sessions !== null && groups.length === 0 && (
          <Typography color="text.secondary" sx={{ px: 2, py: 3, fontSize: 14 }}>
            {query ? "Nothing matches." : "No conversations yet."}
          </Typography>
        )}
        {groups.map(({ cwd, list }) => {
          const shown = expanded[cwd] ? list : list.slice(0, PER_FOLDER);
          return (
            <Box key={cwd} sx={{ mt: 1.5 }}>
              <Box
                title={cwd}
                sx={{ display: "flex", alignItems: "center", gap: 1, px: 2, py: 0.5 }}
              >
                <Folder size={14} />
                <Typography sx={{ fontWeight: 600, fontSize: 13.5, flex: 1 }} noWrap>
                  {folderName(cwd)}
                </Typography>
                <IconButton
                  size="small"
                  aria-label={`New conversation in ${folderName(cwd)}`}
                  title={`New conversation in ${cwd}`}
                  onClick={(e) => fresh.start(e.currentTarget, cwd, onClose)}
                >
                  <Plus size={14} />
                </IconButton>
              </Box>
              {shown.map((s) => {
                const inProjects = projectNames(projects, s.sessionId);
                const label = [
                  liveLabel(s.live, null),
                  agentName(s.agent),
                  inProjects.length > 0 && `in ${inProjects.join(", ")}`,
                ]
                  .filter(Boolean)
                  .join(" · ");
                const selected = s.sessionId === current;
                return (
                  <Box
                    key={s.sessionId}
                    sx={{
                      display: "flex",
                      alignItems: "center",
                      bgcolor: selected ? "action.selected" : "transparent",
                      "&:hover": { bgcolor: "action.hover" },
                      "& .karm-delete": { opacity: { xs: 0.6, md: 0 } },
                      "&:hover .karm-delete, & .karm-delete:focus-visible": { opacity: 1 },
                    }}
                  >
                    <Box
                      component="button"
                      onClick={() => pick(s)}
                      sx={{
                        all: "unset",
                        boxSizing: "border-box",
                        cursor: "pointer",
                        display: "flex",
                        alignItems: "baseline",
                        gap: 1,
                        flex: 1,
                        minWidth: 0,
                        pl: 4.5,
                        pr: 0.5,
                        py: 0.9,
                      }}
                    >
                      <Box sx={{ flex: 1, minWidth: 0 }}>
                        <Typography noWrap sx={{ fontSize: 14 }}>
                          {s.title || "Untitled conversation"}
                        </Typography>
                        {label && (
                          <Typography
                            sx={{
                              fontSize: 12,
                              fontWeight: 600,
                              color: s.live?.waiting
                                ? "warning.main"
                                : s.live?.busy
                                  ? "success.main"
                                  : "text.secondary",
                            }}
                          >
                            {label}
                          </Typography>
                        )}
                      </Box>
                      <Typography sx={{ fontSize: 12, color: "text.secondary", flexShrink: 0 }}>
                        {ago(s.updatedAt)}
                      </Typography>
                    </Box>
                    <AddToProject
                      className="karm-delete"
                      conversation={{
                        sessionId: s.sessionId,
                        title: s.title || "Untitled conversation",
                        agent: s.agent,
                        cwd: s.cwd,
                      }}
                    />
                    <IconButton
                      className="karm-delete"
                      size="small"
                      aria-label={`Delete ${s.title || "conversation"}`}
                      title="Delete"
                      onClick={() => setDeleting(s)}
                      sx={{ mr: 1 }}
                    >
                      <Trash2 size={14} />
                    </IconButton>
                  </Box>
                );
              })}
              {list.length > PER_FOLDER && !expanded[cwd] && (
                <Button
                  size="small"
                  sx={{ ml: 3.5 }}
                  onClick={() => setExpanded((e) => ({ ...e, [cwd]: true }))}
                >
                  {list.length - PER_FOLDER} more
                </Button>
              )}
            </Box>
          );
        })}
      </Box>
      {fresh.element}
      <Dialog
        open={!!deleting}
        onClose={() => {
          setDeleting(null);
          setDeleteError(null);
        }}
      >
        <DialogTitle sx={{ fontSize: 17 }}>Delete this conversation?</DialogTitle>
        <DialogContent>
          <Typography sx={{ fontSize: 14 }}>
            “{deleting?.title || "Untitled conversation"}” will be removed from every device.
          </Typography>
          {deleteError && (
            <Typography sx={{ fontSize: 13.5, color: "error.main", mt: 1 }}>
              {deleteError}
            </Typography>
          )}
        </DialogContent>
        <DialogActions>
          <Button
            color="inherit"
            onClick={() => {
              setDeleting(null);
              setDeleteError(null);
            }}
          >
            Keep it
          </Button>
          <Button color="error" variant="contained" onClick={() => void confirmDelete()}>
            Delete
          </Button>
        </DialogActions>
      </Dialog>
    </Drawer>
  );
}
