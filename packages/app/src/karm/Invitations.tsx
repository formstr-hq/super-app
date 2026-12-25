import { signerManager } from "@formstr/core";
import { Box, Button, Typography } from "@mui/material";
import { useCallback, useEffect, useState } from "react";

import { useAuthStore } from "../stores";

import { AccountName } from "./accounts";
import type { Project } from "./projects";
import {
  acceptInvitation,
  declineInvitation,
  projectInvitations,
  type ProjectInvitation,
} from "./sharing";

/** Shared projects you've been invited to. Asks nobody to sign in until they look for one. */
export function Invitations({
  projects,
  onJoined,
}: {
  projects: Project[];
  onJoined: (projectId: string) => void;
}) {
  const pubkey = useAuthStore((s) => s.pubkey);
  const locked = useAuthStore((s) => s.locked);
  const [found, setFound] = useState<ProjectInvitation[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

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
  const look = useCallback(
    () => run(async () => setFound(await projectInvitations(projects))),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- projects change with every card
    [run, projects.length],
  );

  useEffect(() => {
    setFound(null);
    // Only if it needs no question: the sign-in dialog mustn't open by itself.
    if (pubkey && !locked && signerManager.getSignerIfAvailable()) void look();
  }, [pubkey, locked, look]);

  return (
    <Box sx={{ mb: 2 }}>
      {found?.map((i) => (
        <Box
          key={i.invitation.wrapId}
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
            <Typography sx={{ fontWeight: 600, overflowWrap: "anywhere" }}>{i.name}</Typography>
            <Typography sx={{ fontSize: 13, color: "text.secondary" }}>
              <AccountName account={{ pubkey: i.from }} /> invited you. Joining gives nobody access
              to your computer.
            </Typography>
          </Box>
          <Button
            color="inherit"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await declineInvitation(i);
                setFound((all) => all?.filter((x) => x !== i) ?? null);
              })
            }
          >
            Decline
          </Button>
          <Button
            variant="contained"
            disabled={busy}
            onClick={() => void run(async () => onJoined(await acceptInvitation(i)))}
          >
            Join
          </Button>
        </Box>
      ))}
      {!found?.length && (
        <Button size="small" color="inherit" disabled={busy} onClick={() => void look()}>
          {busy ? "Looking for invitations…" : "Check for invitations"}
        </Button>
      )}
      {found?.length === 0 && !busy && (
        <Typography component="span" sx={{ fontSize: 13, color: "text.secondary" }}>
          No invitations.
        </Typography>
      )}
      {problem && (
        <Typography role="alert" sx={{ fontSize: 14, color: "error.main" }}>
          {problem}
        </Typography>
      )}
    </Box>
  );
}
