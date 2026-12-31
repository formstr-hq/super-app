import {
  Button,
  ButtonBase,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Typography,
} from "@mui/material";
import { ArrowLeft, ChevronRight, Users } from "lucide-react";
import { useState } from "react";
import { useNavigate, useParams } from "react-router-dom";

import { useProfileName } from "../../lib/profileCache";
import { useAuthStore } from "../../stores";
import { KarmScreen } from "../KarmScreen";
import { message, Problem } from "../projectParts";

import { useChatStore, type Chat } from "./chatStore";
import { ProjectChat } from "./ProjectChat";
import { everyoneKey, roomPath } from "./rooms";

/** How many messages of a project's chat are new, or nothing. */
export function Unread({ room }: { room?: string }) {
  const unread = useChatStore((s) => s.chats.find((c) => c.key === room)?.unread ?? 0);
  if (!unread) return null;
  return (
    <Typography sx={{ fontSize: 13, fontWeight: 600, flexShrink: 0 }}>
      {unread > 99 ? "99+" : unread} new {unread === 1 ? "message" : "messages"}
    </Typography>
  );
}

const useTitle = (owner: string) => {
  const mine = useAuthStore((s) => s.pubkey === owner);
  const name = useProfileName(owner);
  return mine ? "Everyone on your projects" : `Everyone on ${name}’s projects`;
};

function EveryoneRow({ chat }: { chat: Chat }) {
  const navigate = useNavigate();
  const title = useTitle(chat.key.split(":")[1]);
  return (
    <ButtonBase
      onClick={() => navigate(roomPath(chat.key, []))}
      sx={{
        ...{ display: "flex", width: "100%", textAlign: "left", gap: 1, px: 1, py: 1.5, mb: 2 },
        ...{ borderTop: 1, borderBottom: 1, borderColor: "divider" },
        "&:hover": { bgcolor: "action.hover" },
      }}
    >
      <Users size={16} />
      <Typography noWrap sx={{ flex: 1, minWidth: 0, fontWeight: 600 }}>
        {title}
      </Typography>
      <Unread room={chat.key} />
      <ChevronRight size={16} />
    </ButtonBase>
  );
}

/** The chats for everyone on someone's projects, and starting your own. */
export function EveryoneChats() {
  const { me, chats, rooms, startEveryone } = useChatStore();
  const [asking, setAsking] = useState(false);
  const [starting, setStarting] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const navigate = useNavigate();
  const mine = me && everyoneKey(me);
  const mineToStart = rooms.find((r) => r.key === mine && r.people.length > 1);
  // With one project it would be the same people again.
  const several = rooms.filter((r) => r.owner === me && r.key !== mine && r.people.length > 1);
  const shown = chats.filter((c) => c.key.startsWith("everyone:"));
  const start = async () => {
    setStarting(true);
    setProblem(null);
    try {
      await startEveryone(mine!);
      navigate(roomPath(mine!, []));
    } catch (e) {
      setProblem(message(e));
    }
    setStarting(false);
  };
  return (
    <>
      {shown.map((c) => (
        <EveryoneRow key={c.key} chat={c} />
      ))}
      {mineToStart && several.length > 1 && !shown.some((c) => c.key === mine) && (
        <Button
          size="small"
          color="inherit"
          startIcon={<Users size={15} />}
          onClick={() => setAsking(true)}
          sx={{ ml: -0.5, mb: 2 }}
        >
          Start a chat for everyone on your projects
        </Button>
      )}
      <Dialog open={asking} onClose={starting ? undefined : () => setAsking(false)} maxWidth="xs">
        <DialogTitle sx={{ fontSize: 18 }}>One chat for everyone?</DialogTitle>
        <DialogContent>
          <Typography sx={{ fontSize: 14 }}>
            The {(mineToStart?.people.length ?? 1) - 1} people on your shared projects are added,
            and see each other in it, also those who don’t share a project. Whoever you invite to a
            project later is added too.
          </Typography>
          <Problem text={problem} />
        </DialogContent>
        <DialogActions>
          <Button color="inherit" disabled={starting} onClick={() => setAsking(false)}>
            Cancel
          </Button>
          <Button variant="contained" disabled={starting} onClick={() => void start()}>
            {starting ? "Starting…" : "Start it"}
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
}

export function EveryonePage() {
  const { owner = "" } = useParams();
  const key = everyoneKey(owner);
  const navigate = useNavigate();
  const title = useTitle(owner);
  const mine = useChatStore((s) => s.me === owner && s.chats.some((c) => c.key === key));
  const end = useChatStore((s) => s.end);
  const [asking, setAsking] = useState(false);
  const [ending, setEnding] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const finish = async () => {
    setEnding(true);
    setProblem(null);
    try {
      await end(key);
      navigate("/projects");
    } catch (e) {
      setProblem(message(e));
      setEnding(false);
    }
  };
  return (
    <KarmScreen>
      <Button
        size="small"
        color="inherit"
        startIcon={<ArrowLeft size={15} />}
        onClick={() => navigate("/projects")}
        sx={{ ml: -0.5, mb: 1 }}
      >
        Projects
      </Button>
      <Typography component="h1" variant="h5" sx={{ fontWeight: 600, mb: 2 }}>
        {title}
      </Typography>
      <ProjectChat room={key} />
      {mine && (
        <Button size="small" color="error" sx={{ mt: 1 }} onClick={() => setAsking(true)}>
          End this chat
        </Button>
      )}
      <Dialog open={asking} onClose={ending ? undefined : () => setAsking(false)} maxWidth="xs">
        <DialogTitle sx={{ fontSize: 18 }}>End this chat for everyone?</DialogTitle>
        <DialogContent>
          <Typography sx={{ fontSize: 14 }}>
            It goes away with its messages, and can’t be brought back. The projects’ own chats stay.
          </Typography>
          <Problem text={problem} />
        </DialogContent>
        <DialogActions>
          <Button color="inherit" disabled={ending} onClick={() => setAsking(false)}>
            Keep it
          </Button>
          <Button color="error" variant="contained" disabled={ending} onClick={() => void finish()}>
            {ending ? "Ending…" : "End it"}
          </Button>
        </DialogActions>
      </Dialog>
    </KarmScreen>
  );
}
