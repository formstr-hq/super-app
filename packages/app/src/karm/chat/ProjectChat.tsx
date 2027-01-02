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
import { useLooking } from "../looking";
import { calledSecret, callText, linkedSecret, newSecret } from "../meet/room";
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

/** The chat of a project or an organization. Nobody has to make it. */
export function ProjectChat({ room: key, account }: { room: string; account?: string }) {
  const { pubkey, locked, openAuthModal } = useAuthStore();
  const { problem, looked, chats, look } = useChatStore();
  const chat = chats.find((c) => c.key === key);

  // Just joined, perhaps: the next look could be minutes away.
  const unknown = !!pubkey && !locked && (account ?? pubkey) === pubkey && !chat;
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
  if (chat?.ready) return <Thread key={key} chat={chat} />;
  if (!looked)
    return (
      <Note>
        <CircularProgress size={22} aria-label="Opening the chat" />
      </Note>
    );
  return (
    <Note>
      <Typography role="alert" sx={{ mb: 1, fontSize: 14 }}>
        {chat || problem
          ? `The chat can’t be reached right now. ${problem ?? ""}`
          : "You’re not in this chat, or not any more."}
      </Typography>
      <Button size="small" onClick={() => void look()}>
        Try again
      </Button>
    </Note>
  );
}

function Composer({ draft, onSend }: { draft: string; onSend: (text: string) => void }) {
  const [text, setText] = useState(drafts.get(draft) ?? "");
  useEffect(() => void drafts.set(draft, text), [draft, text]);
  const submit = () => {
    if (!text.trim()) return;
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
          <IconButton aria-label="Send" disabled={!text.trim()} onClick={submit}>
            <Send size={18} />
          </IconButton>
        </span>
      </Tooltip>
    </Box>
  );
}

function Thread({ chat: c }: { chat: Chat }) {
  const { me, messages, hasEarlier, earlier, outgoing, send, markRead, show } = useChatStore();
  const { muted, mute } = useAlerts();
  const navigate = useNavigate();
  const [looking, setLooking] = useState(false);
  useEffect(() => show(c.key), [c.key, show]);
  // Not while Karm is behind something else, where a notification tells about them.
  const here = useLooking();
  useEffect(() => {
    if (here && c.unread) markRead(c.key);
  }, [here, c.key, c.unread, markRead]);

  const going = outgoing.filter((m) => m.chat === c.key);
  const all: (ChatMessage | Outgoing)[] = [
    ...messages.filter((m) => !going.some((g) => g.id === m.id)),
    ...going,
  ];
  // Not scrollIntoView: that would also move the page around it.
  const log = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  const [below, setBelow] = useState(false);
  const toEnd = () => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  };
  const last = all.at(-1);
  const lastId = last?.id;
  const mine = last?.from === me;
  useEffect(() => {
    // Whoever is reading older ones stays there, unless they write something.
    if (atEnd.current || mine) toEnd();
    else if (lastId) setBelow(true);
  }, [lastId, mine]);

  const write = (what: string) => {
    void send(c.key, what);
    askForChatNotifications();
  };
  const call = () => {
    const secret = newSecret();
    write(callText(secret));
    navigate(`/meet#${secret}`);
  };
  const quiet = muted.includes(c.key);
  return (
    <Box
      sx={{
        ...{ display: "flex", flexDirection: "column", border: 1, borderColor: "divider" },
        ...{
          borderRadius: 2,
          height: "calc(100dvh - 300px - var(--signer-approval-space, 0px))",
          minHeight: 320,
        },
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
          disabled={!c.people.length}
          onClick={call}
        >
          Call
        </Button>
      </Box>
      <Box
        ref={log}
        role="log"
        aria-label="Messages"
        onScroll={({ currentTarget: t }) => {
          atEnd.current = t.scrollHeight - t.scrollTop - t.clientHeight < 40;
          if (atEnd.current) setBelow(false);
        }}
        sx={{ flex: 1, minHeight: 0, overflowY: "auto", px: 2, py: 2 }}
      >
        {hasEarlier && (
          <Box sx={{ textAlign: "center", mb: 1 }}>
            <Button
              size="small"
              color="inherit"
              disabled={looking}
              onClick={() => {
                setLooking(true);
                void earlier(c.key)
                  .catch(() => {})
                  .finally(() => setLooking(false));
              }}
            >
              {looking ? "Looking…" : "Show earlier messages"}
            </Button>
          </Box>
        )}
        {all.map((m, i) => (
          <Bubble
            key={m.id}
            message={m}
            mine={m.from === me}
            named={m.from !== me && all[i - 1]?.from !== m.from}
          />
        ))}
      </Box>
      {below && (
        <Button size="small" onClick={toEnd} sx={{ borderRadius: 0 }}>
          New messages below
        </Button>
      )}
      <Composer draft={c.key} onSend={write} />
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
        title={when(new Date(m.at).toISOString())}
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
        {!calledSecret(m.text) && <Linked text={m.text} />}
        {secret && (
          <Button
            size="small"
            variant="contained"
            startIcon={<Video size={15} />}
            onClick={() => navigate(`/meet#${secret}`)}
            sx={{ display: "flex", mt: calledSecret(m.text) ? 0 : 1 }}
          >
            Join the call
          </Button>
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
