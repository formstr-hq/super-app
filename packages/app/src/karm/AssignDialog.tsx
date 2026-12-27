import type { KanbanBoard } from "@formstr/kanban-team";
import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  MenuItem,
  TextField,
  Typography,
} from "@mui/material";
import { useCallback, useEffect, useState } from "react";

import { useAccountName } from "./accounts";
import { savedHomeNode } from "./homeNodeLink";
import { message, Problem } from "./projectParts";
import { agentsHere, otherComputers, runOnOther, type OtherComputer, type RunAgent } from "./runs";

const HERE = "here";
const DEFAULT_MODEL = "";

function ComputerName({ computer }: { computer: OtherComputer }) {
  const person = useAccountName({ pubkey: computer.person });
  return (
    <>
      {person}: {computer.name}
    </>
  );
}

/** Give a card to an agent: on which computer, which agent, and with which model. */
export function AssignDialog({
  projectId,
  cardId,
  onGive,
  board,
  onAsked,
  onClose,
}: {
  /** The project on the connected computer, if it's there. */
  projectId?: string;
  cardId: string;
  /** Start one on the connected computer, if there is one. */
  onGive?: (agent?: string, model?: string) => Promise<unknown>;
  /** The shared board, if it's shared. */
  board?: () => Promise<KanbanBoard>;
  /** Another computer took it. */
  onAsked: (computer: string) => void;
  onClose: () => void;
}) {
  const hasHere = !!onGive;
  const [here, setHere] = useState<RunAgent[] | null>(null);
  const [others, setOthers] = useState<{ board: KanbanBoard; found: OtherComputer[] } | null>(null);
  const [looking, setLooking] = useState(false);
  const [place, setPlace] = useState(hasHere ? HERE : "");
  const [picked, setPicked] = useState("");
  const [model, setModel] = useState(DEFAULT_MODEL);
  const [starting, setStarting] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    if (!hasHere) return;
    let over = false;
    void agentsHere().then((agents) => !over && setHere(agents));
    return () => {
      over = true;
    };
  }, [hasHere]);

  const other = others?.found.find((c) => c.pubkey === place);
  const agents = (place === HERE ? here : other?.agents) ?? [];
  const agent = agents.find((a) => a.id === picked) ?? agents.find((a) => a.default) ?? agents[0];
  const go = (to: string) => {
    setPlace(to);
    setPicked("");
    setModel(DEFAULT_MODEL);
  };

  const look = useCallback(async () => {
    if (!board) return;
    setLooking(true);
    setProblem(null);
    try {
      const opened = await board();
      const found = await otherComputers(opened, projectId);
      setOthers({ board: opened, found });
      if (!hasHere && found[0]) setPlace(found[0].pubkey);
    } catch (e) {
      setProblem(message(e));
    } finally {
      setLooking(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `board` is a new function each time
  }, [projectId, hasHere]);
  // With no computer of your own connected there's nothing else to choose from.
  useEffect(() => {
    if (!hasHere) void look();
  }, [hasHere, look]);

  const start = async () => {
    if (!agent) return;
    setStarting(true);
    setProblem(null);
    try {
      if (place === HERE) await onGive?.(agent.id, model || undefined);
      else if (other && others) {
        const run = { card: cardId, agent: agent.id, ...(model ? { model } : {}) };
        await runOnOther(others.board, other, run);
        onAsked(other.name);
      }
      onClose();
    } catch (e) {
      setProblem(message(e));
      setStarting(false);
    }
  };

  const places = (hasHere ? 1 : 0) + (others?.found.length ?? 0);
  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="xs">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void start();
        }}
      >
        <DialogTitle sx={{ fontSize: 18 }}>Give to an agent</DialogTitle>
        <DialogContent sx={{ display: "grid", gap: 2, pt: "8px !important" }}>
          {places > 0 && (
            <TextField
              select
              size="small"
              label="Computer"
              value={place}
              disabled={starting}
              onChange={(e) => go(e.target.value)}
            >
              {hasHere && (
                <MenuItem value={HERE}>{savedHomeNode()?.name ?? "Your computer"}</MenuItem>
              )}
              {others?.found.map((c) => (
                <MenuItem key={c.pubkey} value={c.pubkey}>
                  <ComputerName computer={c} />
                </MenuItem>
              ))}
            </TextField>
          )}
          {agent && (
            <TextField
              select
              size="small"
              label="Agent"
              value={agent.id}
              disabled={starting}
              onChange={(e) => {
                setPicked(e.target.value);
                setModel(DEFAULT_MODEL);
              }}
            >
              {agents.map((a) => (
                <MenuItem key={a.id} value={a.id}>
                  {a.name}
                </MenuItem>
              ))}
            </TextField>
          )}
          {agent && agent.models.length > 0 && (
            <TextField
              select
              size="small"
              label="Model"
              value={model}
              disabled={starting}
              onChange={(e) => setModel(e.target.value)}
              slotProps={{
                select: { displayEmpty: true },
                inputLabel: { shrink: true },
              }}
            >
              <MenuItem value={DEFAULT_MODEL}>The one it normally uses</MenuItem>
              {agent.models.map((m) => (
                <MenuItem key={m.id} value={m.id}>
                  {m.name}
                </MenuItem>
              ))}
            </TextField>
          )}
          {agent && agent.models.length === 0 && (
            <Typography sx={{ fontSize: 13, color: "text.secondary" }}>
              It uses its normal model. You can choose one here once it has been used in Karm.
            </Typography>
          )}
          {other && (
            <Typography sx={{ fontSize: 13, color: "text.secondary" }}>
              It works in that computer’s copy of the project and uses its owner’s AI account. If
              the agent asks a question, its owner has to answer it.
            </Typography>
          )}
          {board && !others && hasHere && (
            <Button size="small" disabled={looking} onClick={() => void look()}>
              {looking ? "Asking the other computers…" : "Use someone else’s computer"}
            </Button>
          )}
          {!hasHere && looking && (
            <Typography role="status" sx={{ fontSize: 14 }}>
              Asking the computers on this project…
            </Typography>
          )}
          {others?.found.length === 0 && (
            <Typography role="status" sx={{ fontSize: 14, color: "text.secondary" }}>
              No other computer answered. It has to be on, and its owner has to allow you on it,
              under Devices.
            </Typography>
          )}
          <Problem text={problem} />
        </DialogContent>
        <DialogActions>
          {!hasHere && !looking && !others?.found.length && (
            <Button onClick={() => void look()}>Try again</Button>
          )}
          <Button color="inherit" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="contained" disabled={starting || looking || !agent}>
            {starting ? "Starting…" : "Start"}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
