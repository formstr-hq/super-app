import type { KanbanBoard } from "@formstr/kanban-team";
import {
  Box,
  Button,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  MenuItem,
  TextField,
  Typography,
} from "@mui/material";
import { useCallback, useEffect, useState } from "react";

import { formatNpub, npubToHex } from "../lib/npub";

import { AccountName, AccountsShown } from "./accounts";
import type { Project } from "./projects";
import {
  changePeople,
  leaveProject,
  mayRemove,
  openShared,
  peopleOn,
  sendingText,
  shareProject,
  type Person,
  type Role,
} from "./sharing";

const ROLE: Record<Role, string> = { owner: "Owner", admin: "Admin", participant: "Member" };

/** Share a project, and see and change who is on it. */
export function PeopleDialog({
  project,
  onClose,
  onMessage,
}: {
  project: Project;
  onClose: () => void;
  /** Open a private chat with them. */
  onMessage?: (pubkey: string) => void;
}) {
  const [board, setBoard] = useState<KanbanBoard | null>(null);
  const [me, setMe] = useState("");
  const [busy, setBusy] = useState(!!project.shared);
  const [problem, setProblem] = useState<string | null>(null);
  const [who, setWho] = useState("");
  const [role, setRole] = useState<"admin" | "participant">("participant");
  const [removing, setRemoving] = useState<Person | null>(null);

  const run = useCallback(async (work: () => Promise<void>) => {
    setBusy(true);
    setProblem(null);
    try {
      await work();
    } catch (e) {
      setProblem((e as Error).message);
    } finally {
      setBusy(false);
    }
  }, []);
  const load = useCallback(
    () =>
      run(async () => {
        const opened = await openShared(project);
        setBoard(opened.board);
        setMe(opened.me);
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the project changes with every card
    [project.id, run],
  );
  const isShared = !!project.shared;
  useEffect(() => {
    if (isShared) void load();
  }, [isShared, load]);

  const people = board ? peopleOn(board) : [];
  const mine = people.find((p) => p.pubkey === me)?.role;
  const manages = mine === "owner" || mine === "admin";
  const accounts = people.map((p) => ({ pubkey: p.pubkey }));
  const invitee = npubToHex(who);
  const already = !!invitee && people.some((p) => p.pubkey === invitee);

  const change = (what: Parameters<typeof changePeople>[2], then?: () => void) =>
    run(async () => {
      setBoard(await changePeople(project, board!, what));
      then?.();
    });

  if (removing) {
    const leaving = removing.pubkey === me;
    return (
      <Dialog open onClose={() => setRemoving(null)} fullWidth maxWidth="xs">
        <DialogTitle sx={{ fontSize: 18 }}>
          {leaving ? (
            "Leave this project?"
          ) : (
            <>
              Remove <AccountName account={{ pubkey: removing.pubkey }} />?
            </>
          )}
        </DialogTitle>
        <DialogContent>
          <Typography>
            {leaving
              ? "You stop getting changes, and need a new invitation to come back. The cards stay on this computer as they are now."
              : "They can’t change anything or read new cards from now on. They can still read what was on the board until now, and keep what they’ve copied. Their cards and comments stay."}
          </Typography>
          <Problem text={problem} />
        </DialogContent>
        <DialogActions>
          <Button color="inherit" onClick={() => setRemoving(null)}>
            Cancel
          </Button>
          <Button
            color="error"
            disabled={busy}
            onClick={() =>
              leaving
                ? void run(async () => {
                    await leaveProject(project, board!);
                    onClose();
                  })
                : void change({ remove: [removing.pubkey] }, () => setRemoving(null))
            }
          >
            {busy ? "Working…" : leaving ? "Leave" : "Remove"}
          </Button>
        </DialogActions>
      </Dialog>
    );
  }

  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="sm">
      <DialogTitle sx={{ fontSize: 18 }}>
        {isShared ? "People on this project" : `Share “${project.name}”`}
      </DialogTitle>
      <DialogContent>
        {!isShared && (
          <>
            <Typography sx={{ mb: 1 }}>
              The board moves to an encrypted copy online, so the people you invite can see and
              change its cards, even while your computer is off.
            </Typography>
            <Typography sx={{ mb: 1 }}>
              Being on the project gives nobody access to your computer. Your files, docs and
              conversations stay on it.
            </Typography>
            <Typography color="text.secondary" sx={{ fontSize: 14 }}>
              Sharing is experimental.
            </Typography>
          </>
        )}
        {project.shared?.progress && (
          <Typography role="status" sx={{ mb: 1, fontSize: 14, color: "text.secondary" }}>
            {sendingText(project.shared)}. You can close this, and invite people already: they see
            cards as they arrive.
          </Typography>
        )}
        {isShared && !board && busy && <CircularProgress size={22} aria-label="Loading people" />}
        <AccountsShown.Provider value={accounts}>
          {people.map((p) => (
            <Box
              key={p.pubkey}
              sx={{
                display: "flex",
                alignItems: "center",
                gap: 1,
                py: 1,
                borderBottom: 1,
                borderColor: "divider",
              }}
            >
              <Box sx={{ flex: 1, minWidth: 0 }}>
                <Typography noWrap sx={{ fontWeight: 600 }}>
                  <AccountName account={{ pubkey: p.pubkey }} />
                  {p.pubkey === me && " (you)"}
                </Typography>
                <Typography noWrap sx={{ fontSize: 13, color: "text.secondary" }}>
                  {ROLE[p.role]}
                  {p.computers.length > 0
                    ? ` · ${p.computers.join(", ")}`
                    : p.pubkey !== me && " · hasn’t joined yet"}
                </Typography>
              </Box>
              {onMessage && p.pubkey !== me && (
                <Button size="small" color="inherit" onClick={() => onMessage(p.pubkey)}>
                  Message
                </Button>
              )}
              {mine === "owner" && p.role !== "owner" && (
                <Button
                  size="small"
                  color="inherit"
                  disabled={busy}
                  onClick={() =>
                    void change({
                      add: [
                        { pubkey: p.pubkey, role: p.role === "admin" ? "participant" : "admin" },
                      ],
                    })
                  }
                >
                  {p.role === "admin" ? "Make member" : "Make admin"}
                </Button>
              )}
              {p.pubkey === me
                ? p.role !== "owner" && (
                    <Button
                      size="small"
                      color="inherit"
                      disabled={busy}
                      onClick={() => setRemoving(p)}
                    >
                      Leave
                    </Button>
                  )
                : mayRemove(mine, p) && (
                    <Button
                      size="small"
                      color="inherit"
                      disabled={busy}
                      onClick={() => setRemoving(p)}
                    >
                      Remove
                    </Button>
                  )}
            </Box>
          ))}
        </AccountsShown.Provider>
        {manages && (
          <Box
            component="form"
            sx={{ display: "flex", flexWrap: "wrap", alignItems: "flex-start", gap: 1, mt: 2 }}
            onSubmit={(e) => {
              e.preventDefault();
              if (invitee && !already)
                void change({ add: [{ pubkey: invitee, role }] }, () => setWho(""));
            }}
          >
            <TextField
              size="small"
              label="Invite by npub"
              placeholder="npub1…"
              value={who}
              onChange={(e) => setWho(e.target.value)}
              error={!!who.trim() && (!invitee || already)}
              helperText={
                !who.trim()
                  ? "They find it in their profile, and see the invitation under Projects in Karm."
                  : already
                    ? "They’re already on this project."
                    : invitee
                      ? formatNpub(invitee)
                      : "That isn’t an npub."
              }
              sx={{ flex: "1 1 220px" }}
            />
            {mine === "owner" && (
              <TextField
                select
                size="small"
                label="As"
                value={role}
                onChange={(e) => setRole(e.target.value as "admin" | "participant")}
                sx={{ width: 120 }}
              >
                <MenuItem value="participant">Member</MenuItem>
                <MenuItem value="admin">Admin</MenuItem>
              </TextField>
            )}
            <Button type="submit" variant="contained" disabled={!invitee || already || busy}>
              Invite
            </Button>
          </Box>
        )}
        {manages && (
          <Typography sx={{ mt: 1.5, fontSize: 13, color: "text.secondary" }}>
            Everyone sees all cards and can change them. Admins can also invite people, and remove
            anyone but the owner.
          </Typography>
        )}
        <Problem text={problem} />
      </DialogContent>
      <DialogActions>
        {isShared && !board && !busy && <Button onClick={() => void load()}>Try again</Button>}
        <Button color="inherit" onClick={onClose}>
          Close
        </Button>
        {!isShared && (
          <Button
            variant="contained"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                const shared = await shareProject(project);
                setBoard(shared);
                setMe(shared.pubkey);
              })
            }
          >
            {busy ? "Sharing…" : "Share project"}
          </Button>
        )}
      </DialogActions>
    </Dialog>
  );
}

function Problem({ text }: { text: string | null }) {
  return text ? (
    <Typography role="alert" sx={{ mt: 1.5, fontSize: 14, color: "error.main" }}>
      {text}
    </Typography>
  ) : null;
}
