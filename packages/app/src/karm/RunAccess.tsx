import { Box, Button, Dialog, TextField, Typography } from "@mui/material";
import { useCallback, useEffect, useState } from "react";

import { formatNpub, npubToHex } from "../lib/npub";
import { useProfileName } from "../lib/profileCache";

import type { Account } from "./accounts";
import { ago } from "./ConversationList";
import { adminApiRaw } from "./desktopNode";

interface Access {
  ok: boolean;
  error?: string;
  people?: { npub: string; pubkey: string; name?: string; addedAt: string }[];
  runs?: {
    id: string;
    by: Account;
    project: string;
    card: string;
    agent: string;
    model?: string;
    startedAt: string;
    end?: string;
  }[];
  /** The list can't be read, so nobody is allowed. */
  problem?: string;
}

const small = { fontSize: 13, color: "text.secondary" } as const;

/** On the computer: the people whose requests to run an agent here are followed. */
export function RunAccess() {
  const [access, setAccess] = useState<Access | null>(null);
  const [adding, setAdding] = useState(false);
  const [showRuns, setShowRuns] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const refresh = useCallback(async () => {
    const now = await adminApiRaw<Access>("/api/run-access").catch(() => null);
    if (now?.people) setAccess(now);
  }, []);
  useEffect(() => {
    void refresh();
    const t = setInterval(() => void refresh(), 5000);
    return () => clearInterval(t);
  }, [refresh]);
  // An older home node doesn't have this.
  if (!access?.people) return null;

  const change = async (what: "allow" | "remove", body: { npub: string; name?: string }) => {
    const done = await adminApiRaw<Access>(`/api/run-access/${what}`, body).catch(
      (): Access => ({ ok: false }),
    );
    setProblem(done.ok ? null : (done.error ?? "That didn’t work. Try again."));
    await refresh();
  };

  return (
    <Box component="section" aria-label="People who can run agents here">
      <Box sx={{ display: "flex", alignItems: "center", mt: 4, mb: 0.5 }}>
        <Typography sx={{ fontWeight: 600, flex: 1 }}>People who can run agents here</Typography>
        <Button size="small" disabled={!!access.problem} onClick={() => setAdding(true)}>
          Allow someone
        </Button>
      </Box>
      <Typography sx={small}>
        {access.people.length
          ? "They can give cards from projects you share to agents on this computer."
          : "Nobody. Sharing a project doesn’t let anyone use this computer."}
      </Typography>
      {(access.problem ?? problem) && (
        <Typography role="alert" sx={{ fontSize: 14, color: "error.main", mt: 1 }}>
          {access.problem ?? problem}
        </Typography>
      )}
      {access.people.map((p) => (
        <Box
          key={p.npub}
          sx={{
            display: "flex",
            alignItems: "center",
            py: 1.25,
            borderBottom: 1,
            borderColor: "divider",
          }}
        >
          <Box sx={{ flex: 1, minWidth: 0 }}>
            <Typography>{p.name ?? formatNpub(p.pubkey)}</Typography>
            <Typography variant="caption" color="text.secondary">
              {formatNpub(p.pubkey)} · allowed {new Date(p.addedAt).toLocaleDateString()}
            </Typography>
          </Box>
          <Button
            size="small"
            color="inherit"
            onClick={() => void change("remove", { npub: p.npub })}
          >
            Remove and stop their work
          </Button>
        </Box>
      ))}
      {!!access.runs?.length && (
        <Button size="small" sx={{ mt: 1 }} onClick={() => setShowRuns((v) => !v)}>
          {showRuns ? "Hide what they ran" : `What they ran (${access.runs.length})`}
        </Button>
      )}
      {showRuns &&
        access.runs?.map((r) => (
          <Box key={r.id} sx={{ py: 1, borderBottom: 1, borderColor: "divider" }}>
            <Typography sx={{ fontSize: 14.5, overflowWrap: "anywhere" }}>
              {r.card} · {r.project}
            </Typography>
            <Typography sx={small}>
              {r.by.name ?? formatNpub(r.by.pubkey)} with {r.agent}
              {r.model && ` (${r.model})`} · {ago(r.startedAt)} · {r.end ?? "Working now"}
            </Typography>
          </Box>
        ))}
      {adding && (
        <AllowDialog
          onAllow={(npub, name) => change("allow", { npub, name })}
          onClose={() => setAdding(false)}
        />
      )}
    </Box>
  );
}

function AllowDialog({
  onAllow,
  onClose,
}: {
  onAllow: (npub: string, name?: string) => Promise<void>;
  onClose: () => void;
}) {
  const [who, setWho] = useState("");
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const pubkey = npubToHex(who);
  const key = pubkey ? formatNpub(pubkey) : "";
  const profile = useProfileName(pubkey).trim();
  const name = profile && profile !== key ? profile : undefined;
  // Without a name, the end of their key: that also makes you look at it.
  const toType = name ?? key.slice(-6);
  const same = !!pubkey && typed.trim().toLowerCase() === toType.toLowerCase();
  return (
    <Dialog
      open
      onClose={() => !busy && onClose()}
      aria-label="Allow someone to run agents here"
      PaperProps={{ sx: { borderRadius: 3, p: 3, maxWidth: 480 } }}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!same) return;
          setBusy(true);
          void onAllow(who.trim(), name).then(onClose);
        }}
      >
        <TextField
          size="small"
          fullWidth
          autoFocus
          label="Their npub"
          placeholder="npub1…"
          value={who}
          onChange={(e) => {
            setWho(e.target.value);
            setTyped("");
          }}
          error={!!who.trim() && !pubkey}
          helperText={
            who.trim() && !pubkey ? "That isn’t an npub." : "They find it in their profile."
          }
        />
        {pubkey && (
          <>
            <Typography sx={{ fontWeight: 600, mt: 2 }}>
              {name ?? key} will be able to run anything on this computer.
            </Typography>
            {name && <Typography sx={small}>{key}</Typography>}
            <Typography sx={{ mt: 1, fontSize: 14.5 }}>
              They can get your AI agents to run commands, and read, change or delete any file you
              can, including passwords and keys saved here. It uses your AI account. Karm can’t
              limit this to one project, and removing their access later won’t undo what they’ve
              done. Only do this for someone you’d hand your unlocked computer to.
            </Typography>
            <Typography sx={{ mt: 1, fontSize: 14.5 }}>
              Your agent starts on the cards they give it without you reading them first, so anyone
              who can write on those cards could influence what it does here.
            </Typography>
            <TextField
              size="small"
              fullWidth
              sx={{ mt: 2 }}
              label={`Type ${toType} to confirm`}
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              autoComplete="off"
            />
          </>
        )}
        <Box sx={{ display: "flex", gap: 1, mt: 2.5 }}>
          <Button variant="outlined" color="inherit" sx={{ flex: 1 }} onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            variant="contained"
            color="error"
            sx={{ flex: 1.4 }}
            disabled={!same || busy}
          >
            Let them run agents here
          </Button>
        </Box>
      </form>
    </Dialog>
  );
}
