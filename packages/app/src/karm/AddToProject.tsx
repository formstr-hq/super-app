import { Divider, IconButton, Menu, MenuItem, Typography } from "@mui/material";
import { Check, FolderPlus, Plus } from "lucide-react";
import { useState } from "react";

import { useAgentStore } from "./agentStore";
import { ProjectDialog } from "./ProjectDialog";
import {
  keepConversation,
  unkeepConversation,
  type KeptConversation,
  type Project,
} from "./projects";

/** The names of the projects a conversation was added to. */
export function projectNames(projects: Project[] | null, sessionId: string): string[] {
  return (projects ?? [])
    .filter((p) => p.conversations.some((c) => c.sessionId === sessionId))
    .map((p) => p.name);
}

/** Put a conversation in a project, or take it out. Only ever done by hand. */
export function AddToProject({
  conversation,
  className,
  size = 14,
}: {
  conversation: Omit<KeptConversation, "addedAt">;
  className?: string;
  size?: number;
}) {
  const projects = useAgentStore((s) => s.projects);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [creating, setCreating] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  if (!projects) return null; // the computer's Karm is older than projects

  const attempt = async (work: Promise<unknown>) => {
    try {
      await work;
      setAnchor(null);
    } catch (e) {
      setProblem((e as Error)?.message ?? "That didn't work. Try again.");
    }
  };

  return (
    <>
      <IconButton
        className={className}
        size={size > 16 ? "medium" : "small"}
        aria-label={`Add ${conversation.title} to a project`}
        title="Add to project"
        onClick={(e) => {
          setProblem(null);
          setAnchor(e.currentTarget);
        }}
      >
        <FolderPlus size={size} />
      </IconButton>
      <Menu
        anchorEl={anchor}
        open={!!anchor}
        onClose={() => setAnchor(null)}
        slotProps={{ paper: { sx: { minWidth: 220, maxWidth: 320 } } }}
      >
        <Typography sx={{ px: 2, pt: 0.5, pb: 0.75, fontSize: 12, color: "text.secondary" }}>
          Add to project. Its agent can then use the project&apos;s board.
        </Typography>
        {projects.map((p) => {
          const added = p.conversations.some((c) => c.sessionId === conversation.sessionId);
          return (
            <MenuItem
              key={p.id}
              role="menuitemcheckbox"
              aria-checked={added}
              onClick={() =>
                void attempt(
                  added
                    ? unkeepConversation(p.id, conversation.sessionId)
                    : keepConversation(p.id, conversation),
                )
              }
              sx={{ fontSize: 14, gap: 1 }}
            >
              <Typography noWrap sx={{ flex: 1, fontSize: 14 }}>
                {p.name}
              </Typography>
              {added && <Check size={15} />}
            </MenuItem>
          );
        })}
        {projects.length > 0 && <Divider />}
        <MenuItem
          onClick={() => {
            setAnchor(null);
            setCreating(true);
          }}
          sx={{ fontSize: 14, gap: 1 }}
        >
          <Plus size={15} /> New project
        </MenuItem>
        {problem && (
          <Typography role="alert" sx={{ px: 2, py: 0.75, fontSize: 13, color: "error.main" }}>
            {problem}
          </Typography>
        )}
      </Menu>
      {creating && (
        <ProjectDialog
          onClose={() => setCreating(false)}
          onSaved={(p) => void keepConversation(p.id, conversation).catch(() => {})}
        />
      )}
    </>
  );
}
