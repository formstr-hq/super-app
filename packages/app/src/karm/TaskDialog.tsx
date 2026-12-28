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
import { useEffect, useState } from "react";

import { AgentFields } from "./AgentFields";
import { message, notSaved, Problem } from "./projectParts";
import type { Project } from "./projects";
import type { RunAgent } from "./runs";
import {
  askComputer,
  moveTask,
  saveTask,
  type ScheduledTask,
  type TaskComputer,
} from "./scheduled";
import { cronOf, DAYS, otherTime, timesOf, type Every } from "./scheduleTimes";
import type { May } from "./taskNews";

const EVERY: Array<{ id: Every; name: string }> = [
  { id: "hour", name: "Every hour" },
  { id: "day", name: "Every day" },
  { id: "weekdays", name: "Every weekday" },
  { id: "week", name: "Every week" },
  { id: "custom", name: "Other times (cron)" },
];

const MAY: Array<{ id: May | ""; name: string }> = [
  { id: "", name: "Nothing, it asks first" },
  { id: "edit", name: "Change files in its folder" },
  { id: "anything", name: "Anything" },
];

/** Make a scheduled task, or change one. */
export function TaskDialog({
  task,
  on: startedOn,
  computers,
  onClose,
}: {
  task?: ScheduledTask;
  /** The computer the task is on. */
  on?: string;
  computers: TaskComputer[];
  /** `npub` is the computer it was saved on. */
  onClose: (npub?: string) => void;
}) {
  // As it was: halfway through a move the task is on both.
  const [on] = useState(startedOn);
  const [place, setPlace] = useState(
    () => on ?? (computers.find((c) => c.state === "ready") ?? computers[0])?.npub ?? "",
  );
  const [projects, setProjects] = useState<Project[]>([]);
  const [id] = useState(() => task?.id ?? crypto.randomUUID());
  const [name, setName] = useState(task?.name ?? "");
  const [instructions, setInstructions] = useState(task?.instructions ?? "");
  const [times, setTimes] = useState(() => timesOf(task?.cron));
  const [project, setProject] = useState(task?.projectId ?? "");
  const [agents, setAgents] = useState<RunAgent[] | null>(null);
  const [picked, setPicked] = useState(task?.agent ?? "");
  const [model, setModel] = useState(task?.model ?? "");
  const [may, setMay] = useState<May | "">(task?.may ?? "");
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    let over = false;
    setAgents(null);
    setProjects([]);
    setProblem(null);
    Promise.all([
      askComputer<{ agents: RunAgent[] }>(place, "agents"),
      askComputer<{ projects: Project[] }>(place, "projects/list"),
    ]).then(
      ([a, p]) => {
        if (over) return;
        setAgents(a.agents);
        setProjects(p.projects);
      },
      (e) => !over && setProblem(message(e)),
    );
    return () => {
      over = true;
    };
  }, [place]);

  const agent =
    agents?.find((a) => a.id === picked) ?? agents?.find((a) => a.default) ?? agents?.[0];
  // The model or project it had may be gone since.
  const offered = agent?.models.some((m) => m.id === model) ? model : "";
  const about = projects.some((p) => p.id === project) ? project : "";
  const cron = cronOf(times);
  const computer = computers.find((c) => c.npub === place);
  const theirTime = otherTime(computer?.zone);
  const change = (to: Partial<typeof times>) => setTimes((t) => ({ ...t, ...to }));

  const save = async () => {
    if (!agent) return;
    setSaving(true);
    setProblem(null);
    try {
      const next = {
        ...{ id, name, instructions, cron, on: task?.on ?? true },
        ...{ agent: agent.id, model: offered, projectId: about, may },
      };
      if (on && on !== place) await moveTask(on, place, next);
      else await saveTask(place, next);
      onClose(place);
    } catch (e) {
      setProblem(notSaved(e));
      setSaving(false);
    }
  };

  return (
    <Dialog open onClose={() => onClose()} fullWidth maxWidth="xs">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <DialogTitle sx={{ fontSize: 18 }}>
          {task ? "Edit scheduled task" : "New scheduled task"}
        </DialogTitle>
        <DialogContent sx={{ display: "grid", gap: 2, pt: "8px !important" }}>
          <TextField
            size="small"
            label="Name"
            required
            autoFocus={!task}
            value={name}
            disabled={saving}
            onChange={(e) => setName(e.target.value)}
            slotProps={{ htmlInput: { maxLength: 200 } }}
          />
          <TextField
            size="small"
            label="What should the agent do?"
            required
            multiline
            minRows={3}
            maxRows={12}
            value={instructions}
            disabled={saving}
            onChange={(e) => setInstructions(e.target.value)}
            slotProps={{ htmlInput: { maxLength: 20_000 } }}
          />
          <TextField
            select
            size="small"
            label="How often"
            value={times.every}
            disabled={saving}
            // Custom times start from the ones chosen so far.
            onChange={(e) => change({ every: e.target.value as Every, cron })}
          >
            {EVERY.map((x) => (
              <MenuItem key={x.id} value={x.id}>
                {x.name}
              </MenuItem>
            ))}
          </TextField>
          {times.every === "week" && (
            <TextField
              select
              size="small"
              label="Day"
              value={times.day}
              disabled={saving}
              onChange={(e) => change({ day: Number(e.target.value) })}
            >
              {DAYS.map((day, i) => (
                <MenuItem key={day} value={i}>
                  {day}
                </MenuItem>
              ))}
            </TextField>
          )}
          {times.every === "hour" ? (
            <TextField
              type="number"
              size="small"
              label="Minutes past the hour"
              required
              value={Number(times.time.slice(3))}
              disabled={saving}
              onChange={(e) => {
                const minute = Math.min(59, Math.max(0, Math.trunc(Number(e.target.value)) || 0));
                change({ time: `09:${String(minute).padStart(2, "0")}` });
              }}
              slotProps={{ htmlInput: { min: 0, max: 59 } }}
            />
          ) : times.every === "custom" ? (
            <TextField
              size="small"
              label="Cron"
              required
              value={times.cron}
              disabled={saving}
              onChange={(e) => change({ cron: e.target.value })}
              helperText="Minute, hour, day of the month, month, day of the week. 0 9 1 * * is 9:00 on the 1st of every month."
              slotProps={{ htmlInput: { style: { fontFamily: "monospace" }, maxLength: 200 } }}
            />
          ) : (
            <TextField
              type="time"
              size="small"
              label="Time"
              required
              value={times.time}
              disabled={saving}
              onChange={(e) => e.target.value && change({ time: e.target.value })}
              helperText={theirTime && `${theirTime}, as on ${computer?.name}`}
              slotProps={{ inputLabel: { shrink: true } }}
            />
          )}
          {computers.length > 1 && (
            <TextField
              select
              size="small"
              label="Computer"
              value={place}
              disabled={saving}
              onChange={(e) => {
                // Agents and projects are each computer's own.
                setPlace(e.target.value);
                setPicked("");
                setModel("");
                setProject("");
                setMay("");
              }}
              helperText={
                on && on !== place
                  ? "The task moves there. Its earlier runs stay as conversations on the old computer."
                  : undefined
              }
            >
              {computers.map((c) => (
                <MenuItem key={c.npub} value={c.npub} disabled={c.state !== "ready"}>
                  {c.name}
                  {c.state === "old"
                    ? " (needs the latest Karm)"
                    : c.state !== "ready" && " (can’t be reached now)"}
                </MenuItem>
              ))}
            </TextField>
          )}
          <AgentFields
            agents={agents ?? []}
            agent={agent}
            model={offered}
            disabled={saving}
            onChange={(a, m) => {
              setPicked(a);
              setModel(m);
            }}
          />
          {!agents && !problem && (
            <Typography role="status" sx={{ fontSize: 13, color: "text.secondary" }}>
              Looking up its agents…
            </Typography>
          )}
          {agents?.length === 0 && (
            <Typography role="status" sx={{ fontSize: 13, color: "text.secondary" }}>
              There’s no agent on that computer.
            </Typography>
          )}
          {projects.length > 0 && (
            <TextField
              select
              size="small"
              label="Project"
              value={about}
              disabled={saving}
              onChange={(e) => setProject(e.target.value)}
              helperText={
                about
                  ? "It works in the project’s folder."
                  : "It works in the computer’s work folder."
              }
              slotProps={{ select: { displayEmpty: true }, inputLabel: { shrink: true } }}
            >
              <MenuItem value="">None</MenuItem>
              {projects.map((p) => (
                <MenuItem key={p.id} value={p.id}>
                  {p.name}
                </MenuItem>
              ))}
            </TextField>
          )}
          <TextField
            select
            size="small"
            label="Without asking, it may do"
            value={may}
            disabled={saving}
            onChange={(e) => setMay(e.target.value as May | "")}
            helperText={
              may === "anything"
                ? `It can run any command and change any file on ${computer?.name ?? "the computer"}, with nobody watching. Only for instructions you trust.`
                : may === "edit"
                  ? "Commands and hidden files still need your OK. While it waits for you, the task doesn’t run again."
                  : "If it needs your OK, it waits for you, and the task doesn’t run again until you answer."
            }
            slotProps={{
              select: { displayEmpty: true },
              inputLabel: { shrink: true },
              formHelperText: { sx: may === "anything" ? { color: "warning.main" } : undefined },
            }}
          >
            {MAY.map((m) => (
              <MenuItem key={m.id} value={m.id}>
                {m.name}
              </MenuItem>
            ))}
          </TextField>
          <Typography sx={{ fontSize: 13, color: "text.secondary" }}>
            Times are the computer’s own, and Karm has to be running on it.
          </Typography>
          <Problem text={problem} />
        </DialogContent>
        <DialogActions>
          <Button color="inherit" onClick={() => onClose()}>
            Cancel
          </Button>
          <Button
            type="submit"
            variant="contained"
            disabled={saving || !agent || !cron || !name.trim() || !instructions.trim()}
          >
            {saving ? "Saving…" : "Save"}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
