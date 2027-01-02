import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  MenuItem,
  TextField,
  Typography,
} from "@mui/material";
import { useState } from "react";

import { formatNpub } from "../lib/npub";

import { AccountName, AccountsShown, useAccountName, useComputerAccounts } from "./accounts";
import { useAgentStore } from "./agentStore";
import { FolderField } from "./FolderPicker";
import { notSaved } from "./projectParts";
import { saveProject, type Project } from "./projects";

/** A name worth recording: not the short key shown when there isn't one. */
const nameToKeep = (pubkey: string, name: string) =>
  name === formatNpub(pubkey) ? undefined : name;

/** Create a project, or change its name, goal, folder, context file, where docs are kept and agents work, and your account in it. */
export function ProjectDialog({
  project,
  onClose,
  onSaved,
}: {
  /** The project to change; none to create one. */
  project?: Project;
  onClose: () => void;
  onSaved?: (project: Project) => void;
}) {
  const [name, setName] = useState(project?.name ?? "");
  const [goal, setGoal] = useState(project?.goal ?? "");
  const [folder, setFolder] = useState(project?.folderLabel ?? project?.folder ?? "");
  const [context, setContext] = useState(project?.context ?? "");
  const [docs, setDocs] = useState<"computer" | "pages">(project?.docs ?? "computer");
  // Projects from before this was a choice stay as they were.
  const [copies, setCopies] = useState(project ? !!project.copies : true);
  const [account, setAccount] = useState(project?.account?.pubkey ?? "");
  const accounts = useComputerAccounts();
  const kept = project?.account?.pubkey === account ? project?.account : undefined;
  const accountName = useAccountName(account ? (kept ?? { pubkey: account }) : undefined);
  const choices = [...new Set([...(accounts ?? []), ...(account ? [account] : [])])].map(
    (pubkey) => (pubkey === kept?.pubkey ? kept : { pubkey }),
  );
  const removed = !!account && !!accounts && !accounts.includes(account);
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const connected = useAgentStore((s) => s.status === "ready" || s.status === "working");

  const save = async () => {
    setSaving(true);
    setProblem(null);
    try {
      const saved = await saveProject({
        id: project?.id,
        name,
        goal,
        folder,
        context: folder.trim() ? context : "",
        docs,
        copies,
        // Left out unless it can be chosen here, so an older Karm isn't confused.
        ...(accounts && {
          account: account ? { pubkey: account, name: nameToKeep(account, accountName) } : null,
        }),
      });
      onClose();
      onSaved?.(saved);
    } catch (e) {
      setProblem(notSaved(e));
      setSaving(false);
    }
  };

  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="xs">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <DialogTitle sx={{ fontSize: 18 }}>{project ? "Edit project" : "New project"}</DialogTitle>
        <DialogContent sx={{ display: "grid", gap: 2, pt: "8px !important" }}>
          <TextField
            label="Name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            autoFocus
            required
          />
          <TextField
            label="What does done look like? (optional)"
            value={goal}
            onChange={(e) => setGoal(e.target.value)}
            multiline
            maxRows={4}
          />
          <FolderField
            label="Project folder (optional)"
            placeholder="~/Documents/launch"
            value={folder}
            onChange={setFolder}
            helperText="The folder on your computer where agents work on this project."
          />
          {folder.trim() && (
            <TextField
              label="Context file in that folder (optional)"
              placeholder="CONTEXT.md"
              helperText="Agents read this first when you start work from the project."
              value={context}
              onChange={(e) => setContext(e.target.value)}
            />
          )}
          {folder.trim() && (
            <TextField
              select
              label="Where agents work on cards"
              value={copies ? "copies" : "folder"}
              onChange={(e) => setCopies(e.target.value === "copies")}
              helperText={
                copies
                  ? "Several agents can work at once. What each one does is on a git branch of its own, for you to merge. Only in git repositories; elsewhere they work in the project's folder."
                  : "Agents working at the same time can overwrite each other's changes."
              }
            >
              <MenuItem value="copies">Each card in its own copy of the code</MenuItem>
              <MenuItem value="folder">All in the project's folder</MenuItem>
            </TextField>
          )}
          <TextField
            select
            label="Where docs are kept"
            value={docs}
            onChange={(e) => setDocs(e.target.value as "computer" | "pages")}
            helperText={
              docs === "pages"
                ? "Agents can publish what they write as encrypted pages. Anyone with a page's link can read it, and a link can't be taken back."
                : "Docs stay in the project's folder."
            }
          >
            <MenuItem value="computer">This computer</MenuItem>
            <MenuItem value="pages">Formstr Pages</MenuItem>
          </TextField>
          {accounts && (accounts.length > 0 || account) && (
            <TextField
              select
              label="Your account in this project"
              disabled={!!project?.shared}
              value={account}
              onChange={(e) => setAccount(e.target.value)}
              slotProps={{ select: { displayEmpty: true }, inputLabel: { shrink: true } }}
              helperText={
                project?.shared
                  ? "This project is shared, so your account in it can't be changed."
                  : removed
                    ? "This account was removed from the computer, so work here isn't recorded as it. Choose another, or add it again under Devices."
                    : account
                      ? "Cards, comments and agents' work from this computer are recorded as this account, whichever one you're signed in with."
                      : "Only needed for projects you share. Accounts are added under Devices on the computer."
              }
            >
              <MenuItem value="">None</MenuItem>
              {choices.map((a) => (
                <MenuItem key={a.pubkey} value={a.pubkey}>
                  <AccountsShown.Provider value={choices}>
                    <AccountName account={a} />
                  </AccountsShown.Provider>
                </MenuItem>
              ))}
            </TextField>
          )}
          {problem && (
            <Typography role="alert" sx={{ color: "error.main", fontSize: 14 }}>
              {problem}
            </Typography>
          )}
        </DialogContent>
        <DialogActions>
          <Button color="inherit" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="contained" disabled={!name.trim() || saving || !connected}>
            {project ? "Save" : "Create project"}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
