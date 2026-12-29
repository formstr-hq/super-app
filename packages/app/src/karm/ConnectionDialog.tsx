import {
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  InputAdornment,
  MenuItem,
  TextField,
  Typography,
} from "@mui/material";
import { Plus, X } from "lucide-react";
import { useState } from "react";

import { saveConnection, type Connection } from "./connections";
import { cleanName, line, readPasted, words } from "./pastedConnection";
import { message, notSaved, Problem } from "./projectParts";
import type { Project } from "./projects";

/** `kept`: the computer has a value already, which isn't shown here. */
interface Value {
  key: number;
  name: string;
  value: string;
  kept: boolean;
  /** "Bearer", when only the token after it is to be filled in. */
  scheme?: string;
}

let lastKey = 0;
const value = (name = "", text = "", kept = false): Value => ({
  ...{ key: ++lastKey, name, value: text, kept },
});
const fromPasted = (all: Record<string, string> = {}) =>
  Object.entries(all).map(([name, text]) => {
    const scheme = /^(\w+) $/.exec(text)?.[1];
    return scheme ? { ...value(name), scheme } : value(name, text);
  });

/** With its scheme, also if that was pasted along with the token. */
const whole = ({ scheme, value: text }: Value) =>
  scheme && !text.toLowerCase().startsWith(`${scheme.toLowerCase()} `)
    ? `${scheme} ${text.trim()}`
    : text;

/** Add an MCP server from whatever its README says, or change one. */
export function ConnectionDialog({
  connection,
  computer,
  projects,
  onClose,
}: {
  connection?: Connection;
  computer: string;
  projects: Project[];
  /** With what the computer has now, and which one was saved. */
  onClose: (saved?: { connections: Connection[]; id: string }) => void;
}) {
  const [id] = useState(() => connection?.id ?? crypto.randomUUID());
  const [pasted, setPasted] = useState("");
  const [read, setRead] = useState(!!connection);
  const [name, setName] = useState(connection?.name ?? "");
  const [web, setWeb] = useState(!!connection?.url);
  const [place, setPlace] = useState(
    connection?.url ?? (connection ? line(connection.command, connection.args) : ""),
  );
  const [transport, setTransport] = useState(connection?.transport);
  const [values, setValues] = useState<Value[]>(() =>
    (connection?.env ?? connection?.headers ?? []).map((n) => value(n, "", true)),
  );
  const [only, setOnly] = useState(connection?.projects ?? null);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const understand = () => {
    setProblem(null);
    try {
      const p = readPasted(pasted);
      setName(p.name);
      setWeb(!!p.url);
      setTransport(p.transport);
      setPlace(p.url ?? line(p.command, p.args));
      setValues(fromPasted(p.url ? p.headers : p.env));
      setRead(true);
    } catch (e) {
      setProblem(message(e));
    }
  };

  const save = async () => {
    setSaving(true);
    setProblem(null);
    try {
      const set = Object.fromEntries(
        values
          .filter((v) => v.name.trim())
          .map((v) => [v.name.trim(), v.kept && !v.value ? null : whole(v)]),
      );
      const [command = "", ...args] = web ? [] : words(place);
      const connections = await saveConnection({
        ...{ id, name: name.trim(), projects: only },
        ...(web ? { url: place.trim(), transport, headers: set } : { command, args, env: set }),
      });
      onClose({ connections, id });
    } catch (e) {
      setProblem(notSaved(e));
      setSaving(false);
    }
  };

  const change = (key: number, to: Partial<Value>) =>
    setValues((all) => all.map((v) => (v.key === key ? { ...v, ...to } : v)));
  const missing = values.some((v) => v.name.trim() && !v.value && !v.kept);
  const placeholder = /<[^<>\s]+>/.exec(place)?.[0];
  const hint = placeholder
    ? `Replace ${placeholder} first.`
    : /(api[-_]?key|token|secret|password)[= ][^\s-]/i.test(place)
      ? "Keys in here can be seen on your devices and by others on that computer. Use a setting below if you can."
      : undefined;

  return (
    <Dialog open onClose={() => !saving && onClose()} fullWidth maxWidth="sm">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (read) void save();
          else understand();
        }}
      >
        <DialogTitle sx={{ fontSize: 18 }}>
          {connection ? `Edit ${connection.name}` : "Add a connection"}
        </DialogTitle>
        <DialogContent sx={{ display: "grid", gap: 2, pt: "8px !important" }}>
          {!read ? (
            <TextField
              label="Paste it here"
              multiline
              minRows={4}
              maxRows={14}
              autoFocus
              value={pasted}
              onChange={(e) => setPasted(e.target.value)}
              placeholder={"npx -y some-mcp-server\nhttps://mcp.example.com\n{ “mcpServers”: … }"}
              helperText="A command, a web address, or the settings from the MCP server’s instructions."
              slotProps={{ htmlInput: { spellCheck: false, style: { fontFamily: "monospace" } } }}
            />
          ) : (
            <>
              <TextField
                size="small"
                label="Name"
                required
                value={name}
                disabled={saving}
                onChange={(e) => setName(e.target.value)}
                onBlur={() => setName(cleanName(name))}
                helperText="What your agents see. Letters, numbers, - and _."
                slotProps={{ htmlInput: { maxLength: 32 } }}
              />
              <TextField
                size="small"
                label={web ? "Web address" : `What runs on ${computer}`}
                required
                multiline
                value={place}
                disabled={saving}
                onChange={(e) => setPlace(e.target.value)}
                error={!!placeholder}
                helperText={hint}
                slotProps={{
                  htmlInput: {
                    spellCheck: false,
                    style: { fontFamily: "monospace", fontSize: 13 },
                  },
                }}
              />
              <Box>
                <Typography sx={{ fontSize: 14, fontWeight: 600 }}>Keys and settings</Typography>
                <Typography sx={{ fontSize: 13, color: "text.secondary", mb: 1 }}>
                  Kept on {computer}. Karm doesn’t show them again.
                </Typography>
                {values.map((v) => (
                  <Box key={v.key} sx={{ display: "flex", gap: 1, mb: 1 }}>
                    <TextField
                      size="small"
                      value={v.name}
                      disabled={saving}
                      onChange={(e) =>
                        change(v.key, { name: e.target.value, kept: false, scheme: undefined })
                      }
                      placeholder={web ? "Authorization" : "API_KEY"}
                      sx={{ flex: 1 }}
                      slotProps={{ htmlInput: { "aria-label": "Setting name", spellCheck: false } }}
                    />
                    <TextField
                      size="small"
                      type="password"
                      value={v.value}
                      disabled={saving}
                      onChange={(e) => change(v.key, { value: e.target.value })}
                      placeholder={
                        v.kept ? "Saved" : v.scheme ? "Token" : web ? "Bearer …" : "Value"
                      }
                      sx={{ flex: 1 }}
                      slotProps={{
                        input: {
                          startAdornment: v.scheme && (
                            <InputAdornment position="start">{v.scheme}</InputAdornment>
                          ),
                        },
                        htmlInput: {
                          "aria-label": `Value of ${v.name || "the setting"}`,
                          autoComplete: "new-password",
                        },
                      }}
                    />
                    <IconButton
                      size="small"
                      disabled={saving}
                      aria-label={`Remove ${v.name || "setting"}`}
                      onClick={() => setValues((all) => all.filter((x) => x.key !== v.key))}
                    >
                      <X size={16} />
                    </IconButton>
                  </Box>
                ))}
                <Button
                  size="small"
                  color="inherit"
                  disabled={saving}
                  startIcon={<Plus size={14} />}
                  onClick={() => setValues((all) => [...all, value()])}
                >
                  Add a setting
                </Button>
              </Box>
              {(projects.length > 0 || only) && (
                <TextField
                  select
                  size="small"
                  label="Use it in"
                  value={only ?? [""]}
                  disabled={saving}
                  onChange={(e) => {
                    const picked = e.target.value as unknown as string[];
                    const some = picked.filter(Boolean);
                    setOnly(picked.at(-1) === "" || !some.length ? null : some);
                  }}
                  slotProps={{
                    select: {
                      multiple: true,
                      renderValue: (v) =>
                        (v as string[])
                          .map((p) =>
                            p
                              ? (projects.find((x) => x.id === p)?.name ?? "A deleted project")
                              : "Every conversation",
                          )
                          .join(", "),
                    },
                  }}
                >
                  <MenuItem value="">Every conversation</MenuItem>
                  {projects.map((p) => (
                    <MenuItem key={p.id} value={p.id}>
                      {p.name}
                    </MenuItem>
                  ))}
                </TextField>
              )}
              <Typography sx={{ fontSize: 13, color: "text.secondary" }}>
                {web
                  ? "What your agents send it leaves this computer. Only add ones you trust."
                  : `It runs on ${computer} as you, with access to your files. Only add ones you trust.`}
              </Typography>
            </>
          )}
          <Problem text={problem} />
        </DialogContent>
        <DialogActions>
          {read && !connection && (
            <Button
              color="inherit"
              disabled={saving}
              onClick={() => {
                setRead(false);
                setProblem(null);
              }}
              sx={{ mr: "auto" }}
            >
              Back
            </Button>
          )}
          <Button color="inherit" disabled={saving} onClick={() => onClose()}>
            Cancel
          </Button>
          <Button
            type="submit"
            variant="contained"
            disabled={
              read
                ? saving || !name.trim() || !place.trim() || missing || !!placeholder
                : !pasted.trim()
            }
          >
            {!read ? "Next" : saving ? "Saving…" : connection ? "Save" : "Add and try it"}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
