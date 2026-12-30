/** Pieces the project's pages are made of. */
import { NotSentError } from "@formstr/core";
import { Box, Button, InputAdornment, TextField, Typography } from "@mui/material";
import { Search } from "lucide-react";
import { useState, type ReactNode } from "react";

import { ConnectionLost } from "../ai/acp/jsonrpc";

import { Markdown } from "./Markdown";

export const message = (e: unknown) => (e as Error)?.message || "That didn't work. Try again.";

/** What relays said matters ("too large"); that they couldn't be reached is enough by itself. */
function refusal({ reasons }: NotSentError): string {
  const said = reasons.filter((r) => !/clos|connect|answer|timed out/i.test(r));
  return `Not saved. ${said.length ? `The relays refused it (${said.join("; ")}).` : "No relay could be reached."} Try again.`;
}

/** Why something you typed wasn't saved. (It's still in its box.) */
export const notSaved = (e: unknown) =>
  e instanceof ConnectionLost
    ? `Not saved. ${e.message} Try again.`
    : e instanceof NotSentError
      ? refusal(e)
      : message(e);

export function Section({
  title,
  action,
  children,
}: {
  title: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Box component="section" sx={{ mt: 3.5 }}>
      <Box sx={{ display: "flex", alignItems: "center", minHeight: 34, mb: 0.5 }}>
        <Typography component="h2" sx={{ fontWeight: 600, fontSize: 15, flex: 1 }}>
          {title}
        </Typography>
        {action}
      </Box>
      {children}
    </Box>
  );
}

export function SearchField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <TextField
      size="small"
      fullWidth
      type="search"
      placeholder={label}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      sx={{ mb: 2 }}
      slotProps={{
        htmlInput: { "aria-label": label },
        input: {
          startAdornment: (
            <InputAdornment position="start">
              <Search size={15} />
            </InputAdornment>
          ),
        },
      }}
    />
  );
}

export function Problem({ text }: { text: string | null }) {
  if (!text) return null;
  return (
    <Typography role="alert" sx={{ color: "error.main", fontSize: 14, my: 1 }}>
      {text}
    </Typography>
  );
}

/** Text shown formatted, with Edit → Save / Cancel. */
export function EditableText({
  title,
  text,
  empty,
  mono,
  tall,
  note,
  onSave,
}: {
  title: string;
  text: string;
  empty?: string;
  mono?: boolean;
  /** Shown in full rather than in a scrolling box. */
  tall?: boolean;
  note?: string;
  onSave: (text: string) => Promise<unknown>;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const stop = () => {
    setDraft(null);
    setProblem(null);
  };
  const save = async () => {
    if (draft === null) return;
    setSaving(true);
    try {
      await onSave(draft);
      stop();
    } catch (e) {
      setProblem(notSaved(e));
    } finally {
      setSaving(false);
    }
  };
  return (
    <Section
      title={title}
      action={
        draft === null ? (
          <Button size="small" onClick={() => setDraft(text)} aria-label={`Edit ${title}`}>
            Edit
          </Button>
        ) : (
          <>
            <Button size="small" color="inherit" onClick={stop}>
              Cancel
            </Button>
            <Button size="small" disabled={saving} onClick={() => void save()}>
              {saving ? "Saving…" : "Save"}
            </Button>
          </>
        )
      }
    >
      {note && (
        <Typography sx={{ fontSize: 13, color: "text.secondary", mb: 1, wordBreak: "break-all" }}>
          {note}
        </Typography>
      )}
      <Problem text={problem} />
      {draft !== null ? (
        <TextField
          fullWidth
          multiline
          autoFocus
          minRows={mono ? 10 : 3}
          maxRows={24}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          slotProps={{
            htmlInput: {
              "aria-label": title,
              style: mono ? { fontFamily: "monospace", fontSize: 13 } : undefined,
            },
          }}
        />
      ) : text.trim() ? (
        <Box sx={mono && !tall ? { maxHeight: 420, overflowY: "auto" } : undefined}>
          <Markdown text={text} />
        </Box>
      ) : (
        <Typography color="text.secondary" sx={{ fontSize: 14 }}>
          {empty}
        </Typography>
      )}
    </Section>
  );
}
