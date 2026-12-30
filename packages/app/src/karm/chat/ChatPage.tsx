import {
  Avatar,
  Box,
  Button,
  ButtonBase,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  Link,
  TextField,
  Tooltip,
  Typography,
} from "@mui/material";
import { ArrowLeft, MessageCircle, Plus, Send, Video } from "lucide-react";
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";

import { formatNpub, npubToHex } from "../../lib/npub";
import { useProfile, useProfileName } from "../../lib/profileCache";
import { avatarColor, avatarInitials, initialsFromName } from "../../lib/pubkeyAvatar";
import { isSendKey, SEND_HINT } from "../../lib/sendKey";
import { useAuthStore } from "../../stores";
import { KarmTabs } from "../KarmScreen";
import { meetLink, newSecret, secretIn } from "../meet/room";
import { when } from "../scheduleTimes";

import {
  chatIsOn,
  conversationsIn,
  MAX_PEOPLE,
  useChatStore,
  type ChatMessage,
  type Conversation,
} from "./chatStore";

/** What you were writing, by conversation. Not kept when Karm closes. */
const drafts = new Map<string, string>();

const Name = ({ pubkey }: { pubkey: string }) => <>{useProfileName(pubkey)}</>;

function Title({ conversation }: { conversation: Pick<Conversation, "people" | "name"> }) {
  const me = useChatStore((s) => s.me);
  const { people, name } = conversation;
  if (name && people.length > 1) return <>{name}</>;
  if (people[0] === me) return <>Notes to yourself</>;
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

function Face({ pubkey }: { pubkey: string }) {
  const profile = useProfile(pubkey);
  const name = profile?.displayName || profile?.name || "";
  return (
    <Avatar
      sx={{ width: 34, height: 34, fontSize: 13, bgcolor: avatarColor(pubkey), color: "#fff" }}
    >
      {initialsFromName(name) ?? avatarInitials(pubkey)}
    </Avatar>
  );
}

/** Chat with people: private messages, in twos or groups. */
export function ChatPage() {
  const { pubkey, locked, openAuthModal } = useAuthStore();
  const status = useChatStore((s) => s.status);
  const problem = useChatStore((s) => s.problem);
  const start = useChatStore((s) => s.start);

  if (!pubkey || locked)
    return (
      <Welcome
        text={pubkey ? "Unlock your account to see your messages." : "Sign in to message people."}
      >
        <Button variant="contained" onClick={() => openAuthModal(pubkey ? "unlock" : "login")}>
          {pubkey ? "Unlock" : "Sign in"}
        </Button>
      </Welcome>
    );
  if (status === "on") return <Conversations />;
  if (status === "starting" || (chatIsOn(pubkey) && !problem))
    return (
      <Welcome text="Opening your messages…">
        <CircularProgress size={22} aria-label="Opening your messages" />
      </Welcome>
    );
  return (
    <Welcome
      text="Message people by their npub, alone or in a group, and call them. Messages are end-to-end encrypted. They wait on Nostr relays, so people get them when they’re next online."
      small="Karm publishes which relays to reach you on, and shows private messages you have from other Nostr apps. Your signer may ask you to allow opening them."
      problem={problem}
    >
      <Button variant="contained" size="large" onClick={() => void start()}>
        {problem ? "Try again" : "Turn on chat"}
      </Button>
    </Welcome>
  );
}

function Page({ children }: { children: ReactNode }) {
  return (
    <Box sx={{ display: "flex", flexDirection: "column", height: "100%", minHeight: 0 }}>
      <Box sx={{ display: "flex", flex: 1, minHeight: 0 }}>{children}</Box>
      <KarmTabs />
    </Box>
  );
}

function Welcome({
  text,
  small,
  problem,
  children,
}: {
  text: string;
  small?: string;
  problem?: string | null;
  children: ReactNode;
}) {
  return (
    <Page>
      <Box sx={{ maxWidth: 440, m: "auto", px: 3, py: 6, textAlign: "center" }}>
        <MessageCircle size={30} />
        <Typography component="h1" variant="h5" sx={{ fontWeight: 600, mt: 1, mb: 1 }}>
          Chat
        </Typography>
        <Typography color="text.secondary" sx={{ mb: 2.5 }}>
          {text}
        </Typography>
        {problem && (
          <Typography role="alert" sx={{ mb: 2, fontSize: 14, color: "error.main" }}>
            {problem}
          </Typography>
        )}
        {children}
        {small && (
          <Typography sx={{ mt: 2.5, fontSize: 13, color: "text.secondary" }}>{small}</Typography>
        )}
      </Box>
    </Page>
  );
}

function Conversations() {
  const store = useChatStore();
  const me = store.me ?? "";
  const [params, setParams] = useSearchParams();
  const [starting, setStarting] = useState(false);
  /** Names of groups nobody has written in yet. */
  const [names, setNames] = useState<Record<string, string>>({});
  const all = useMemo(
    () =>
      conversationsIn(
        {
          messages: store.messages,
          accepted: store.accepted,
          blocked: store.blocked,
          ...{ unread: store.unread, seen: [], synced: {} },
        },
        me,
      ),
    [store.messages, store.accepted, store.blocked, store.unread, me],
  );
  const asked = (params.get("with") ?? "")
    .split(",")
    .map(npubToHex)
    .filter((p): p is string => !!p);
  const id = [...new Set(asked)]
    .filter((p) => p !== me || asked.length === 1)
    .sort()
    .join(",");
  const open: Conversation | null = id
    ? (all.find((c) => c.id === id) ?? {
        ...{ id, people: id.split(","), messages: [], unread: 0, request: false },
        name: names[id],
      })
    : null;
  const show = (to: string | null) => setParams(to ? { with: to } : {});
  const groups = [
    { title: null, list: all.filter((c) => !c.request) },
    { title: "Requests", list: all.filter((c) => c.request) },
  ];

  return (
    <Page>
      <Box
        sx={{
          ...{ width: { xs: "100%", md: 300 }, flexShrink: 0, overflowY: "auto" },
          ...{ borderRight: { md: 1 }, borderColor: { md: "divider" } },
          display: { xs: open ? "none" : "block", md: "block" },
        }}
      >
        <Box sx={{ display: "flex", alignItems: "center", px: 2, py: 1.5 }}>
          <Typography component="h1" variant="h6" sx={{ flex: 1, fontWeight: 600 }}>
            Chat
          </Typography>
          <Button size="small" startIcon={<Plus size={15} />} onClick={() => setStarting(true)}>
            New
          </Button>
        </Box>
        {all.length === 0 && (
          <Typography sx={{ px: 2, fontSize: 14, color: "text.secondary" }}>
            No messages yet. Start with someone’s npub.
          </Typography>
        )}
        {groups.map(
          ({ title, list }) =>
            list.length > 0 && (
              <Box key={title ?? "chats"}>
                {title && (
                  <Typography
                    component="h2"
                    sx={{ px: 2, pt: 2, pb: 0.5, fontSize: 13, color: "text.secondary" }}
                  >
                    {title}
                  </Typography>
                )}
                {list.map((c) => (
                  <Row key={c.id} conversation={c} open={c.id === id} onOpen={() => show(c.id)} />
                ))}
              </Box>
            ),
        )}
      </Box>
      {open ? (
        <Thread key={open.id} conversation={open} me={me} onBack={() => show(null)} />
      ) : (
        <Box sx={{ flex: 1, display: { xs: "none", md: "grid" }, placeItems: "center" }}>
          <Typography color="text.secondary">Pick a chat, or start a new one.</Typography>
        </Box>
      )}
      {starting && (
        <NewChat
          me={me}
          onClose={() => setStarting(false)}
          onStart={(people, name) => {
            const key = [...people].sort().join(",");
            setNames((n) => ({ ...n, [key]: name }));
            setStarting(false);
            show(key);
          }}
        />
      )}
    </Page>
  );
}

function Row({
  conversation: c,
  open,
  onOpen,
}: {
  conversation: Conversation;
  open: boolean;
  onOpen: () => void;
}) {
  const last = c.messages.at(-1);
  return (
    <ButtonBase
      onClick={onOpen}
      aria-current={open || undefined}
      sx={{
        ...{ display: "flex", width: "100%", gap: 1.25, px: 2, py: 1.25, textAlign: "left" },
        bgcolor: open ? "action.selected" : undefined,
        "&:hover": { bgcolor: "action.hover" },
      }}
    >
      <Face pubkey={c.people[0]} />
      <Box sx={{ flex: 1, minWidth: 0 }}>
        <Typography noWrap sx={{ fontSize: 14, fontWeight: c.unread ? 700 : 600 }}>
          <Title conversation={c} />
        </Typography>
        <Typography noWrap sx={{ fontSize: 13, color: "text.secondary" }}>
          {last && (secretIn(last.text) ? "Call" : last.text)}
        </Typography>
      </Box>
      {c.unread > 0 && (
        <Box
          aria-label={`${c.unread} new`}
          sx={{
            ...{ minWidth: 20, height: 20, px: 0.75, borderRadius: 10, fontSize: 12 },
            ...{ display: "grid", placeItems: "center" },
            ...{ bgcolor: "text.primary", color: "background.paper" },
          }}
        >
          {c.unread}
        </Box>
      )}
    </ButtonBase>
  );
}

function Thread({
  conversation: c,
  me,
  onBack,
}: {
  conversation: Conversation;
  me: string;
  onBack: () => void;
}) {
  const { send, markRead, accept, block } = useChatStore();
  const navigate = useNavigate();
  const draft = `${me}:${c.id}`;
  const [text, setText] = useState(drafts.get(draft) ?? "");
  useEffect(() => void drafts.set(draft, text), [draft, text]);
  const end = useRef<HTMLDivElement>(null);
  const last = c.messages.at(-1)?.id;
  useEffect(() => {
    markRead(c.id);
    end.current?.scrollIntoView?.({ block: "end" });
  }, [c.id, last, markRead]);

  const alone = c.people.length === 1 && c.people[0] === me;
  const group = c.people.length > 1;
  const write = (what: string) =>
    void send(c.people, what, group && c.messages.length === 0 ? c.name : undefined);
  const submit = () => {
    if (!text.trim()) return;
    write(text);
    setText("");
  };
  const call = () => {
    const secret = newSecret();
    write(`Join my call: ${meetLink(secret)}`);
    navigate(`/meet#${secret}`);
  };
  return (
    <Box sx={{ display: "flex", flexDirection: "column", flex: 1, minWidth: 0 }}>
      <Box
        sx={{
          ...{ display: "flex", alignItems: "center", gap: 1, px: 2, py: 1 },
          ...{ borderBottom: 1, borderColor: "divider" },
        }}
      >
        <IconButton
          size="small"
          aria-label="All chats"
          onClick={onBack}
          sx={{ display: { md: "none" } }}
        >
          <ArrowLeft size={18} />
        </IconButton>
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Typography component="h2" noWrap sx={{ fontWeight: 600 }}>
            <Title conversation={c} />
          </Typography>
          <Typography noWrap sx={{ fontSize: 12.5, color: "text.secondary" }}>
            {group ? <Title conversation={{ people: c.people }} /> : formatNpub(c.people[0])}
          </Typography>
        </Box>
        {!alone && !c.request && (
          <Button size="small" startIcon={<Video size={16} />} onClick={call}>
            Call
          </Button>
        )}
      </Box>
      <Box role="log" aria-label="Messages" sx={{ flex: 1, overflowY: "auto", px: 2, py: 2 }}>
        {c.messages.map((m, i) => (
          <Bubble
            key={m.id}
            message={m}
            mine={m.from === me}
            named={group && m.from !== me && c.messages[i - 1]?.from !== m.from}
          />
        ))}
        <div ref={end} />
      </Box>
      {c.request ? (
        <Box sx={{ p: 2, borderTop: 1, borderColor: "divider" }}>
          <Typography sx={{ fontSize: 14, mb: 1 }}>
            You haven’t written to them before. They don’t see whether you’ve read this.
          </Typography>
          <Button variant="contained" size="small" onClick={() => accept(c.id)}>
            Accept
          </Button>
          <Button
            size="small"
            color="error"
            sx={{ ml: 1 }}
            onClick={() => {
              block(c.messages[0].from);
              onBack();
            }}
          >
            Block <Name pubkey={c.messages[0].from} />
          </Button>
        </Box>
      ) : (
        <Box
          sx={{
            display: "flex",
            alignItems: "end",
            gap: 1,
            p: 1.5,
            borderTop: 1,
            borderColor: "divider",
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
      )}
    </Box>
  );
}

function Bubble({
  message: m,
  mine,
  named,
}: {
  message: ChatMessage;
  mine: boolean;
  named: boolean;
}) {
  const again = useChatStore((s) => s.again);
  const navigate = useNavigate();
  const secret = secretIn(m.text);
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
      {m.state && (
        <Typography
          role={m.state === "failed" ? "alert" : "status"}
          sx={{ fontSize: 12, color: m.state === "failed" ? "error.main" : "text.secondary" }}
        >
          {m.state === "sending" ? "Sending…" : "Not sent to everyone. "}
          {m.state === "failed" && (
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

function NewChat({
  me,
  onClose,
  onStart,
}: {
  me: string;
  onClose: () => void;
  onStart: (people: string[], name: string) => void;
}) {
  const [text, setText] = useState("");
  const [name, setName] = useState("");
  const words = text.split(/[\s,]+/).filter(Boolean);
  const keys = words.map(npubToHex);
  const people = [...new Set(keys.filter((k): k is string => !!k && k !== me))];
  const wrong = words.find((_, i) => !keys[i]);
  const problem = wrong
    ? `${wrong.slice(0, 24)} isn’t an npub.`
    : people.length > MAX_PEOPLE
      ? `A group can have up to ${MAX_PEOPLE + 1} people, with you.`
      : null;
  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="sm">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (people.length && !problem) onStart(people, name);
        }}
      >
        <DialogTitle sx={{ fontSize: 18 }}>New chat</DialogTitle>
        <DialogContent sx={{ display: "grid", gap: 2, pt: "8px !important" }}>
          <TextField
            autoFocus
            multiline
            label="Who with"
            placeholder="npub1…"
            value={text}
            onChange={(e) => setText(e.target.value)}
            error={!!problem}
            helperText={problem ?? "Their npub. For a group, add several, one per line."}
          />
          {people.length > 0 && !problem && (
            <Typography sx={{ fontSize: 14 }}>
              <Title conversation={{ people }} />
            </Typography>
          )}
          {people.length > 1 && (
            <>
              <TextField
                size="small"
                label="Group name (optional)"
                value={name}
                onChange={(e) => setName(e.target.value)}
                slotProps={{ htmlInput: { maxLength: 80 } }}
              />
              <Typography sx={{ fontSize: 13, color: "text.secondary" }}>
                Who’s in a group can’t be changed later. To add someone, start a new one.
              </Typography>
            </>
          )}
        </DialogContent>
        <DialogActions>
          <Button color="inherit" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="contained" disabled={!people.length || !!problem}>
            Start
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
