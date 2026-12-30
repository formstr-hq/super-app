import { signerManager } from "@formstr/core";
import { Box, Button, Typography } from "@mui/material";
import { useCallback, useEffect, useRef, useState } from "react";

import { useAuthStore } from "../stores";

import { AccountName } from "./accounts";
import { FolderField } from "./FolderPicker";
import { savedHomeNode } from "./homeNodeLink";
import { message, Problem } from "./projectParts";
import type { Project } from "./projects";
import {
  acceptInvitation,
  cachedSdk,
  declineInvitation,
  projectInvitations,
  teamRelays,
  type ProjectInvitation,
} from "./sharing";

const idOf = (i: ProjectInvitation) => i.invitation.wrapId;

/** Looks for shared projects you've been invited to, by itself only if that needs no sign-in. */
export function useInvitations(projects: Project[]) {
  const pubkey = useAuthStore((s) => s.pubkey);
  const locked = useAuthStore((s) => s.locked);
  const [found, setFound] = useState<ProjectInvitation[]>([]);
  const [looking, setLooking] = useState(false);
  /** The relays have answered, so nothing found means there are none. */
  const [looked, setLooked] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  // Joining changes the projects, and that mustn't start the search over.
  const here = useRef(projects);
  useEffect(() => {
    here.current = projects;
  }, [projects]);
  /** Being joined, or joined: they stay, though a search no longer finds them. */
  const kept = useRef(new Set<string>());
  const declined = useRef(new Set<string>());

  // Only the latest look counts: the account can be switched during one.
  const latest = useRef(0);
  const look = useCallback(async () => {
    const mine = ++latest.current;
    let answered = false;
    const add = (one: ProjectInvitation) => {
      if (mine !== latest.current || declined.current.has(idOf(one))) return;
      setFound((all) => (all.some((x) => idOf(x) === idOf(one)) ? all : [...all, one]));
    };
    setLooking(true);
    setLooked(false);
    setProblem(null);
    // What this device already has, until the relays have answered.
    projectInvitations(here.current, (one) => !answered && add(one), cachedSdk).catch(() => {});
    try {
      const all = await projectInvitations(here.current, add);
      answered = true;
      if (mine !== latest.current) return;
      const ids = new Set(all.map(idOf));
      setFound((shown) => shown.filter((x) => ids.has(idOf(x)) || kept.current.has(idOf(x))));
      setLooked(true);
    } catch (e) {
      if (mine === latest.current) setProblem(message(e));
    } finally {
      if (mine === latest.current) setLooking(false);
    }
  }, []);

  useEffect(() => {
    setFound([]);
    setLooking(false);
    setLooked(false);
    setProblem(null);
    kept.current.clear();
    declined.current.clear();
    // Only if it needs no question: the sign-in dialog mustn't open by itself.
    if (pubkey && !locked && signerManager.getSignerIfAvailable()) void look();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a counter, not an element
    return () => void latest.current++;
  }, [pubkey, locked, look]);

  return {
    signedIn: !!pubkey,
    found,
    looking,
    looked,
    problem,
    check: () => {
      teamRelays.wake();
      void look();
    },
    onJoining: (i: ProjectInvitation) => void kept.current.add(idOf(i)),
    onDeclined: (i: ProjectInvitation) => {
      declined.current.add(idOf(i));
      setFound((all) => all.filter((x) => idOf(x) !== idOf(i)));
    },
  };
}

export function InvitationRows({
  invitations: { found, onJoining, onDeclined },
  onOpen,
}: {
  invitations: ReturnType<typeof useInvitations>;
  onOpen: (projectId: string) => void;
}) {
  return found.map((i) => (
    <InvitationRow
      key={idOf(i)}
      invitation={i}
      onJoining={() => onJoining(i)}
      onDeclined={() => onDeclined(i)}
      onOpen={onOpen}
    />
  ));
}

/** Shared projects you've been invited to, and looking for them. */
export function Invitations({
  projects,
  onOpen,
}: {
  projects: Project[];
  onOpen: (projectId: string) => void;
}) {
  const invitations = useInvitations(projects);
  const { found, looking, looked, problem, check } = invitations;
  return (
    <Box sx={{ mb: 2 }}>
      <InvitationRows invitations={invitations} onOpen={onOpen} />
      {looking ? (
        <Typography role="status" sx={{ fontSize: 13, color: "text.secondary" }}>
          Looking for invitations…
        </Typography>
      ) : (
        <Button size="small" color="inherit" onClick={check}>
          Check for invitations
        </Button>
      )}
      {looked && found.length === 0 && (
        <Typography component="span" sx={{ fontSize: 13, color: "text.secondary" }}>
          No invitations.
        </Typography>
      )}
      <Problem text={problem} />
    </Box>
  );
}

/** One invitation. Each is joined by itself, so nobody waits for another. */
function InvitationRow({
  invitation,
  onJoining,
  onDeclined,
  onOpen,
}: {
  invitation: ProjectInvitation;
  onJoining: () => void;
  onDeclined: () => void;
  onOpen: (projectId: string) => void;
}) {
  const [folder, setFolder] = useState("");
  const [busy, setBusy] = useState<"joining" | "declining" | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [joined, setJoined] = useState<string | null>(null);
  const computer = savedHomeNode()?.name ?? "your computer";

  const run = async (what: "joining" | "declining", work: () => Promise<void>) => {
    setBusy(what);
    setProblem(null);
    try {
      await work();
    } catch (e) {
      setProblem(message(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Box
      sx={{
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        gap: 1,
        p: 1.5,
        mb: 1,
        border: 1,
        borderColor: "divider",
        borderRadius: 2,
      }}
    >
      <Box sx={{ flex: "1 1 200px", minWidth: 0 }}>
        <Typography sx={{ fontWeight: 600, overflowWrap: "anywhere" }}>
          {invitation.name}
        </Typography>
        <Typography
          role={joined ? "status" : undefined}
          sx={{ fontSize: 13, color: "text.secondary" }}
        >
          {joined ? (
            "Joined. It’s in your projects now."
          ) : (
            <>
              <AccountName account={{ pubkey: invitation.from }} /> invited you. Joining gives
              nobody access to your computer.
            </>
          )}
        </Typography>
        <Problem text={problem} />
      </Box>
      {joined ? (
        <Button variant="outlined" onClick={() => onOpen(joined)}>
          Open
        </Button>
      ) : (
        <>
          <FolderField
            label="Project folder (optional)"
            placeholder="~/Documents/project"
            value={folder}
            disabled={!!busy}
            onChange={setFolder}
            helperText={`On ${computer}. Leave empty to use its work folder. You can change it later.`}
            sx={{ flex: "1 1 220px" }}
          />
          <Button
            color="inherit"
            disabled={!!busy}
            onClick={() =>
              void run("declining", async () => {
                await declineInvitation(invitation);
                onDeclined();
              })
            }
          >
            Decline
          </Button>
          <Button
            variant="contained"
            disabled={!!busy}
            onClick={() =>
              void run("joining", async () => {
                onJoining();
                setJoined(await acceptInvitation(invitation, folder));
              })
            }
          >
            {busy === "joining" ? "Joining…" : "Join"}
          </Button>
        </>
      )}
    </Box>
  );
}
