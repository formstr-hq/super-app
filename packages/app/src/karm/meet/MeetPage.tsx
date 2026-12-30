import { Avatar, Box, Button, IconButton, TextField, Tooltip, Typography } from "@mui/material";
import {
  Hand,
  MessageSquare,
  Mic,
  MicOff,
  MonitorUp,
  PhoneOff,
  Send,
  UserPlus,
  Video,
  VideoOff,
  X,
} from "lucide-react";
import { useSnackbar } from "notistack";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router-dom";

import { copyText } from "../../lib/clipboard";
import { initialsFromName } from "../../lib/pubkeyAvatar";
import { isSendKey, SEND_HINT } from "../../lib/sendKey";
import { useAuthStore } from "../../stores";
import { KarmScreen } from "../KarmScreen";

import { canCall, canShareScreen, useMeetStore } from "./meetStore";
import { meetLink, newSecret, secretIn, type PersonState } from "./room";
import { GAP, tileWidth } from "./tileWidth";

/** Meetings (Formstr Meet): start or join one, without an account. */
export function MeetPage() {
  const secret = secretIn(useLocation().hash.slice(1));
  const stage = useMeetStore((s) => s.stage);
  const current = useMeetStore((s) => s.secret);
  const inCall = stage === "in" && (!secret || secret === current);
  if (inCall) return <Call />;
  if (!secret) return <Start />;
  return <Lobby key={secret} secret={secret} busy={stage === "in"} />;
}

function Start() {
  const navigate = useNavigate();
  const [link, setLink] = useState("");
  const secret = secretIn(link);
  return (
    <KarmScreen>
      <Typography component="h1" variant="h5" sx={{ fontWeight: 600, mb: 0.5 }}>
        Meet
      </Typography>
      <Typography sx={{ color: "text.secondary", fontSize: 14, mb: 2.5 }}>
        Video calls with anyone, also people without Karm. Best with up to 6 people.
      </Typography>
      <Button
        variant="contained"
        size="large"
        startIcon={<Video size={17} />}
        onClick={() => navigate(`/meet#${newSecret()}`)}
      >
        New meeting
      </Button>
      <Box
        component="form"
        sx={{ display: "flex", gap: 1, mt: 3, maxWidth: 480 }}
        onSubmit={(e) => {
          e.preventDefault();
          if (secret) navigate(`/meet#${secret}`);
        }}
      >
        <TextField
          fullWidth
          size="small"
          label="Meeting link"
          value={link}
          onChange={(e) => setLink(e.target.value)}
          error={!!link.trim() && !secret}
          helperText={link.trim() && !secret ? "That isn’t a Formstr Meet link." : " "}
        />
        <Button type="submit" variant="outlined" disabled={!secret} sx={{ alignSelf: "start" }}>
          Join
        </Button>
      </Box>
    </KarmScreen>
  );
}

function Lobby({ secret, busy }: { secret: string; busy: boolean }) {
  const { me, picture, stage, problem, setName, toggle, join, leave } = useMeetStore();
  const profile = useAuthStore((s) => s.profile);
  const navigate = useNavigate();
  const supported = canCall();
  const suggested = profile?.displayName || profile?.name || "";

  useEffect(() => {
    if (busy || !supported) return;
    void useMeetStore.getState().prepare(secret, suggested);
    // Only when the room changes; the name can be edited here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [secret, busy, supported]);
  // Going elsewhere without joining turns the camera off.
  useEffect(
    () => () => {
      const now = useMeetStore.getState();
      if (now.stage === "lobby") now.leave();
    },
    [],
  );

  if (!supported)
    return (
      <KarmScreen>
        <Typography component="h1" variant="h5" sx={{ fontWeight: 600, mb: 1 }}>
          Join in your browser
        </Typography>
        <Typography color="text.secondary" sx={{ mb: 2 }}>
          Karm can’t make calls on this device. The same meeting opens in a browser.
        </Typography>
        <Button
          variant="contained"
          href={meetLink(secret)}
          target="_blank"
          rel="noreferrer noopener"
        >
          Open the meeting
        </Button>
      </KarmScreen>
    );
  if (busy)
    return (
      <KarmScreen>
        <Typography component="h1" variant="h5" sx={{ fontWeight: 600, mb: 1 }}>
          You’re in another meeting
        </Typography>
        <Box sx={{ display: "flex", gap: 1, mt: 2 }}>
          <Button
            variant="contained"
            onClick={() => navigate(`/meet#${useMeetStore.getState().secret}`)}
          >
            Go back to it
          </Button>
          <Button color="error" onClick={() => leave()}>
            Leave it and join this one
          </Button>
        </Box>
      </KarmScreen>
    );
  return (
    <KarmScreen>
      <Box sx={{ maxWidth: 520, mx: "auto" }}>
        <Typography component="h1" variant="h5" sx={{ fontWeight: 600, mb: 2 }}>
          Ready to join?
        </Typography>
        <Tile person={{ ...me, name: me.name || "You" }} stream={picture} mirrored>
          <Box sx={{ position: "absolute", bottom: 10, right: 10, display: "flex", gap: 1 }}>
            <DeviceButtons me={me} toggle={toggle} />
          </Box>
        </Tile>
        <Box
          component="form"
          sx={{ display: "flex", gap: 1, mt: 2 }}
          onSubmit={(e) => {
            e.preventDefault();
            void join();
          }}
        >
          <TextField
            fullWidth
            size="small"
            label="Your name"
            value={me.name}
            onChange={(e) => setName(e.target.value)}
            slotProps={{ htmlInput: { maxLength: 60 } }}
          />
          <Button type="submit" variant="contained" disabled={stage !== "lobby"}>
            {stage === "joining" ? "Joining…" : "Join"}
          </Button>
        </Box>
        {problem && (
          <Typography role="alert" sx={{ mt: 1.5, fontSize: 14, color: "error.main" }}>
            {problem}
          </Typography>
        )}
        <Typography sx={{ mt: 2, fontSize: 13, color: "text.secondary" }}>
          Anyone with the link can join, under any name. Sound and picture go directly between the
          people in the meeting, who can see each other’s IP address.
        </Typography>
        <CopyLink secret={secret} />
      </Box>
    </KarmScreen>
  );
}

function CopyLink({ secret }: { secret: string }) {
  const { enqueueSnackbar } = useSnackbar();
  return (
    <Button
      size="small"
      startIcon={<UserPlus size={15} />}
      sx={{ mt: 1, ml: -0.5 }}
      onClick={() =>
        void copyText(meetLink(secret)).then((ok) =>
          enqueueSnackbar(ok ? "Meeting link copied" : `Copy this link: ${meetLink(secret)}`),
        )
      }
    >
      Copy the link
    </Button>
  );
}

function RoundButton({
  label,
  on,
  danger,
  disabled,
  onClick,
  children,
}: {
  label: string;
  on?: boolean;
  danger?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Tooltip title={label}>
      <span>
        <IconButton
          aria-label={label}
          disabled={disabled}
          onClick={onClick}
          sx={{
            ...{ width: 42, height: 42, border: 1, borderColor: "divider" },
            bgcolor: danger ? "error.main" : on ? "text.primary" : "background.paper",
            color: danger ? "#fff" : on ? "background.paper" : "text.primary",
            "&:hover": { bgcolor: danger ? "error.dark" : on ? "text.secondary" : "action.hover" },
            "&.Mui-disabled": { bgcolor: "background.paper", opacity: 0.6 },
          }}
        >
          {children}
        </IconButton>
      </span>
    </Tooltip>
  );
}

function DeviceButtons({ me, toggle }: { me: PersonState; toggle: (kind: "mic" | "cam") => void }) {
  return (
    <>
      <RoundButton label={me.mic ? "Mute" : "Unmute"} onClick={() => toggle("mic")}>
        {me.mic ? <Mic size={18} /> : <MicOff size={18} />}
      </RoundButton>
      <RoundButton
        label={me.cam ? "Turn camera off" : "Turn camera on"}
        onClick={() => toggle("cam")}
      >
        {me.cam ? <Video size={18} /> : <VideoOff size={18} />}
      </RoundButton>
    </>
  );
}

/** Someone's picture, or their initials. Sound is played by CallBar, on every page. */
function Tile({
  person,
  stream,
  mirrored,
  note,
  children,
}: {
  person: PersonState;
  stream: MediaStream | null;
  mirrored?: boolean;
  note?: string;
  children?: ReactNode;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const shows = person.cam || person.screen;
  useEffect(() => {
    if (video.current) video.current.srcObject = stream;
  }, [stream, shows]);
  return (
    <Box
      data-tile
      sx={{
        ...{ position: "relative", overflow: "hidden", borderRadius: 2, bgcolor: "#1b1e1d" },
        ...{ aspectRatio: "16 / 10", minHeight: 0, display: "grid", placeItems: "center" },
      }}
    >
      {shows ? (
        <video
          ref={video}
          autoPlay
          playsInline
          muted
          style={{
            ...{ position: "absolute", inset: 0, width: "100%", height: "100%" },
            objectFit: person.screen ? "contain" : "cover",
            transform: mirrored && !person.screen ? "scaleX(-1)" : undefined,
          }}
        />
      ) : (
        <Avatar sx={{ width: 64, height: 64, bgcolor: "#3a403e", color: "#fff" }}>
          {initialsFromName(person.name) ?? "?"}
        </Avatar>
      )}
      <Typography
        sx={{
          ...{ position: "absolute", left: 8, bottom: 8, maxWidth: "70%", px: 1, py: 0.25 },
          ...{ display: "flex", alignItems: "center", gap: 0.75, borderRadius: 1, fontSize: 13 },
          ...{ bgcolor: "rgba(0,0,0,.6)", color: "#fff" },
        }}
      >
        {person.hand && <Hand size={13} aria-label="Hand raised" />}
        {!person.mic && <MicOff size={13} aria-label="Muted" />}
        <Box component="span" sx={{ overflow: "hidden", textOverflow: "ellipsis" }}>
          {person.name}
          {note && ` · ${note}`}
        </Box>
      </Typography>
      {children}
    </Box>
  );
}

/** Everyone's pictures, as large as fits. */
function Tiles({
  count,
  hidden,
  children,
}: {
  count: number;
  hidden: boolean;
  children: ReactNode;
}) {
  const area = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const watch = new ResizeObserver(([entry]) => setSize(entry.contentRect));
    if (area.current) watch.observe(area.current);
    return () => watch.disconnect();
  }, []);
  return (
    <Box
      ref={area}
      sx={{
        ...{ flex: 1, minWidth: 0, overflowY: "auto", p: 2, gap: `${GAP}px`, flexWrap: "wrap" },
        ...{ justifyContent: "center", alignContent: "safe center" },
        display: { xs: hidden ? "none" : "flex", md: "flex" },
        "& > [data-tile]": { width: tileWidth(count, size.width, size.height), flexShrink: 0 },
      }}
    >
      {children}
    </Box>
  );
}

function Call() {
  const { me, picture, peers, secret, unread, toggle, toggleHand, toggleScreen, leave } =
    useMeetStore();
  const navigate = useNavigate();
  const [chatting, setChatting] = useState(false);
  return (
    <Box sx={{ display: "flex", flexDirection: "column", height: "100%", minHeight: 0 }}>
      <Box sx={{ display: "flex", flex: 1, minHeight: 0 }}>
        <Tiles count={peers.length + 1} hidden={chatting}>
          {peers.map((p) => (
            <Tile
              key={p.id}
              person={p.state}
              stream={p.stream}
              note={p.connected ? undefined : "connecting…"}
            />
          ))}
          <Tile person={{ ...me, name: `${me.name || "Guest"} (you)` }} stream={picture} mirrored />
          {peers.length === 0 && secret && (
            <Box sx={{ textAlign: "center", width: "100%" }}>
              <Typography color="text.secondary">Nobody else is here yet.</Typography>
              <CopyLink secret={secret} />
            </Box>
          )}
        </Tiles>
        {chatting && <CallChat onClose={() => setChatting(false)} />}
      </Box>
      <Box
        role="toolbar"
        aria-label="Meeting"
        sx={{
          ...{ display: "flex", justifyContent: "center", gap: 1, p: 1.25, flexWrap: "wrap" },
          ...{ borderTop: 1, borderColor: "divider" },
          pb: "calc(10px + env(safe-area-inset-bottom))",
        }}
      >
        <DeviceButtons me={me} toggle={toggle} />
        {canShareScreen() && (
          <RoundButton
            label={me.screen ? "Stop sharing" : "Share your screen"}
            on={me.screen}
            onClick={() => void toggleScreen()}
          >
            <MonitorUp size={18} />
          </RoundButton>
        )}
        <RoundButton
          label={me.hand ? "Lower your hand" : "Raise your hand"}
          on={me.hand}
          onClick={toggleHand}
        >
          <Hand size={18} />
        </RoundButton>
        <RoundButton
          label={unread && !chatting ? `Meeting messages, ${unread} new` : "Meeting messages"}
          on={chatting || unread > 0}
          onClick={() => setChatting(!chatting)}
        >
          <MessageSquare size={18} />
        </RoundButton>
        <RoundButton
          label="Leave"
          danger
          onClick={() => {
            leave();
            navigate("/meet", { replace: true });
          }}
        >
          <PhoneOff size={18} />
        </RoundButton>
      </Box>
    </Box>
  );
}

function CallChat({ onClose }: { onClose: () => void }) {
  const { messages, secret, say, readMessages } = useMeetStore();
  const [text, setText] = useState("");
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    readMessages();
    end.current?.scrollIntoView?.({ block: "end" });
  }, [messages, readMessages]);
  const send = () => {
    say(text);
    setText("");
  };
  return (
    <Box
      sx={{
        ...{ width: { xs: "100%", md: 320 }, display: "flex", flexDirection: "column" },
        ...{ borderLeft: 1, borderColor: "divider", minHeight: 0 },
      }}
    >
      <Box sx={{ display: "flex", alignItems: "center", px: 2, py: 1 }}>
        <Typography sx={{ flex: 1, fontWeight: 600 }}>Meeting messages</Typography>
        <IconButton size="small" aria-label="Close messages" onClick={onClose}>
          <X size={16} />
        </IconButton>
      </Box>
      <Box sx={{ flex: 1, overflowY: "auto", px: 2 }}>
        {messages.length === 0 && (
          <Typography sx={{ fontSize: 14, color: "text.secondary" }}>
            Only people in the meeting now see these. They aren’t kept.
          </Typography>
        )}
        {messages.map((m) => (
          <Box key={m.id} sx={{ mb: 1.25 }}>
            <Typography sx={{ fontSize: 13, fontWeight: 600 }}>
              {m.mine ? "You" : m.name}
            </Typography>
            <Typography sx={{ fontSize: 14, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
              {m.text}
            </Typography>
          </Box>
        ))}
        <div ref={end} />
      </Box>
      <Box sx={{ display: "flex", gap: 1, p: 1.5, alignItems: "end" }}>
        <TextField
          fullWidth
          size="small"
          multiline
          maxRows={5}
          placeholder="Message everyone"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (!isSendKey(e)) return;
            e.preventDefault();
            send();
          }}
          slotProps={{ htmlInput: { "aria-label": "Message everyone", maxLength: 4000 } }}
        />
        {secret && (
          <Tooltip title={SEND_HINT}>
            <span>
              <IconButton aria-label="Send" disabled={!text.trim()} onClick={send}>
                <Send size={17} />
              </IconButton>
            </span>
          </Tooltip>
        )}
      </Box>
    </Box>
  );
}
