import {
  Box,
  Button,
  Chip,
  CircularProgress,
  IconButton,
  LinearProgress,
  TextField,
  Tooltip,
  Typography,
} from "@mui/material";
import { ArrowUp, Check, RotateCcw, Smartphone, Square, Terminal, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";

import { useAgentStore, type AgentItem } from "./agentStore";
import { savedHomeNode } from "./homeNodeLink";
import { isDesktopApp } from "./platform";

/** When the context is this full, suggest starting fresh. */
const FULL_AT = 0.6;

function StatusChip() {
  const status = useAgentStore((s) => s.status);
  const node = savedHomeNode();
  const color =
    status === "ready" || status === "working"
      ? "#0f9f6e"
      : status === "connecting"
        ? "#c27803"
        : "#a3a3a0";
  const label =
    status === "working"
      ? `Working on ${node?.name ?? "your computer"}`
      : status === "connecting"
        ? `Connecting to ${node?.name ?? "your computer"}…`
        : status === "offline"
          ? `${node?.name ?? "Your computer"} is unreachable · retrying`
          : status === "idle"
            ? "Not connected yet"
            : `On ${node?.name ?? "your computer"}`;
  return (
    <Chip
      size="small"
      label={label}
      icon={
        <Box
          component="span"
          sx={{ width: 8, height: 8, borderRadius: "50%", bgcolor: color, ml: "8px !important" }}
        />
      }
      sx={{ bgcolor: "action.hover" }}
    />
  );
}

function ContextMeter() {
  const usage = useAgentStore((s) => s.usage);
  const startFresh = useAgentStore((s) => s.startFresh);
  if (!usage || !usage.size) return null;
  const share = Math.min(1, usage.used / usage.size);
  const full = share >= FULL_AT;
  return (
    <Box sx={{ px: 2, pb: 1.5 }}>
      <Box sx={{ display: "flex", alignItems: "center", gap: 1, mb: 0.5 }}>
        <Typography variant="caption" color="text.secondary" sx={{ flex: 1 }}>
          {full
            ? "This conversation is getting long. Starting fresh keeps the agent quick and focused."
            : `Context ${Math.round(share * 100)}% used`}
        </Typography>
        {full && (
          <Button
            size="small"
            startIcon={<RotateCcw size={14} />}
            onClick={() => void startFresh()}
          >
            Start fresh
          </Button>
        )}
      </Box>
      <LinearProgress
        variant="determinate"
        value={share * 100}
        color={full ? "warning" : "primary"}
        sx={{ height: 4, borderRadius: 2 }}
      />
    </Box>
  );
}

function PermissionCard({ item }: { item: Extract<AgentItem, { kind: "permission" }> }) {
  const answer = useAgentStore((s) => s.answer);
  const once = item.options.find((o) => o.kind === "allow_once");
  const always = item.options.find((o) => o.kind === "allow_always");
  const reject =
    item.options.find((o) => o.kind === "reject_once") ??
    item.options.find((o) => o.kind === "reject_always");
  const answered = item.answer
    ? item.options.find((o) => o.optionId === item.answer)?.kind?.startsWith("allow")
      ? "Allowed"
      : "Denied"
    : null;
  return (
    <Box
      sx={{
        mx: 2,
        my: 1,
        p: 1.5,
        border: 1,
        borderColor: answered ? "divider" : "text.primary",
        borderRadius: 3,
        opacity: answered ? 0.65 : 1,
      }}
    >
      <Typography sx={{ fontWeight: 600, fontSize: 14.5 }}>{item.title}</Typography>
      {item.detail && (
        <Box
          component="code"
          sx={{
            display: "block",
            mt: 1,
            p: 1,
            borderRadius: 1.5,
            bgcolor: "action.hover",
            fontSize: 12.5,
            wordBreak: "break-all",
          }}
        >
          {item.detail}
        </Box>
      )}
      {answered ? (
        <Typography variant="caption" color="text.secondary" sx={{ display: "block", mt: 1 }}>
          {answered}
        </Typography>
      ) : (
        <Box sx={{ display: "flex", gap: 1, mt: 1.25 }}>
          {once && (
            <Button
              variant="contained"
              color="success"
              sx={{ flex: 1 }}
              onClick={() => answer(item.id, once.optionId)}
            >
              Allow once
            </Button>
          )}
          {always && (
            <Button
              variant="outlined"
              sx={{ flex: 1 }}
              onClick={() => answer(item.id, always.optionId)}
            >
              Always here
            </Button>
          )}
          <Button
            variant="outlined"
            color="inherit"
            onClick={() => answer(item.id, reject?.optionId ?? null)}
          >
            Deny
          </Button>
        </Box>
      )}
    </Box>
  );
}

function SendAgain({ text }: { text: string }) {
  const send = useAgentStore((s) => s.send);
  const status = useAgentStore((s) => s.status);
  const [sent, setSent] = useState(false);
  if (sent) return null;
  const reconnecting = status === "offline" || status === "connecting";
  return (
    <Button
      size="small"
      disabled={status !== "ready"}
      onClick={() => {
        setSent(true);
        void send(text);
      }}
      sx={{ display: "block", mx: "auto" }}
    >
      {reconnecting ? "Send again (reconnecting…)" : "Send again"}
    </Button>
  );
}

function Item({ item }: { item: AgentItem }) {
  switch (item.kind) {
    case "user":
      return (
        <Box sx={{ display: "flex", justifyContent: "flex-end", px: 2, py: 0.5 }}>
          <Box
            sx={{
              maxWidth: "85%",
              bgcolor: "text.primary",
              color: "background.paper",
              px: 1.5,
              py: 1,
              borderRadius: "14px 4px 14px 14px",
              whiteSpace: "pre-wrap",
              fontSize: 14.5,
            }}
          >
            {item.text}
          </Box>
        </Box>
      );
    case "agent":
      return (
        <Box sx={{ px: 2, py: 0.5 }}>
          <Box
            sx={{
              maxWidth: "92%",
              border: 1,
              borderStyle: "dashed",
              borderColor: "divider",
              px: 1.5,
              py: 1,
              borderRadius: "4px 14px 14px 14px",
              whiteSpace: "pre-wrap",
              fontSize: 14.5,
              lineHeight: 1.5,
            }}
          >
            {item.text}
          </Box>
        </Box>
      );
    case "thought":
      return null;
    case "tool": {
      const done = item.status === "completed";
      const failed = item.status === "failed";
      return (
        <Box
          sx={{
            mx: 2,
            my: 0.5,
            px: 1.25,
            py: 0.75,
            border: 1,
            borderColor: "divider",
            borderRadius: 2,
            display: "flex",
            alignItems: "center",
            gap: 1,
            fontSize: 13,
          }}
        >
          <Terminal size={14} />
          <Box sx={{ flex: 1, minWidth: 0 }}>
            <Box sx={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {item.title}
            </Box>
            {item.detail && item.detail !== item.title && (
              <Box
                component="code"
                sx={{
                  fontSize: 11.5,
                  color: "text.secondary",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                  display: "block",
                }}
              >
                {item.detail}
              </Box>
            )}
          </Box>
          {done ? (
            <Check size={14} color="#0f9f6e" />
          ) : failed ? (
            <X size={14} color="#e5484d" />
          ) : (
            <CircularProgress size={12} />
          )}
        </Box>
      );
    }
    case "permission":
      return <PermissionCard item={item} />;
    case "note":
      return (
        <Box sx={{ textAlign: "center", px: 3, py: 1 }}>
          <Typography variant="caption" color="text.secondary">
            {item.text}
          </Typography>
          {item.retry && <SendAgain text={item.retry} />}
        </Box>
      );
  }
}

const STARTERS = [
  "What changed in this project since yesterday?",
  "Run the tests and tell me what fails",
  "Summarise the open pull requests",
];

export function AgentPage() {
  const { status, problem, items, connect, send, stop } = useAgentStore();
  const [text, setText] = useState("");
  const bottom = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();
  const node = savedHomeNode();

  useEffect(() => {
    void connect();
  }, [connect]);
  useEffect(() => {
    bottom.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [items]);

  const submit = () => {
    const t = text;
    setText("");
    void send(t);
  };

  if (status === "unpaired")
    return (
      <Box sx={{ maxWidth: 440, mx: "auto", px: 3, py: 8, textAlign: "center" }}>
        <Typography variant="h5" sx={{ fontWeight: 600, mb: 1 }}>
          Connect to your computer
        </Typography>
        <Typography color="text.secondary" sx={{ mb: 3 }}>
          Your agent runs on your computer. Connect this device to use it from here.
        </Typography>
        <Button
          variant="contained"
          size="large"
          onClick={() => navigate(isDesktopApp() ? "/devices" : "/pair")}
        >
          Connect to my computer
        </Button>
      </Box>
    );

  return (
    <Box
      sx={{
        display: "flex",
        flexDirection: "column",
        height: "100%",
        minHeight: 0,
        maxWidth: 760,
        mx: "auto",
        width: "100%",
      }}
    >
      <Box
        sx={{
          px: 2,
          pt: 2,
          pb: 1,
          display: "flex",
          alignItems: "center",
          gap: 1,
          flexWrap: "wrap",
        }}
      >
        <Typography variant="h6" sx={{ fontWeight: 600, flex: 1 }}>
          Your agent
        </Typography>
        <StatusChip />
        {isDesktopApp() && (
          <Button
            size="small"
            startIcon={<Smartphone size={15} />}
            onClick={() => navigate("/devices")}
          >
            Connect your phone
          </Button>
        )}
        <Tooltip title="Start fresh: a new conversation with an empty context">
          <span>
            <IconButton
              size="small"
              disabled={status !== "ready"}
              onClick={() => void useAgentStore.getState().startFresh()}
            >
              <RotateCcw size={16} />
            </IconButton>
          </span>
        </Tooltip>
      </Box>
      <ContextMeter />

      <Box sx={{ flex: 1, minHeight: 0, overflowY: "auto", py: 1 }}>
        {items.length === 0 && status !== "offline" && (
          <Box sx={{ px: 3, py: 4, textAlign: "center" }}>
            <Typography color="text.secondary" sx={{ mb: 2 }}>
              {status === "connecting"
                ? `Connecting to ${node?.name ?? "your computer"}…`
                : `Ask your agent to do something on ${node?.name ?? "your computer"}. It will ask before running commands.`}
            </Typography>
            {status === "ready" &&
              STARTERS.map((s) => (
                <Chip
                  key={s}
                  label={s}
                  onClick={() => void send(s)}
                  sx={{ m: 0.5 }}
                  variant="outlined"
                />
              ))}
          </Box>
        )}
        {items.map((it) => (
          <Item key={it.id} item={it} />
        ))}
        {status === "offline" && (
          <Box
            sx={{
              mx: 2,
              my: 2,
              p: 1.5,
              borderRadius: 2,
              bgcolor: "#fff7e6",
              color: "#7a5300",
              border: 1,
              borderColor: "#f1dfb8",
            }}
          >
            <Typography sx={{ fontSize: 14 }}>{problem}</Typography>
            <Button size="small" sx={{ mt: 1 }} onClick={() => void connect()}>
              Try again
            </Button>
          </Box>
        )}
        <div ref={bottom} />
      </Box>

      <Box
        sx={{
          p: 1.5,
          borderTop: 1,
          borderColor: "divider",
          display: "flex",
          gap: 1,
          alignItems: "flex-end",
        }}
      >
        <TextField
          fullWidth
          multiline
          maxRows={6}
          size="small"
          placeholder="Ask your agent…"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              submit();
            }
          }}
          sx={{ "& .MuiOutlinedInput-root": { borderRadius: 5 } }}
        />
        {status === "working" ? (
          <IconButton onClick={stop} sx={{ bgcolor: "action.selected" }} aria-label="Stop">
            <Square size={16} />
          </IconButton>
        ) : (
          <IconButton
            onClick={submit}
            disabled={!text.trim() || status === "connecting"}
            sx={{
              bgcolor: "text.primary",
              color: "background.paper",
              "&:hover": { bgcolor: "text.secondary" },
            }}
            aria-label="Send"
          >
            <ArrowUp size={18} />
          </IconButton>
        )}
      </Box>
    </Box>
  );
}
