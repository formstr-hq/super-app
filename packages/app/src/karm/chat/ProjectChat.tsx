import {
  Box,
  Button,
  CircularProgress,
  IconButton,
  Link,
  TextField,
  Tooltip,
  Typography,
} from "@mui/material";
import { Bell, BellOff, Send, Video } from "lucide-react";
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";

import { useProfileName } from "../../lib/profileCache";
import { isSendKey, SEND_HINT } from "../../lib/sendKey";
import { useAuthStore } from "../../stores";
import { meetLink, newSecret, linkedSecret } from "../meet/room";
import { askForChatNotifications } from "../notifications";
import { when } from "../scheduleTimes";

import { useAlerts } from "./alerts";
import { useChatStore, type Chat, type ChatMessage, type Outgoing } from "./chatStore";

/** What you were writing, by chat. Not kept when Karm closes. */
const drafts = new Map<string, string>();

const Name = ({ pubkey }: { pubkey: string }) => <>{useProfileName(pubkey)}</>;

function Names({ people }: { people: string[] }) {
  return (
    <>
      {people.map((p, i) => (
        <Fragment key={p}>
          {i > 0 && ", "}
          <Name pubkey={p} />
        </Fragment>
      ))}
    </>
  );
}
const Note = ({ children }: { children: ReactNode }) => (
  <Box sx={{ py: 2, color: "text.secondary", fontSize: 14 }}>{children}</Box>
);

/** The chat of a project, or of everyone on someone's projects. Nobody has to make it. */
export function ProjectChat({ room: key, account }: { room: string; account?: string }) {
  const { pubkey, locked, openAuthModal } = useAuthStore();
  const { status, problem, chats, rooms, look } = useChatStore();
  const chat = chats.find((c) => c.key === key);
  const room = rooms.find((r) => r.key === key);
  const owner = room?.owner ?? key.split(":")[1];

  // Just joined, perhaps: the next look could be minutes away.
  const unknown = !!pubkey && !locked && (account ?? pubkey) === pubkey && !room;
  useEffect(() => {
    if (unknown) void look();
  }, [unknown, key, look]);

  if (!pubkey || locked)
    return (
      <Note>
        <Typography sx={{ mb: 1.5, fontSize: 14 }}>
          {pubkey ? "Unlock your account to see the chat." : "Sign in to see the chat."}
        </Typography>
        <Button variant="contained" onClick={() => openAuthModal(pubkey ? "unlock" : "login")}>
          {pubkey ? "Unlock" : "Sign in"}
        </Button>
      </Note>
    );
  if (account && account !== pubkey)
    return (
      <Note>
        This project uses the account <Name pubkey={account} />. Switch to it to see the chat.
      </Note>
    );
  // Before that, there may be chats already, but nothing to read them with.
  if (chat && status === "on")
    return (
      <Thread
        key={chat.id}
        chat={chat}
        everyone={room?.people.filter((p) => !chat.out.includes(p)) ?? []}
      />
    );
  if (problem)
    return (
      <Note>
        <Typography role="alert" sx={{ mb: 1, fontSize: 14, color: "error.main" }}>
          The chat couldn’t be opened. {problem}
        </Typography>
        <Button size="small" onClick={() => void look()}>
          Try again
        </Button>
      </Note>
    );
  if (owner === pubkey && room && room.people.length < 2)
    return <Note>Invite someone to the project, and its chat starts by itself.</Note>;
  if (status === "on" && owner !== pubkey)
    return (
      <Note>
        <Typography role="status" sx={{ fontSize: 14 }}>
          You’re added to the chat once <Name pubkey={owner} /> has Karm open.
        </Typography>
      </Note>
    );
  return (
    <Note>
      <CircularProgress size={22} aria-label="Opening the chat" />
    </Note>
  );
}

function Composer({
  draft,
  disabled,
  onSend,
}: {
  draft: string;
  disabled?: boolean;
  onSend: (text: string) => void;
}) {
  const [text, setText] = useState(drafts.get(draft) ?? "");
  useEffect(() => void drafts.set(draft, text), [draft, text]);
  const submit = () => {
    if (!text.trim() || disabled) return;
    onSend(text);
    setText("");
  };
  return (
    <Box
      sx={{
        ...{ display: "flex", alignItems: "end", gap: 1, p: 1.5 },
        ...{ borderTop: 1, borderColor: "divider" },
      }}
    >
      <TextField
        fullWidth
        size="small"
        multiline
        maxRows={8}
        placeholder="Write a message"
        value={text}
        disabled={disabled}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (!isSendKey(e)) return;
          e.preventDefault();
          submit();
        }}
        slotProps={{ htmlInput: { "aria-label": "Message", maxLength: 10_000 } }}
      />
      <Tooltip title={SEND_HINT}>
        <span>
          <IconButton aria-label="Send" disabled={!text.trim() || disabled} onClick={submit}>
            <Send size={18} />
          </IconButton>
        </span>
      </Tooltip>
    </Box>
  );
}

function Thread({ chat: c, everyone }: { chat: Chat; everyone: string[] }) {
  const { me, messages, outgoing, send, markRead, show } = useChatStore();
  const { muted, mute } = useAlerts();
  const navigate = useNavigate();
  const [picked, setPicked] = useState<string | null>(null);
  const channel = c.channels.find((ch) => ch.id === picked) ?? c.channels[0];
  const channelId = channel?.id;
  useEffect(() => (channelId ? show(c.key, channelId) : undefined), [c.key, channelId, show]);
  const unread = channel?.unread ?? 0;
  useEffect(() => {
    if (channelId && unread) markRead(c.key, channelId);
  }, [c.key, channelId, unread, markRead]);

  const going = outgoing.filter((m) => m.chat === c.key && m.channel === channelId);
  const all: (ChatMessage | Outgoing)[] = [
    // Concord shows a message here before a relay has it.
    ...messages.filter((m) => !going.some((g) => g.id === m.id)),
    ...going,
  ];
  // Not scrollIntoView: that would also move the page around it.
  const log = useRef<HTMLDivElement>(null);
  const last = all.at(-1)?.id;
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [last]);

  const write = (what: string) => {
    if (channelId) void send(c.key, channelId, what);
    askForChatNotifications();
  };
  const call = () => {
    const secret = newSecret();
    write(`Join my call: ${meetLink(secret)}`);
    navigate(`/meet#${secret}`);
  };
  const quiet = muted.includes(c.key);
  const missing = everyone.filter((p) => p !== me && !c.people.includes(p));
  return (
    <Box
      sx={{
        ...{ display: "flex", flexDirection: "column", border: 1, borderColor: "divider" },
        ...{ borderRadius: 2, height: "calc(100dvh - 300px)", minHeight: 320 },
      }}
    >
      <Box
        sx={{
          ...{ display: "flex", alignItems: "center", gap: 1, px: 2, py: 0.75 },
          ...{ borderBottom: 1, borderColor: "divider" },
        }}
      >
        <Typography noWrap sx={{ flex: 1, minWidth: 0, fontSize: 13, color: "text.secondary" }}>
          {c.people.length ? (
            <>
              You, <Names people={c.people} />
            </>
          ) : (
            "Nobody else is here yet"
          )}
        </Typography>
        <Tooltip title={quiet ? "Muted on this device. Unmute" : "Mute on this device"}>
          <IconButton
            size="small"
            aria-label="Mute this chat"
            aria-pressed={quiet}
            onClick={() => mute(c.key, !quiet)}
          >
            {quiet ? <BellOff size={16} /> : <Bell size={16} />}
          </IconButton>
        </Tooltip>
        <Button
          size="small"
          startIcon={<Video size={16} />}
          disabled={!channelId || !c.people.length}
          onClick={call}
        >
          Call
        </Button>
      </Box>
      {c.channels.length > 1 && (
        <Box
          role="tablist"
          sx={{ display: "flex", gap: 0.5, px: 1.5, py: 0.75, overflowX: "auto", flexShrink: 0 }}
        >
          {c.channels.map((ch) => (
            <Button
              key={ch.id}
              role="tab"
              size="small"
              aria-selected={ch.id === channelId}
              variant={ch.id === channelId ? "outlined" : "text"}
              onClick={() => setPicked(ch.id)}
              sx={{ flexShrink: 0, fontWeight: ch.unread ? 700 : 500 }}
            >
              # {ch.name}
            </Button>
          ))}
        </Box>
      )}
      <Box
        ref={log}
        role="log"
        aria-label="Messages"
        sx={{ flex: 1, minHeight: 0, overflowY: "auto", px: 2, py: 2 }}
      >
        {all.map((m, i) => (
          <Bubble
            key={m.id}
            message={m}
            mine={m.from === me}
            named={m.from !== me && all[i - 1]?.from !== m.from}
          />
        ))}
        {missing.length > 0 && (
          <Typography role="status" sx={{ fontSize: 13, color: "text.secondary" }}>
            Not here yet: <Names people={missing} />. They’re added, with the messages so far, when
            they open Karm.
          </Typography>
        )}
      </Box>
      <Composer
        key={channelId}
        draft={`${c.id}:${channelId}`}
        disabled={!channelId}
        onSend={write}
      />
    </Box>
  );
}

function Bubble({
  message: m,
  mine,
  named,
}: {
  message: ChatMessage | Outgoing;
  mine: boolean;
  named: boolean;
}) {
  const again = useChatStore((s) => s.again);
  const navigate = useNavigate();
  const secret = linkedSecret(m.text);
  const state = "state" in m ? m.state : null;
  return (
    <Box
      sx={{ display: "flex", flexDirection: "column", alignItems: mine ? "end" : "start", mb: 1 }}
    >
      {named && (
        <Typography sx={{ fontSize: 12.5, fontWeight: 600, mt: 0.5 }}>
          <Name pubkey={m.from} />
        </Typography>
      )}
      <Box
        title={when(new Date(m.at * 1000).toISOString())}
        sx={{
          ...{ maxWidth: "min(560px, 85%)", px: 1.5, py: 1, borderRadius: 2.5, fontSize: 14.5 },
          ...{
            whiteSpace: "pre-wrap",
            overflowWrap: "anywhere",
            border: 1,
            borderColor: "divider",
          },
          bgcolor: mine ? "action.selected" : "background.paper",
        }}
      >
        {secret ? (
          <Button
            size="small"
            variant="contained"
            startIcon={<Video size={15} />}
            onClick={() => navigate(`/meet#${secret}`)}
          >
            Join the call
          </Button>
        ) : (
          <Linked text={m.text} />
        )}
      </Box>
      {state && (
        <Typography
          role={state === "failed" ? "alert" : "status"}
          sx={{ fontSize: 12, color: state === "failed" ? "error.main" : "text.secondary" }}
        >
          {state === "sending" ? "Sending…" : "Not sent. "}
          {state === "failed" && (
            <Link component="button" sx={{ fontSize: 12 }} onClick={() => void again(m.id)}>
              Try again
            </Link>
          )}
        </Typography>
      )}
    </Box>
  );
}

/** Text with its web addresses as links. */
function Linked({ text }: { text: string }) {
  return (
    <>
      {text.split(/(https?:\/\/[^\s<>"]+)/).map((part, i) =>
        i % 2 ? (
          <Link key={i} href={part} target="_blank" rel="noreferrer noopener">
            {part}
          </Link>
        ) : (
          part
        ),
      )}
    </>
  );
}
