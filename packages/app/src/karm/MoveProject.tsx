import {
  Box,
  Button,
  Checkbox,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  LinearProgress,
  MenuItem,
  TextField,
  Typography,
} from "@mui/material";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";

import { useAuthStore } from "../stores";

import { AccountName, AccountsShown } from "./accounts";
import { karmRequest } from "./agentStore";
import {
  chooseOrg,
  followProject,
  inviteTo,
  mayManage,
  movedTo,
  moveProject,
  useOrgsStore,
  type Moved,
} from "./orgs";
import { message, Problem } from "./projectParts";
import type { Project } from "./projects";
import { openShared, peopleOn } from "./sharing";

/** The organizations a project can be moved into by the signed-in account. */
export function useMoveTargets(project: Project | undefined) {
  const pubkey = useAuthStore((s) => s.pubkey);
  const orgs = useOrgsStore((s) => s.orgs);
  // They change in place; this says when.
  useOrgsStore((s) => s.version);
  const shared = project?.shared;
  const moved = useMoved(shared?.org ? undefined : shared?.coordinate, undefined, project?.id);
  // From another device. This computer can go along, in the note about it.
  if (moved) return [];
  if (!project || !pubkey || project.shared?.org || project.shared?.removed) return [];
  if (project.account && project.account.pubkey !== pubkey) return [];
  // Everyone's board is only its owner's to move.
  if (project.shared && project.shared.coordinate.split(":")[1] !== pubkey) return [];
  return orgs.filter((o) => o.ready && mayManage(o));
}

/** Move a project into an organization, and invite who was on it. */
export function MoveProject({ project, onClose }: { project: Project; onClose: () => void }) {
  const [targets] = useState(useMoveTargets(project));
  const [chosen, setChosen] = useState(targets[0]?.id ?? "");
  const [people, setPeople] = useState<string[] | null>(project.shared ? null : []);
  const [invite, setInvite] = useState<string[]>([]);
  const [step, setStep] = useState<{ text: string; done?: number; total?: number } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [notInvited, setNotInvited] = useState<string[]>([]);
  const [shared] = useState(!!project.shared);

  useEffect(() => {
    if (!shared) return;
    let current = true;
    openShared(project).then(
      ({ board, me }) =>
        current &&
        setPeople(
          peopleOn(board)
            .map((p) => p.pubkey)
            .filter((p) => p !== me),
        ),
      (e) => current && setProblem(message(e)),
    );
    return () => {
      current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the project changes with every card
  }, [project.id, shared]);

  const org = targets.find((o) => o.id === chosen);
  if (!org) return null;
  const inside = new Set(org.members().map((m) => m.pubkey));
  const outside = (people ?? []).filter((p) => !inside.has(p));

  const move = async () => {
    setProblem(null);
    setStep({ text: "Starting…" });
    try {
      await moveProject(project, org, (text, progress) => setStep({ text, ...progress }));
      const failed: string[] = [];
      for (const person of invite.filter((p) => outside.includes(p))) {
        setStep({ text: "Inviting…" });
        await inviteTo(org, person).catch(() => failed.push(person));
      }
      chooseOrg(org.id);
      if (failed.length) setNotInvited(failed);
      else onClose();
    } catch (e) {
      setProblem(`${message(e)} You can try again: it goes on where it stopped.`);
    } finally {
      setStep(null);
    }
  };

  if (notInvited.length)
    return (
      <Dialog open onClose={onClose} fullWidth maxWidth="xs">
        <DialogTitle sx={{ fontSize: 18 }}>Moved to {org.name}</DialogTitle>
        <DialogContent>
          <Typography>These people couldn’t be invited. Invite them under People:</Typography>
          {notInvited.map((p) => (
            <Typography key={p} sx={{ mt: 1, fontWeight: 600 }}>
              <AccountName account={{ pubkey: p }} />
            </Typography>
          ))}
        </DialogContent>
        <DialogActions>
          <Button onClick={onClose}>Close</Button>
        </DialogActions>
      </Dialog>
    );

  return (
    <Dialog open onClose={step ? undefined : onClose} fullWidth maxWidth="xs">
      <DialogTitle sx={{ fontSize: 18 }}>
        {targets.length > 1 ? "Move to an organization" : `Move to ${org.name}?`}
      </DialogTitle>
      <DialogContent>
        {targets.length > 1 && (
          <TextField
            select
            fullWidth
            size="small"
            label="Organization"
            value={chosen}
            disabled={!!step}
            onChange={(e) => setChosen(e.target.value)}
            sx={{ mt: 1, mb: 2 }}
          >
            {targets.map((o) => (
              <MenuItem key={o.id} value={o.id}>
                {o.name}
              </MenuItem>
            ))}
          </TextField>
        )}
        <Typography>
          Everyone in {org.name} will see this project’s cards and comments, and can change its
          cards. Its folder, files and conversations stay on your computer. It can’t be moved back
          yet.{" "}
          {shared &&
            "It starts a new chat there. Messages so far stay readable for those who were on it."}
        </Typography>
        {shared && !people && !problem && (
          <CircularProgress size={22} aria-label="Loading people" sx={{ mt: 2 }} />
        )}
        {outside.length > 0 && (
          <Box sx={{ mt: 2 }}>
            <Typography sx={{ fontWeight: 600 }}>Not in {org.name} yet</Typography>
            <Typography sx={{ fontSize: 13, color: "text.secondary", mb: 0.5 }}>
              Choose who to invite. They’ll see every project in {org.name}, not only this one.
              Anyone you don’t invite keeps the old board as it is now, and sees nothing new.
            </Typography>
            <AccountsShown.Provider value={outside.map((pubkey) => ({ pubkey }))}>
              {outside.map((p) => (
                <FormControlLabel
                  key={p}
                  sx={{ display: "flex" }}
                  control={
                    <Checkbox
                      size="small"
                      checked={invite.includes(p)}
                      disabled={!!step}
                      onChange={(_, on) =>
                        setInvite((all) => (on ? [...all, p] : all.filter((x) => x !== p)))
                      }
                    />
                  }
                  label={
                    <>
                      <AccountName account={{ pubkey: p }} />
                      {org.roster.banned.has(p) && " (was removed before)"}
                    </>
                  }
                />
              ))}
            </AccountsShown.Provider>
          </Box>
        )}
        {step && (
          <Box sx={{ mt: 2 }}>
            <LinearProgress
              aria-label="Moving"
              {...(step.total
                ? { variant: "determinate", value: (100 * step.done!) / step.total }
                : {})}
            />
            <Typography role="status" sx={{ mt: 1, fontSize: 14 }}>
              {step.text}
            </Typography>
            <Typography sx={{ fontSize: 13, color: "text.secondary" }}>
              Keep Karm open until it’s done.
            </Typography>
          </Box>
        )}
        <Problem text={problem} />
      </DialogContent>
      <DialogActions>
        <Button color="inherit" disabled={!!step} onClick={onClose}>
          Cancel
        </Button>
        <Button
          variant="contained"
          disabled={!!step || (shared && !people)}
          onClick={() => void move()}
        >
          {step ? "Moving…" : "Move project"}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

/** Where a shared project went. Its key isn't known for one on the computer: that's asked for it. */
function useMoved(
  coordinate: string | undefined,
  firstKey: string | undefined,
  id: string | undefined,
): Moved | undefined {
  const orgs = useOrgsStore((s) => s.orgs);
  useOrgsStore((s) => s.version);
  const [asked, setAsked] = useState<{ coordinate: string; key?: string }>();
  const any = orgs.length > 0;
  useEffect(() => {
    if (firstKey || !coordinate || !id || !any) return;
    let current = true;
    karmRequest<{ key?: string }>("share/info", { projectId: id }).then(
      (info) => current && setAsked({ coordinate, key: info.key }),
      () => {
        /* it's asked again the next time this is opened */
      },
    );
    return () => {
      current = false;
    };
  }, [coordinate, firstKey, id, any]);
  const key = firstKey ?? (asked?.coordinate === coordinate ? asked?.key : undefined);
  return coordinate && key ? movedTo(orgs, coordinate, key) : undefined;
}

/** Its owner moved this shared project into an organization we're in. */
export function MovedNote({
  coordinate,
  firstKey,
  project,
}: {
  coordinate: string;
  /** Not known on a project on the computer: that's asked for it. */
  firstKey?: string;
  /** The project on the computer, if it's on one. */
  project?: Project;
}) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const navigate = useNavigate();
  const moved = useMoved(coordinate, firstKey, project?.id);
  if (!moved) return null;
  const go = async () => {
    if (!project) return navigate(`/projects/org/${moved.org.id}/${moved.id}`);
    setBusy(true);
    setProblem(null);
    try {
      await followProject(project, moved);
      chooseOrg(moved.org.id);
    } catch (e) {
      setProblem(message(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Box role="note" sx={{ my: 1.5, p: 1.5, border: 1, borderColor: "divider", borderRadius: 2 }}>
      <Typography sx={{ fontWeight: 600, fontSize: 14 }}>
        This project is in {moved.org.name} now
      </Typography>
      <Typography sx={{ fontSize: 13, color: "text.secondary", mt: 0.25, mb: 1 }}>
        {project
          ? "This is the old board: people there don’t see what changes here. Switch to go on there. Cards only you have here go along, and everyone in the organization sees them."
          : "This is the old board: people there don’t see what changes here."}
      </Typography>
      <Button size="small" variant="contained" disabled={busy} onClick={() => void go()}>
        {busy ? "Switching…" : project ? `Switch to ${moved.org.name}` : "Open it there"}
      </Button>
      <Problem text={problem} />
    </Box>
  );
}
