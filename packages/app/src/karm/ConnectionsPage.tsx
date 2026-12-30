import {
  Box,
  Button,
  ButtonBase,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Switch,
  Typography,
} from "@mui/material";
import { Plus } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { ConnectionLost } from "../ai/acp/jsonrpc";
import { useSettingsStore } from "../stores/settingsStore";

import { useAgentStore } from "./agentStore";
import { ConnectionDialog } from "./ConnectionDialog";
import {
  checkConnection,
  deleteConnection,
  listConnections,
  saveConnection,
  type Connection,
} from "./connections";
import { FormstrApps } from "./FormstrApps";
import { ConnectPrompt, KarmScreen } from "./KarmScreen";
import { line } from "./pastedConnection";
import { message, Problem } from "./projectParts";
import type { Project } from "./projects";
import { when } from "./scheduleTimes";

function stateOf({ checked }: Connection, trying: boolean): { text: string; color: string } {
  if (trying) return { text: "Trying it…", color: "text.secondary" };
  if (!checked) return { text: "Not tried yet", color: "text.secondary" };
  if (checked.problem) return { text: "Didn’t work", color: "error.main" };
  const n = checked.tools?.length ?? 0;
  return { text: `Works · ${n} ${n === 1 ? "tool" : "tools"}`, color: "success.main" };
}

const usedIn = ({ projects: only }: Connection, projects: Project[]) =>
  only
    ? `In ${only.map((id) => projects.find((p) => p.id === id)?.name ?? "a deleted project").join(", ")}`
    : "In every conversation";

function Row({
  connection,
  projects,
  trying,
  onChange,
  onTry,
  onEdit,
  onDelete,
}: {
  connection: Connection;
  projects: Project[];
  trying: boolean;
  onChange: (on: boolean) => void;
  onTry: () => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const [open, setOpen] = useState(false);
  const { name, on, checked, url, command, args } = connection;
  const state = stateOf(connection, trying);
  const set = connection.env ?? connection.headers ?? [];
  return (
    <Box sx={{ borderBottom: 1, borderColor: "divider" }}>
      <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
        <ButtonBase
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          sx={{
            ...{ display: "block", flex: 1, minWidth: 0, textAlign: "left", px: 1, py: 1.5 },
            "&:hover": { bgcolor: "action.hover" },
          }}
        >
          <Typography noWrap sx={{ fontWeight: 600 }}>
            {name}
          </Typography>
          <Typography sx={{ fontSize: 14, color: "text.secondary" }}>
            {usedIn(connection, projects)}
          </Typography>
          <Typography role="status" sx={{ fontSize: 13, color: state.color }}>
            {state.text}
          </Typography>
        </ButtonBase>
        <Switch
          checked={on}
          onChange={(_, next) => onChange(next)}
          slotProps={{ input: { "aria-label": `${name} is on` } }}
        />
      </Box>
      {open && (
        <Box sx={{ px: 1, pb: 2 }}>
          {checked?.problem && (
            <Typography
              sx={{ fontSize: 13.5, whiteSpace: "pre-wrap", overflowWrap: "anywhere", mb: 1.5 }}
            >
              {checked.problem}
            </Typography>
          )}
          {checked?.tools?.map((t) => (
            <Box key={t.name} sx={{ mb: 1 }}>
              <Typography sx={{ fontSize: 13, fontFamily: "monospace" }}>{t.name}</Typography>
              {t.description && (
                <Typography sx={{ fontSize: 13, color: "text.secondary" }}>
                  {t.description}
                </Typography>
              )}
            </Box>
          ))}
          <Typography
            sx={{
              ...{ mt: 1.5, fontSize: 12.5, fontFamily: "monospace", color: "text.secondary" },
              overflowWrap: "anywhere",
            }}
          >
            {url ?? line(command, args)}
            {connection.transport === "sse" && " (SSE)"}
          </Typography>
          <Typography sx={{ mt: 0.5, fontSize: 13, color: "text.secondary" }}>
            {[set.length && `Saved: ${set.join(", ")}`, checked && `Last tried ${when(checked.at)}`]
              .filter(Boolean)
              .join(" · ")}
          </Typography>
          <Box sx={{ display: "flex", gap: 1, mt: 1.5 }}>
            <Button size="small" variant="outlined" disabled={trying} onClick={onTry}>
              {trying ? "Trying…" : checked ? "Try again" : "Try it"}
            </Button>
            <Button size="small" color="inherit" onClick={onEdit}>
              Edit
            </Button>
            <Button size="small" color="error" onClick={onDelete}>
              Remove
            </Button>
          </Box>
        </Box>
      )}
    </Box>
  );
}

/** Tools and services the agents on this computer can use: MCP servers, added once for all of them. */
export function ConnectionsPage() {
  const connect = useAgentStore((s) => s.connect);
  const online = useAgentStore((s) => s.status === "ready" || s.status === "working");
  const projects = useAgentStore((s) => s.projects) ?? [];
  const npub = useSettingsStore((s) => s.activeHomeNodeNpub);
  const computer = useSettingsStore((s) => s.homeNodes.find((n) => n.npub === npub)?.name);
  const [connections, setConnections] = useState<Connection[] | null>(null);
  const [trying, setTrying] = useState<string[]>([]);
  const [editing, setEditing] = useState<Connection | true | null>(null);
  const [deleting, setDeleting] = useState<Connection | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  // An answer about the computer this device was on before is no use here.
  const current = useRef(npub);
  current.current = npub;

  const show = useCallback(
    async (asked: Promise<Connection[]>) => {
      setProblem(null);
      try {
        const list = await asked;
        if (current.current === npub) setConnections(list);
      } catch (e) {
        if (current.current === npub) setProblem(message(e));
      }
    },
    [npub],
  );
  useEffect(() => {
    void connect();
  }, [connect]);
  useEffect(() => {
    setConnections(null);
    setProblem(null);
  }, [npub]);
  useEffect(() => {
    if (online)
      listConnections().then(
        (list) => {
          if (current.current !== npub) return;
          setConnections(list);
          setProblem(null);
        },
        (e) => {
          if (current.current !== npub || e instanceof ConnectionLost) return;
          setProblem(
            /not found/i.test(message(e))
              ? "Connections need the latest Karm on that computer. Update it there, then come back."
              : message(e),
          );
        },
      );
  }, [online, npub]);

  const tryOut = async (id: string) => {
    setTrying((all) => [...all, id]);
    await show(checkConnection(id));
    // Only this try: a corrected one may have started since.
    setTrying((all) => all.filter((_, i) => i !== all.indexOf(id)));
  };

  if (!npub)
    return (
      <KarmScreen>
        <ConnectPrompt />
      </KarmScreen>
    );
  const name = computer ?? "your computer";
  const addButton = (
    <Button
      variant="contained"
      startIcon={<Plus size={16} />}
      disabled={!connections || !online}
      onClick={() => setEditing(true)}
      sx={{ flexShrink: 0 }}
    >
      Add
    </Button>
  );
  return (
    <KarmScreen>
      <Box sx={{ display: "flex", alignItems: "center", gap: 2, mb: 0.5 }}>
        <Typography component="h1" variant="h5" sx={{ fontWeight: 600, flex: 1 }}>
          Connections
        </Typography>
        {!!connections?.length && addButton}
      </Box>
      <Typography sx={{ color: "text.secondary", fontSize: 14, mb: 2.5 }}>
        Apps, tools and services for every agent on {name}.
      </Typography>
      <Box sx={{ mb: 4, "&:empty": { display: "none" } }}>
        <FormstrApps key={npub} />
      </Box>
      <Problem text={problem} />
      {!connections && !problem && (
        <Typography role="status" sx={{ fontSize: 14, color: "text.secondary" }}>
          {online ? "Loading…" : `Connecting to ${name}…`}
        </Typography>
      )}
      {connections?.length === 0 && (
        <Box sx={{ textAlign: "center", py: 6 }}>
          <Typography sx={{ fontWeight: 600, mb: 0.5 }}>No connections yet</Typography>
          <Typography color="text.secondary" sx={{ mb: 2.5, maxWidth: 400, mx: "auto" }}>
            Add an MCP server here and all your agents can use it, without setting up each of them.
          </Typography>
          {addButton}
        </Box>
      )}
      {!!connections?.length && (
        <>
          <Box sx={{ borderTop: 1, borderColor: "divider" }}>
            {connections.map((c) => (
              <Row
                key={c.id}
                connection={c}
                projects={projects}
                trying={trying.includes(c.id)}
                onChange={(on) => void show(saveConnection({ id: c.id, on }))}
                onTry={() => void tryOut(c.id)}
                onEdit={() => setEditing(c)}
                onDelete={() => setDeleting(c)}
              />
            ))}
          </Box>
          <Typography sx={{ mt: 2, fontSize: 13, color: "text.secondary" }}>
            Changes apply to new conversations, and to others once they’re reopened. Whether an
            agent asks before using a tool is up to that agent: Claude Code asks, opencode usually
            doesn’t. Work you let teammates start here doesn’t get your connections.
          </Typography>
        </>
      )}
      {editing && (
        <ConnectionDialog
          connection={editing === true ? undefined : editing}
          computer={name}
          projects={projects}
          onClose={(saved) => {
            setEditing(null);
            if (!saved) return;
            setConnections(saved.connections);
            // Not if only its name or projects changed: what was found out still holds.
            if (!saved.connections.find((c) => c.id === saved.id)?.checked) void tryOut(saved.id);
          }}
        />
      )}
      <Dialog open={!!deleting} onClose={() => setDeleting(null)}>
        <DialogTitle sx={{ fontSize: 17 }}>Remove “{deleting?.name}”?</DialogTitle>
        <DialogContent>
          <Typography sx={{ fontSize: 14 }}>
            Its saved keys are deleted from {name}. The program itself isn’t touched.
          </Typography>
        </DialogContent>
        <DialogActions>
          <Button color="inherit" onClick={() => setDeleting(null)}>
            Keep it
          </Button>
          <Button
            color="error"
            variant="contained"
            onClick={() => {
              if (deleting) void show(deleteConnection(deleting.id));
              setDeleting(null);
            }}
          >
            Remove
          </Button>
        </DialogActions>
      </Dialog>
    </KarmScreen>
  );
}
