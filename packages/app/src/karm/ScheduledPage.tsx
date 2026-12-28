import {
  Box,
  Button,
  ButtonBase,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  Switch,
  Typography,
} from "@mui/material";
import { ArrowLeft, Pencil, Plus, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";

import { useSettingsStore } from "../stores/settingsStore";

import { useAgentStore } from "./agentStore";
import { ConnectPrompt, KarmScreen } from "./KarmScreen";
import { Markdown } from "./Markdown";
import { message, Problem, Section } from "./projectParts";
import {
  deleteTask,
  openRun,
  runTask,
  saveTask,
  useTaskComputers,
  type ScheduledTask,
  type TaskComputer,
  type TaskRun,
} from "./scheduled";
import { describeTimes, otherTime, when } from "./scheduleTimes";
import { TaskDialog } from "./TaskDialog";
import type { May } from "./taskNews";

const capital = (text: string) => text[0].toUpperCase() + text.slice(1);

const STATES: Record<TaskRun["state"], { text: string; color: string }> = {
  working: { text: "Working…", color: "success.main" },
  done: { text: "Finished", color: "text.secondary" },
  stopped: { text: "Stopped", color: "text.secondary" },
  failed: { text: "Failed", color: "error.main" },
};

const NEEDS_YOU = { text: "Needs you", color: "warning.main" };

/** How a run is going, also when it's waiting for an answer. */
const stateOf = (run: TaskRun, { live }: TaskComputer) =>
  run.sessionId && live.some((l) => l.sessionId === run.sessionId && l.waiting)
    ? NEEDS_YOU
    : STATES[run.state];

/** "Every day at 9:00 AM, New York time" */
const timesOn = (task: ScheduledTask, { zone }: TaskComputer) =>
  [capital(describeTimes(task.cron)), otherTime(zone, task.nextAt)].filter(Boolean).join(", ");

/** When it's next due by its computer's clock, and by this device's if that's different. */
function nextOf({ nextAt }: ScheduledTask, { zone }: TaskComputer): string {
  if (!nextAt) return "It’s off.";
  return otherTime(zone, nextAt)
    ? `Next: ${when(nextAt, zone)} there, ${when(nextAt)} here`
    : `Next: ${when(nextAt)}`;
}

const MAY: Record<May, string> = {
  edit: "Changes files in its folder without asking",
  anything: "Does anything without asking",
};

/** "Claude on studio-pc" */
function placeOf(task: ScheduledTask, { agents, name }: TaskComputer): string {
  const agent = task.agent ? agents.find((a) => a.id === task.agent)?.name : "The default agent";
  if (!agents.length) return `On ${name}`;
  return agent ? `${agent} on ${name}` : `On ${name}, where its agent isn’t installed any more`;
}

/** A task's project, if this device is on the same computer and so knows its name. */
const useProject = (task: ScheduledTask, { npub }: TaskComputer) => {
  const active = useSettingsStore((s) => s.activeHomeNodeNpub);
  const project = useAgentStore((s) => s.projects?.find((p) => p.id === task.projectId));
  return npub === active ? project : undefined;
};

interface Placed {
  task: ScheduledTask;
  computer: TaskComputer;
}

function Row({ task, computer, onOpen }: Placed & { onOpen: () => void }) {
  const project = useProject(task, computer);
  const [problem, setProblem] = useState<string | null>(null);
  const last = task.runs[0];
  return (
    <Box sx={{ borderBottom: 1, borderColor: "divider" }}>
      <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
        <ButtonBase
          onClick={onOpen}
          sx={{
            ...{ display: "block", flex: 1, minWidth: 0, textAlign: "left", px: 1, py: 1.5 },
            "&:hover": { bgcolor: "action.hover" },
          }}
        >
          <Typography noWrap sx={{ fontWeight: 600 }}>
            {task.name}
          </Typography>
          <Typography sx={{ fontSize: 14, color: "text.secondary" }}>
            {[timesOn(task, computer), placeOf(task, computer), project?.name]
              .filter(Boolean)
              .join(" · ")}
          </Typography>
          {last && (
            <Typography sx={{ fontSize: 13, color: stateOf(last, computer).color }}>
              {stateOf(last, computer).text} · {when(last.at)}
            </Typography>
          )}
        </ButtonBase>
        <Switch
          checked={task.on}
          disabled={computer.state !== "ready"}
          onChange={(_, on) => {
            setProblem(null);
            saveTask(computer.npub, { id: task.id, on }).catch((e) => setProblem(message(e)));
          }}
          slotProps={{ input: { "aria-label": `${task.name} is on` } }}
        />
      </Box>
      <Problem text={problem} />
    </Box>
  );
}

function RunRow({ run, computer }: { run: TaskRun; computer: TaskComputer }) {
  const navigate = useNavigate();
  const state = stateOf(run, computer);
  return (
    <Box
      sx={{
        ...{ display: "flex", alignItems: "center", gap: 1, py: 1 },
        ...{ borderTop: 1, borderColor: "divider" },
      }}
    >
      <Box sx={{ flex: 1, minWidth: 0 }}>
        <Typography sx={{ fontSize: 14.5 }}>{when(run.at)}</Typography>
        <Typography sx={{ fontSize: 13, color: state.color, overflowWrap: "anywhere" }}>
          {state.text}
          {run.problem && ` · ${run.problem}`}
        </Typography>
        {state === NEEDS_YOU && (
          <Typography sx={{ fontSize: 13, color: "text.secondary" }}>
            Its agent asks for permission. The task doesn’t run again until you answer.
          </Typography>
        )}
        {run.skipped && (
          <Typography sx={{ fontSize: 13, color: "text.secondary" }}>
            The run at {when(run.skipped)} was skipped, because this one was still working.
          </Typography>
        )}
      </Box>
      {run.sessionId && (
        <Button
          size="small"
          disabled={computer.state !== "ready"}
          onClick={() => {
            navigate("/agent");
            void openRun(computer.npub, run);
          }}
        >
          Open conversation
        </Button>
      )}
    </Box>
  );
}

function Task({
  task,
  computer,
  computers,
  onBack,
}: Placed & { computers: TaskComputer[]; onBack: () => void }) {
  const navigate = useNavigate();
  const project = useProject(task, computer);
  const ready = computer.state === "ready";
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [starting, setStarting] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const attempt = (what: Promise<unknown>) => {
    setProblem(null);
    return what.catch((e) => setProblem(message(e)));
  };
  return (
    <>
      <Button
        size="small"
        color="inherit"
        startIcon={<ArrowLeft size={15} />}
        onClick={onBack}
        sx={{ ml: -0.5, mb: 1 }}
      >
        Scheduled
      </Button>
      <Box sx={{ display: "flex", alignItems: "flex-start", gap: 0.5 }}>
        <Typography
          component="h1"
          variant="h5"
          sx={{ fontWeight: 600, flex: 1, minWidth: 0, overflowWrap: "anywhere" }}
        >
          {task.name}
        </Typography>
        <IconButton
          disabled={!ready}
          onClick={() => setEditing(true)}
          aria-label="Edit task"
          title="Edit"
        >
          <Pencil size={17} />
        </IconButton>
        <IconButton
          disabled={!ready}
          onClick={() => setDeleting(true)}
          aria-label="Delete task"
          title="Delete"
        >
          <Trash2 size={17} />
        </IconButton>
      </Box>
      <Typography sx={{ mt: 0.5 }}>
        {timesOn(task, computer)}. {nextOf(task, computer)}
      </Typography>
      <Typography sx={{ mt: 0.5, fontSize: 14, color: "text.secondary" }}>
        {placeOf(task, computer)}
        {project && (
          <>
            {" · "}
            <Box
              component="button"
              onClick={() => navigate(`/projects/${project.id}`)}
              sx={{ all: "unset", cursor: "pointer", textDecoration: "underline" }}
            >
              {project.name}
            </Box>
          </>
        )}
      </Typography>
      {task.may && (
        <Typography sx={{ mt: 0.5, fontSize: 14, color: "text.secondary" }}>
          {MAY[task.may]}
        </Typography>
      )}
      <Button
        variant="outlined"
        disabled={!ready || starting || task.runs[0]?.state === "working"}
        sx={{ mt: 2 }}
        onClick={() => {
          setStarting(true);
          void attempt(runTask(computer.npub, task.id)).finally(() => setStarting(false));
        }}
      >
        {starting ? "Starting…" : "Run now"}
      </Button>
      <Problem text={problem} />
      <Section title="What the agent does">
        <Markdown text={task.instructions} />
      </Section>
      <Section title="Runs">
        {otherTime(computer.zone) && task.runs.length > 0 && (
          <Typography sx={{ fontSize: 13, color: "text.secondary", mb: 1 }}>
            In this device’s time.
          </Typography>
        )}
        {task.runs.map((r) => (
          <RunRow key={r.id} run={r} computer={computer} />
        ))}
        {task.runs.length === 0 && (
          <Typography color="text.secondary" sx={{ fontSize: 14 }}>
            None yet.
          </Typography>
        )}
      </Section>
      {editing && (
        <TaskDialog
          task={task}
          on={computer.npub}
          computers={computers}
          onClose={() => setEditing(false)}
        />
      )}
      <Dialog open={deleting} onClose={() => setDeleting(false)}>
        <DialogTitle sx={{ fontSize: 17 }}>Delete “{task.name}”?</DialogTitle>
        <DialogContent>
          <Typography sx={{ fontSize: 14 }}>
            It won’t run any more. Conversations from its runs stay.
          </Typography>
        </DialogContent>
        <DialogActions>
          <Button color="inherit" onClick={() => setDeleting(false)}>
            Keep it
          </Button>
          <Button
            color="error"
            variant="contained"
            onClick={() => {
              setDeleting(false);
              void attempt(deleteTask(computer.npub, task.id).then(onBack));
            }}
          >
            Delete
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
}

/** What to say about a computer whose tasks can't be shown. */
const missing = ({ name, state, tasks }: TaskComputer) =>
  state === "old"
    ? `Scheduled tasks need the latest Karm on ${name}. Update it there, then come back.`
    : state === "away"
      ? `${name} can’t be reached right now.${tasks.length ? " Its tasks are shown as they last were." : ""}`
      : `Connecting to ${name}…`;

/** What agents do by themselves, at set times, on any of your computers. */
export function ScheduledPage() {
  const computers = useTaskComputers();
  const connect = useAgentStore((s) => s.connect);
  const [params, setParams] = useSearchParams();
  const [creating, setCreating] = useState(false);
  useEffect(() => {
    void connect();
  }, [connect]);

  if (computers.length === 0)
    return (
      <KarmScreen>
        <ConnectPrompt />
      </KarmScreen>
    );
  const all = computers.flatMap((computer) => computer.tasks.map((task) => ({ task, computer })));
  // In the address, so Back works. A moved task is found on its new computer.
  const open = all.find(({ task }) => task.id === params.get("task"));
  if (open)
    return (
      <KarmScreen>
        <Task key={open.task.id} {...open} computers={computers} onBack={() => setParams({})} />
      </KarmScreen>
    );

  const ready = computers.some((c) => c.state === "ready");
  const newButton = (
    <Button
      variant="contained"
      startIcon={<Plus size={16} />}
      disabled={!ready}
      onClick={() => setCreating(true)}
      sx={{ flexShrink: 0 }}
    >
      New task
    </Button>
  );
  return (
    <KarmScreen>
      <Box sx={{ display: "flex", alignItems: "center", gap: 2, mb: 2.5 }}>
        <Typography component="h1" variant="h5" sx={{ fontWeight: 600, flex: 1 }}>
          Scheduled
        </Typography>
        {all.length > 0 && newButton}
      </Box>
      {all.length > 0 ? (
        <Box sx={{ borderTop: 1, borderColor: "divider" }}>
          {all.map(({ task, computer }) => (
            <Row
              key={`${computer.npub} ${task.id}`}
              task={task}
              computer={computer}
              onOpen={() => setParams({ task: task.id })}
            />
          ))}
        </Box>
      ) : (
        ready && (
          <Box sx={{ textAlign: "center", py: 6 }}>
            <Typography sx={{ fontWeight: 600, mb: 0.5 }}>No scheduled tasks yet</Typography>
            <Typography color="text.secondary" sx={{ mb: 2.5, maxWidth: 380, mx: "auto" }}>
              Have an agent do something every day, every week or at other times. Each run is a
              conversation you can open.
            </Typography>
            {newButton}
          </Box>
        )
      )}
      {computers
        .filter((c) => c.state !== "ready")
        .map((c) => (
          <Typography
            key={c.npub}
            role="status"
            sx={{ mt: 2, fontSize: 14, color: "text.secondary" }}
          >
            {missing(c)}
          </Typography>
        ))}
      {creating && <TaskDialog computers={computers} onClose={() => setCreating(false)} />}
    </KarmScreen>
  );
}
