import type { KanbanBoard } from "@formstr/kanban-team";
import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  Radio,
  RadioGroup,
  Typography,
} from "@mui/material";
import { useState } from "react";

import { useAuthStore } from "../stores";

import { deleteOrgProject, mayManage, movedTo, useOrgsStore } from "./orgs";
import { message, Problem } from "./projectParts";
import { deleteProject, type Project } from "./projects";
import { deleteSharedBoard, leaveSharedBoard, openShared } from "./sharing";

type How = "everyone" | "leave" | "here";

/** Its board, if it's shared: by itself or in an organization. */
interface Shared {
  coordinate: string;
  org?: string;
}

/** What the signed-in account can do about a project, the least it can do first. */
export function useWaysToDelete(shared: Shared | undefined, onComputer: boolean): How[] {
  const pubkey = useAuthStore((s) => s.pubkey);
  const org = useOrgsStore((s) => s.orgs.find((o) => o.id === shared?.org));
  // It changes in place; this says when.
  useOrgsStore((s) => s.version);
  const here: How[] = onComputer ? ["here"] : [];
  if (!shared || !pubkey) return here;
  if (shared.org) return org?.ready && mayManage(org) ? [...here, "everyone"] : here;
  return [...here, shared.coordinate.split(":")[1] === pubkey ? "everyone" : "leave"];
}

/**
 * Delete a project: off this computer, or its board for everyone. Someone on
 * another person's board leaves it instead.
 */
export function DeleteProject({
  name,
  project,
  shared,
  board,
  onClose,
  onDeleted,
}: {
  name: string;
  /** The project on the computer, if it's on one. */
  project?: Project;
  shared?: Shared;
  /** The board, where it's open already. */
  board?: KanbanBoard;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const ways = useWaysToDelete(shared, !!project);
  const org = useOrgsStore((s) => s.orgs.find((o) => o.id === shared?.org));
  const orgs = useOrgsStore((s) => s.orgs);
  // What's left of one that moved: the project itself isn't deleted with it.
  const moved =
    !shared?.org && shared && board?.team
      ? movedTo(orgs, shared.coordinate, board.team.firstKey)?.org.name
      : undefined;
  const [chosen, setChosen] = useState<How | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const how = chosen ?? ways[0];

  const label: Record<How, [title: string, text: string]> = {
    here: [
      "Only take it off your computer",
      !shared
        ? "The project and its board are removed from every device. Its folder, files and conversations stay."
        : org || shared.org
          ? "It stays in the organization. Its folder, files and conversations stay too."
          : "The board stays online for everyone on it, and you find it under Shared projects. Its folder, files and conversations stay too.",
    ],
    everyone: [
      "Delete it for everyone",
      `${moved ? `This deletes the old board. The project in ${moved} stays. ` : ""}Nobody can open ${moved ? "the old" : "its"} board any more, ${org ? `in ${org.name} or anywhere else` : "including you"}. This can’t be undone. People’s computers keep the copy they already have.`,
    ],
    leave: [
      "Leave it",
      "You come off the board, and need a new invitation to come back. Your cards and comments stay there for the others. You can still read the board until its owner or an admin next opens Projects in Karm.",
    ],
  };

  const go = async () => {
    setBusy(true);
    setProblem(null);
    try {
      if (how !== "here" && shared) {
        if (shared.org) await deleteOrgProject(org!, shared.coordinate.split(":")[2]);
        else {
          const open = board ?? (await openShared(project!)).board;
          await (how === "leave" ? leaveSharedBoard : deleteSharedBoard)(open);
        }
      }
      if (project) await deleteProject(project.id);
      onDeleted();
    } catch (e) {
      setProblem(message(e));
      setBusy(false);
    }
  };

  return (
    <Dialog open onClose={busy ? undefined : onClose} fullWidth maxWidth="xs">
      <DialogTitle sx={{ fontSize: 17 }}>
        {moved && how === "everyone"
          ? `Delete the old board of “${name}”?`
          : how === "leave" && ways.length === 1
            ? `Leave “${name}”?`
            : `Delete “${name}”?`}
      </DialogTitle>
      <DialogContent>
        {ways.length > 1 ? (
          <RadioGroup value={how} onChange={(_, value) => setChosen(value as How)}>
            {ways.map((way) => (
              <FormControlLabel
                key={way}
                value={way}
                disabled={busy}
                sx={{ alignItems: "flex-start", mb: 1.5 }}
                control={<Radio size="small" sx={{ mt: -0.75 }} />}
                label={
                  <>
                    <Typography sx={{ fontSize: 14, fontWeight: 600 }}>{label[way][0]}</Typography>
                    <Typography sx={{ fontSize: 13, color: "text.secondary" }}>
                      {label[way][1]}
                    </Typography>
                  </>
                }
              />
            ))}
          </RadioGroup>
        ) : (
          <Typography sx={{ fontSize: 14 }}>{label[how][1]}</Typography>
        )}
        <Problem text={problem} />
      </DialogContent>
      <DialogActions>
        <Button color="inherit" disabled={busy} onClick={onClose}>
          Keep it
        </Button>
        <Button color="error" variant="contained" disabled={busy} onClick={() => void go()}>
          {how === "leave"
            ? busy
              ? "Leaving…"
              : "Leave"
            : busy
              ? "Deleting…"
              : how === "everyone"
                ? "Delete for everyone"
                : "Delete"}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
