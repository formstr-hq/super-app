import {
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  IconButton,
  Radio,
  RadioGroup,
  Switch,
  Typography,
} from "@mui/material";
import { X } from "lucide-react";
import { useEffect, useState } from "react";

import { karmRequest } from "./agentStore";
import { message, Problem, Section } from "./projectParts";
import type { Project } from "./projects";

/** Kept on the computer (home-node/src/agentAccess.ts). */
interface Access {
  mode: "open" | "hidden";
  hidden: string[];
  opened: string[];
  always: { from: string; to: string }[];
}

/** Which projects agents can use from conversations about other ones. */
export function AgentAccessDialog({
  projects,
  onClose,
}: {
  projects: Project[];
  onClose: () => void;
}) {
  const [access, setAccess] = useState<Access | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    karmRequest<Access>("projects/access", {}).then(setAccess, (e) =>
      setProblem(
        /not found/i.test(message(e))
          ? "This needs the latest Karm on your computer. Until then agents only use their own project."
          : message(e),
      ),
    );
  }, []);
  const change = async (what: Record<string, unknown>) => {
    setBusy(true);
    setProblem(null);
    try {
      setAccess(await karmRequest<Access>("projects/change_access", what));
    } catch (e) {
      setProblem(message(e));
    } finally {
      setBusy(false);
    }
  };
  const nameOf = (id: string) => projects.find((p) => p.id === id)?.name;
  const always = (access?.always ?? []).filter((a) => nameOf(a.from) && nameOf(a.to));
  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="xs">
      <DialogTitle sx={{ fontSize: 18 }}>Projects agents can use</DialogTitle>
      <DialogContent>
        <Typography sx={{ fontSize: 14, color: "text.secondary" }}>
          A conversation always has the board of its own project. This is about your other projects:
          agents can read their cards, and add and change some. Before an agent changes one that
          other people see, you’re asked.
          {new Set(projects.flatMap((p) => p.account?.pubkey ?? [])).size > 1 &&
            " Projects of different accounts are never mixed in one conversation."}
        </Typography>
        <Problem text={problem} />
        {access && (
          <>
            <RadioGroup
              aria-label="How projects are hidden from agents"
              value={access.mode}
              onChange={(e) => void change({ mode: e.target.value })}
              sx={{ my: 1 }}
            >
              <FormControlLabel
                value="open"
                disabled={busy}
                control={<Radio size="small" />}
                label="All, except the ones I hide"
              />
              <FormControlLabel
                value="hidden"
                disabled={busy}
                control={<Radio size="small" />}
                label="None, except the ones I open"
              />
            </RadioGroup>
            {[...projects]
              .sort((a, b) => a.name.localeCompare(b.name))
              .map((p) => {
                const open =
                  access.mode === "open"
                    ? !access.hidden.includes(p.id)
                    : access.opened.includes(p.id);
                return (
                  <Box key={p.id} sx={{ display: "flex", alignItems: "center", gap: 1 }}>
                    <Typography noWrap sx={{ flex: 1, minWidth: 0, fontSize: 14.5 }}>
                      {p.name}
                    </Typography>
                    <Typography sx={{ fontSize: 13, color: "text.secondary" }}>
                      {open ? "Open" : "Hidden"}
                    </Typography>
                    <Switch
                      size="small"
                      checked={open}
                      disabled={busy}
                      onChange={() => void change({ projectId: p.id, open: !open })}
                      slotProps={{ input: { "aria-label": `Agents can use ${p.name}` } }}
                    />
                  </Box>
                );
              })}
            {always.length > 0 && (
              <Section title="Changes you always allow">
                {always.map((a) => (
                  <Box
                    key={`${a.from} ${a.to}`}
                    sx={{ display: "flex", alignItems: "center", gap: 1 }}
                  >
                    <Typography sx={{ flex: 1, fontSize: 14, overflowWrap: "anywhere" }}>
                      From {nameOf(a.from)} to {nameOf(a.to)}
                    </Typography>
                    <IconButton
                      size="small"
                      disabled={busy}
                      aria-label={`Ask again before changes from ${nameOf(a.from)} to ${nameOf(a.to)}`}
                      title="Ask again"
                      onClick={() => void change({ forget: a })}
                    >
                      <X size={14} />
                    </IconButton>
                  </Box>
                ))}
              </Section>
            )}
          </>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Done</Button>
      </DialogActions>
    </Dialog>
  );
}
