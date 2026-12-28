import { MenuItem, TextField, Typography } from "@mui/material";

import type { RunAgent } from "./runs";

/** Which of a computer's agents, and with which model. */
export function AgentFields({
  agents,
  agent,
  model,
  disabled,
  onChange,
}: {
  agents: RunAgent[];
  agent?: RunAgent;
  /** Empty for the one it normally uses. */
  model: string;
  disabled?: boolean;
  onChange: (agent: string, model: string) => void;
}) {
  if (!agent) return null;
  return (
    <>
      <TextField
        select
        size="small"
        label="Agent"
        value={agent.id}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value, "")}
      >
        {agents.map((a) => (
          <MenuItem key={a.id} value={a.id}>
            {a.name}
          </MenuItem>
        ))}
      </TextField>
      {agent.models.length > 0 ? (
        <TextField
          select
          size="small"
          label="Model"
          value={model}
          disabled={disabled}
          onChange={(e) => onChange(agent.id, e.target.value)}
          slotProps={{
            select: { displayEmpty: true },
            inputLabel: { shrink: true },
          }}
        >
          <MenuItem value="">The one it normally uses</MenuItem>
          {agent.models.map((m) => (
            <MenuItem key={m.id} value={m.id}>
              {m.name}
            </MenuItem>
          ))}
        </TextField>
      ) : (
        <Typography sx={{ fontSize: 13, color: "text.secondary" }}>
          It uses its normal model. You can choose one here once it has been used in Karm.
        </Typography>
      )}
    </>
  );
}
