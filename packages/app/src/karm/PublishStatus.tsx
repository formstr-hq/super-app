import type { KanbanBoard } from "@formstr/kanban-team";
import { Box, ButtonBase, Popover, Typography } from "@mui/material";
import { CloudAlert, CloudCheck, CloudUpload } from "lucide-react";
import { createContext, useContext, useState, type SyntheticEvent } from "react";

import type { ProjectCard, Unpublished } from "./boards";
import { RelayCopies } from "./RelayCopies";

/** On a shared board: which cards others can see already. Not there on a board of your own. */
export interface Publishing {
  /** Undefined while it isn't known. */
  stateOf: (cardId: string) => Unpublished | { state: "sent" } | undefined;
  openBoard: () => Promise<KanbanBoard>;
  /** Asked to look again: also have the computer send what it still has. */
  onAgain?: () => void;
}
export const PublishingContext = createContext<Publishing | null>(null);

const LOOKS = {
  sent: { Icon: CloudCheck, label: "Published", color: "text.secondary" },
  waiting: { Icon: CloudUpload, label: "Not published yet", color: "warning.main" },
  failed: { Icon: CloudAlert, label: "Couldn’t be published", color: "error.main" },
};
const TEXT = {
  sent: "At least one relay has this card as you see it.",
  waiting: "The latest changes to this card aren’t on any relay yet, so others can’t see them.",
  failed: "Karm keeps trying.",
};

/** Is it on the relays? Which ones is asked when it's clicked. */
export function PublishStatus({ card }: { card: ProjectCard }) {
  const publishing = useContext(PublishingContext);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const status = publishing?.stateOf(card.id);
  if (!publishing || !status) return null;
  const { Icon, label, color } = LOOKS[status.state];
  const problem = "problem" in status ? status.problem : undefined;
  // It sits on a card that opens when clicked and moves when dragged, and React
  // passes on what happens in the popover too.
  const keep = (e: SyntheticEvent) => e.stopPropagation();
  return (
    <Box
      component="span"
      onClick={keep}
      onKeyDown={keep}
      onMouseDown={keep}
      onPointerDown={keep}
      onTouchStart={keep}
      sx={{ display: "inline-flex" }}
    >
      {/* Not a <button>: on a phone the whole card is one already. */}
      <ButtonBase
        component="span"
        aria-label={`${label}. Show relays`}
        aria-haspopup="dialog"
        title={label}
        onClick={(e) => setAnchor(e.currentTarget as HTMLElement)}
        sx={{ color, p: 0.5, m: -0.5, borderRadius: 1 }}
      >
        <Icon size={14} aria-hidden />
      </ButtonBase>
      <Popover
        open={!!anchor}
        anchorEl={anchor}
        onClose={() => setAnchor(null)}
        anchorOrigin={{ vertical: "bottom", horizontal: "left" }}
        slotProps={{
          paper: { role: "dialog", "aria-label": label, sx: { p: 1.5, maxWidth: 320 } },
        }}
      >
        <Typography sx={{ fontSize: 14, fontWeight: 600, color }}>{label}</Typography>
        <Typography sx={{ fontSize: 13 }}>
          {problem && `${problem} `}
          {TEXT[status.state]}
        </Typography>
        <RelayCopies card={card} openBoard={publishing.openBoard} onAgain={publishing.onAgain} />
      </Popover>
    </Box>
  );
}
