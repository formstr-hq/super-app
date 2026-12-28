import {
  Box,
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  MenuItem,
  TextField,
  Typography,
} from "@mui/material";
import { useState } from "react";

import type { AgentInfo } from "../ai/acp/acpClient";

import { useAgentStore } from "./agentStore";
import { requestReview, type ProjectCard } from "./boards";
import { FolderField } from "./FolderPicker";
import { savedHomeNode } from "./homeNodeLink";
import { message, Problem } from "./projectParts";

const IDEAS = [
  { label: "Test it yourself", text: "Run it and test it yourself, don't only read the changes." },
  {
    label: "Record a video",
    text: "Record a short video of it working, and say where you saved it.",
  },
  { label: "Take screenshots", text: "Take screenshots of what changed." },
];

/** Someone other than the agent that did the work, if there is anyone. */
function suggested(agents: AgentInfo[], worker?: string): string {
  // "Claude Code (yours)" and "Claude Code (included)" are the same agent.
  const plain = (a?: AgentInfo) => a?.name.replace(/ \([^)]*\)$/, "");
  const did = plain(agents.find((a) => a.id === worker));
  const others = agents.filter((a) => plain(a) !== did);
  const from = others.length ? others : agents;
  return (from.find((a) => a.default) ?? from[0])?.id ?? "";
}

/** Ask an agent to look at the work on a card, with instructions if you like. */
export function ReviewDialog({
  projectId,
  card,
  onClose,
  onAsk,
  savedFolder,
}: {
  projectId: string;
  card: ProjectCard;
  onClose: () => void;
  /** Use a computer's project when this card is on a shared board without one locally. */
  onAsk?: (agent: string, instructions: string, folder?: string) => Promise<void>;
  /** The connected computer's folder for this shared project, if it already has one. */
  savedFolder?: string;
}) {
  const agents = useAgentStore((s) => s.agents);
  const computer = savedHomeNode()?.name ?? "your computer";
  const [agent, setAgent] = useState(() => suggested(agents, card.agent));
  const [instructions, setInstructions] = useState("");
  const [folder, setFolder] = useState("");
  const [starting, setStarting] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const ask = async () => {
    setStarting(true);
    setProblem(null);
    try {
      if (onAsk) await onAsk(agent, instructions, folder.trim() || undefined);
      else await requestReview(projectId, card.id, agent, instructions);
      onClose();
    } catch (e) {
      setProblem(message(e));
      setStarting(false);
    }
  };
  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="xs">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void ask();
        }}
      >
        <DialogTitle sx={{ fontSize: 18 }}>Ask for a review</DialogTitle>
        <DialogContent sx={{ display: "grid", gap: 2 }}>
          <Typography color="text.secondary" sx={{ fontSize: 14 }}>
            An agent looks at the work in a new conversation and writes what it finds on the card.
          </Typography>
          {agents.length > 1 && (
            <TextField
              select
              size="small"
              label="Reviewer"
              value={agent}
              onChange={(e) => setAgent(e.target.value)}
            >
              {agents.map((a) => (
                <MenuItem key={a.id} value={a.id}>
                  {a.name}
                </MenuItem>
              ))}
            </TextField>
          )}
          <TextField
            label="Instructions (optional)"
            value={instructions}
            onChange={(e) => setInstructions(e.target.value)}
            multiline
            minRows={3}
            maxRows={12}
            slotProps={{ htmlInput: { maxLength: 4000 } }}
          />
          {onAsk && !savedFolder && (
            <FolderField
              label="Project folder (optional)"
              placeholder="~/Documents/project"
              value={folder}
              disabled={starting}
              onChange={setFolder}
              helperText={`On ${computer}. Where the agent works on this project. Leave empty to use its work folder.`}
            />
          )}
          {onAsk && savedFolder && (
            <Typography sx={{ fontSize: 13, color: "text.secondary" }}>
              Works in {savedFolder} on {computer}. Change the folder from the project page.
            </Typography>
          )}
          <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.75 }}>
            {IDEAS.filter((i) => !instructions.includes(i.text)).map((i) => (
              <Chip
                key={i.label}
                size="small"
                variant="outlined"
                label={i.label}
                onClick={() =>
                  setInstructions((t) => (t.trim() ? `${t.trimEnd()}\n${i.text}` : i.text))
                }
              />
            ))}
          </Box>
          <Problem text={problem} />
        </DialogContent>
        <DialogActions>
          <Button color="inherit" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="contained" disabled={starting || !agent}>
            {starting ? "Starting…" : "Ask for a review"}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
