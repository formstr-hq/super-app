import {
  Box,
  Button,
  ButtonBase,
  Chip,
  CircularProgress,
  IconButton,
  LinearProgress,
  TextField,
  Tooltip,
  Typography,
} from "@mui/material";
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronRight,
  Clock,
  File,
  MessagesSquare,
  MonitorSmartphone,
  Paperclip,
  SquarePen,
  Square,
  Terminal,
  Volume2,
  X,
} from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";

import type { ChatAttachment, FormAnswer, FormField } from "../ai/acp/acpClient";
import { isSendKey, SEND_HINT } from "../lib/sendKey";

import { AddToProject, projectNames } from "./AddToProject";
import { useAgentPlace, useNewConversation } from "./AgentMenu";
import { useAgentStore, type AgentItem } from "./agentStore";
import {
  attachmentFromFile,
  attachmentSize,
  MAX_CHAT_ATTACHMENTS,
  MAX_CHAT_ATTACHMENT_TOTAL,
} from "./chatAttachments";
import { ConnectionDetails } from "./ConnectionDetails";
import { ROUTE_LABEL, useConnectionStats } from "./connectionStats";
import { ConversationList, folderName } from "./ConversationList";
import { ConversationTabs } from "./ConversationTabs";
import { savedHomeNode } from "./homeNodeLink";
import { KarmMark } from "./KarmMark";
import { ConnectPrompt, KarmTabs } from "./KarmScreen";
import { Markdown } from "./Markdown";
import { MessageMedia } from "./MessageMedia";
import { OptionPicker } from "./OptionPicker";
import { troubleLabel } from "./trouble";
import { partsOf } from "./voice/spokenReply";
import { TalkButton, VoiceBar } from "./voice/VoiceBar";
import { onStandby, useVoiceStore } from "./voice/voiceStore";

/** When the context is this full, suggest a new conversation. */
const FULL_AT = 0.6;

/** Files picked for each tab, kept while moving around Karm (not across reloads). */
const pickedFiles = new Map<string, ChatAttachment[]>();

/** Is the conversation on screen busy, here or on another device? */
function useBusy(): boolean {
  const status = useAgentStore((s) => s.status);
  const sessionId = useAgentStore((s) => s.sessionId);
  const live = useAgentStore((s) => s.live);
  return status === "working" || !!live.find((l) => l.sessionId === sessionId)?.busy;
}

/** Which way replies are arriving, in two words. */
function useRoute(): string | null {
  const last = useConnectionStats((s) => s.last);
  const relays = useConnectionStats((s) => s.relays);
  if (!last) return null;
  const kind = relays[last.url]?.kind;
  if (kind === "public") {
    try {
      return `via ${new URL(last.url).host}`;
    } catch {
      return "via a relay";
    }
  }
  return kind === "home-network" ? "direct" : kind ? ROUTE_LABEL[kind].toLowerCase() : null;
}

function StatusChip({ onClick }: { onClick: () => void }) {
  const status = useAgentStore((s) => s.status);
  const trouble = useAgentStore((s) => s.trouble);
  const busy = useBusy();
  const route = useRoute();
  const node = savedHomeNode();
  const name = node?.name ?? "your computer";
  const color = trouble
    ? "#a3a3a0"
    : status === "ready" || status === "working"
      ? "#0f9f6e"
      : status === "connecting"
        ? "#c27803"
        : "#a3a3a0";
  const label = trouble
    ? troubleLabel(trouble, name)
    : status === "connecting"
      ? `Connecting to ${name}…`
      : status === "offline"
        ? "The agent couldn't start · retrying"
        : status === "idle"
          ? "Not connected yet"
          : `${busy ? "Working on" : "On"} ${name}${route ? ` · ${route}` : ""}`;
  return (
    <Chip
      size="small"
      label={label}
      onClick={onClick}
      title="Connection details"
      icon={
        <Box
          component="span"
          sx={{ width: 8, height: 8, borderRadius: "50%", bgcolor: color, ml: "8px !important" }}
        />
      }
      sx={{ bgcolor: "action.hover", maxWidth: "100%" }}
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
    <Box sx={{ px: 2, pb: 1 }}>
      <Box sx={{ display: "flex", alignItems: "center", gap: 1, mb: 0.5 }}>
        <Typography variant="caption" color="text.secondary" sx={{ flex: 1 }}>
          {full
            ? "This conversation is getting long. A new one keeps the agent quick and focused."
            : `Context ${Math.round(share * 100)}% used`}
          {usage.costUsd ? ` · $${usage.costUsd.toFixed(2)}` : ""}
        </Typography>
        {full && (
          <Button
            size="small"
            startIcon={<SquarePen size={14} />}
            onClick={() => void startFresh()}
          >
            New conversation
          </Button>
        )}
      </Box>
      <LinearProgress
        variant="determinate"
        value={share * 100}
        color={full ? "warning" : "primary"}
        sx={{ height: 3, borderRadius: 2 }}
      />
    </Box>
  );
}

function PermissionCard({ item }: { item: Extract<AgentItem, { kind: "permission" }> }) {
  const answer = useAgentStore((s) => s.answer);
  // Without a connection an answer goes nowhere; it's asked again after.
  const offline = useAgentStore((s) => s.status === "offline" || s.status === "connecting");
  const once = item.options.find((o) => o.kind === "allow_once");
  const always = item.options.find((o) => o.kind === "allow_always");
  const reject =
    item.options.find((o) => o.kind === "reject_once") ??
    item.options.find((o) => o.kind === "reject_always");
  const answered = item.answer
    ? (item.options.find((o) => o.optionId === item.answer)?.kind?.startsWith("allow")
        ? "Allowed"
        : "Denied") + (item.by ? ` on ${item.by}` : "")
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
              disabled={offline}
              sx={{ flex: 1 }}
              onClick={() => answer(item.id, once.optionId)}
            >
              Allow once
            </Button>
          )}
          {always && (
            <Button
              variant="outlined"
              disabled={offline}
              sx={{ flex: 1 }}
              onClick={() => answer(item.id, always.optionId)}
            >
              Always here
            </Button>
          )}
          <Button
            variant="outlined"
            color="inherit"
            disabled={offline}
            onClick={() => answer(item.id, reject?.optionId ?? null)}
          >
            Deny
          </Button>
        </Box>
      )}
    </Box>
  );
}

function answerSummary(
  item: Extract<AgentItem, { kind: "question" }>,
  answer: FormAnswer | null,
): string {
  if (answer === null) return "Dismissed";
  const parts = item.fields.flatMap((field) => {
    const otherKey = field.otherKey ?? `${field.key}_custom`;
    const other = answer[otherKey];
    const value = answer[field.key];
    if (field.kind === "choice") {
      if (!field.multiple && typeof other === "string" && other.trim()) return [other.trim()];
      const values = Array.isArray(value) ? value : typeof value === "string" ? [value] : [];
      const labels = values.map((v) => field.options?.find((o) => o.value === v)?.label ?? v);
      if (typeof other === "string" && other.trim()) labels.push(other.trim());
      return labels;
    }
    if (field.kind === "boolean") return typeof value === "boolean" ? [value ? "Yes" : "No"] : [];
    if (field.kind === "number")
      return typeof value === "number" || (typeof value === "string" && value.trim())
        ? [String(value)]
        : [];
    return typeof value === "string" && value.trim() ? [value.trim()] : [];
  });
  return parts.length ? parts.join(" · ") : "Answered";
}

function QuestionCard({ item }: { item: Extract<AgentItem, { kind: "question" }> }) {
  const answerQuestion = useAgentStore((s) => s.answerQuestion);
  const offline = useAgentStore((s) => s.status === "offline" || s.status === "connecting");
  const [values, setValues] = useState<Record<string, string | string[] | boolean>>({});
  const answered = item.answer !== undefined;
  const otherText = (field: FormField) => {
    const v = values[field.otherKey ?? `${field.key}_custom`];
    return typeof v === "string" ? v : "";
  };
  const picked = (field: FormField) => values[field.key];
  const isPicked = (field: FormField, value: string) => {
    const current = picked(field);
    return field.multiple ? Array.isArray(current) && current.includes(value) : current === value;
  };
  const toggle = (field: FormField, value: string) => {
    setValues((prev) => {
      if (!field.multiple) return { ...prev, [field.key]: value };
      const current = Array.isArray(prev[field.key]) ? [...(prev[field.key] as string[])] : [];
      const i = current.indexOf(value);
      if (i >= 0) current.splice(i, 1);
      else current.push(value);
      return { ...prev, [field.key]: current };
    });
  };
  const numberValue = (field: FormField): number | null => {
    const current = picked(field);
    if (typeof current !== "string" || !current.trim()) return null;
    const n = Number(current.trim());
    if (!Number.isFinite(n)) return null;
    if (field.integer && !Number.isInteger(n)) return null;
    return n;
  };
  const answeredField = (field: FormField) => {
    if (field.kind === "choice") {
      const current = picked(field);
      const has = field.multiple
        ? Array.isArray(current) && current.length > 0
        : typeof current === "string" && current.length > 0;
      return has || otherText(field).trim().length > 0;
    }
    if (field.kind === "boolean") return typeof picked(field) === "boolean";
    if (field.kind === "number") return numberValue(field) !== null;
    const current = picked(field);
    return typeof current === "string" && current.trim().length > 0;
  };
  const requiredFields = item.fields.filter((field) => field.required);
  const complete =
    item.fields.length === 0 ||
    (requiredFields.every(answeredField) &&
      (requiredFields.length > 0 || item.fields.some(answeredField)));
  const submit = () => {
    const content: FormAnswer = {};
    for (const field of item.fields) {
      const current = values[field.key];
      if (field.kind === "choice") {
        if (field.multiple) {
          if (Array.isArray(current) && current.length > 0) content[field.key] = current;
        } else if (typeof current === "string" && current) content[field.key] = current;
        const other = otherText(field).trim();
        if (other) content[field.otherKey ?? `${field.key}_custom`] = other;
      } else if (field.kind === "boolean") {
        if (typeof current === "boolean") content[field.key] = current;
      } else if (field.kind === "number") {
        const n = numberValue(field);
        if (n !== null) content[field.key] = n;
      } else if (typeof current === "string" && current.trim()) {
        content[field.key] = current.trim();
      }
    }
    answerQuestion(item.id, content);
  };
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
      <Typography sx={{ fontWeight: 600, fontSize: 14.5 }}>{item.message}</Typography>
      {answered ? (
        <Typography variant="caption" color="text.secondary" sx={{ display: "block", mt: 1 }}>
          {answerSummary(item, item.answer ?? null)}
          {item.by ? ` on ${item.by}` : ""}
        </Typography>
      ) : (
        <>
          {item.fields.map((field) => (
            <Box key={field.key} sx={{ mt: 1.25 }}>
              {(field.title || field.description) && (
                <Box sx={{ mb: 0.75 }}>
                  {field.title && (
                    <Typography sx={{ fontWeight: 600, fontSize: 13.5 }}>{field.title}</Typography>
                  )}
                  {field.description && (
                    <Typography sx={{ fontSize: 14, whiteSpace: "pre-wrap" }}>
                      {field.description}
                    </Typography>
                  )}
                </Box>
              )}
              {field.kind === "choice" && (
                <Box sx={{ display: "flex", flexDirection: "column", gap: 0.75 }}>
                  {(field.options ?? []).map((option) => {
                    const on = isPicked(field, option.value);
                    return (
                      <ButtonBase
                        key={option.value}
                        disabled={offline}
                        onClick={() => toggle(field, option.value)}
                        sx={{
                          display: "flex",
                          alignItems: "flex-start",
                          gap: 1.25,
                          width: "100%",
                          px: 1.25,
                          py: 1,
                          textAlign: "left",
                          border: 1,
                          borderColor: on ? "text.primary" : "divider",
                          borderRadius: 2,
                          bgcolor: on ? "action.selected" : "transparent",
                        }}
                      >
                        <Box
                          sx={{
                            width: 16,
                            height: 16,
                            mt: "2px",
                            flexShrink: 0,
                            border: 1.5,
                            borderColor: on ? "text.primary" : "text.secondary",
                            borderRadius: field.multiple ? 0.75 : "50%",
                            display: "grid",
                            placeItems: "center",
                          }}
                        >
                          {on && <Check size={11} />}
                        </Box>
                        <Box sx={{ flex: 1, minWidth: 0 }}>
                          <Typography sx={{ fontSize: 14, fontWeight: on ? 600 : 500 }}>
                            {option.label}
                          </Typography>
                          {option.description && (
                            <Typography sx={{ fontSize: 12.5, color: "text.secondary" }}>
                              {option.description}
                            </Typography>
                          )}
                        </Box>
                      </ButtonBase>
                    );
                  })}
                </Box>
              )}
              {field.kind === "boolean" && (
                <Box sx={{ display: "flex", gap: 1 }}>
                  {[true, false].map((value) => {
                    const on = picked(field) === value;
                    return (
                      <Button
                        key={String(value)}
                        variant={on ? "contained" : "outlined"}
                        color="inherit"
                        disabled={offline}
                        onClick={() => setValues((prev) => ({ ...prev, [field.key]: value }))}
                        sx={{ flex: 1 }}
                      >
                        {value ? "Yes" : "No"}
                      </Button>
                    );
                  })}
                </Box>
              )}
              {(field.kind === "text" || field.kind === "number") && (
                <TextField
                  fullWidth
                  size="small"
                  type={field.kind === "number" ? "number" : "text"}
                  disabled={offline}
                  value={typeof picked(field) === "string" ? (picked(field) as string) : ""}
                  slotProps={{
                    htmlInput:
                      field.kind === "number" ? { step: field.integer ? 1 : "any" } : undefined,
                  }}
                  onChange={(e) => setValues((prev) => ({ ...prev, [field.key]: e.target.value }))}
                  sx={{ "& .MuiOutlinedInput-root": { borderRadius: 2 } }}
                />
              )}
              {field.allowOther && (
                <TextField
                  fullWidth
                  size="small"
                  disabled={offline}
                  placeholder="Type your own answer"
                  value={otherText(field)}
                  onChange={(e) =>
                    setValues((prev) => ({
                      ...prev,
                      [field.otherKey ?? `${field.key}_custom`]: e.target.value,
                    }))
                  }
                  sx={{ mt: 1, "& .MuiOutlinedInput-root": { borderRadius: 2 } }}
                />
              )}
            </Box>
          ))}
          <Box sx={{ display: "flex", gap: 1, mt: 1.25 }}>
            <Button
              variant="contained"
              disabled={offline || !complete}
              sx={{ flex: 1 }}
              onClick={submit}
            >
              {item.fields.length ? "Send answer" : "Continue"}
            </Button>
            <Button
              variant="outlined"
              color="inherit"
              disabled={offline}
              onClick={() => answerQuestion(item.id, null)}
            >
              Dismiss
            </Button>
          </Box>
        </>
      )}
    </Box>
  );
}

/** Under a message that isn't on the computer yet. */
function Unsent({ id, state }: { id: string; state: "sending" | "waiting" | "ask" }) {
  const sendWaiting = useAgentStore((s) => s.sendWaiting);
  if (state === "sending") return null; // usually over before you'd read it
  return (
    <Box
      sx={{
        display: "flex",
        alignItems: "center",
        gap: 0.5,
        mt: 0.25,
        fontSize: 12,
        color: "text.secondary",
      }}
    >
      {state === "waiting" ? (
        <>
          <Clock size={12} /> Waiting to send
        </>
      ) : (
        <>
          Not sent. Send it here now?
          <Button size="small" onClick={() => sendWaiting(id, true)}>
            Send
          </Button>
          <Button size="small" color="inherit" onClick={() => sendWaiting(id, false)}>
            Discard
          </Button>
        </>
      )}
    </Box>
  );
}

function SendAgain({ text, attachments }: { text: string; attachments?: ChatAttachment[] }) {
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
        send(text, attachments?.length ? { attachments } : undefined);
      }}
      sx={{ display: "block", mx: "auto" }}
    >
      {reconnecting ? "Send again (reconnecting…)" : "Send again"}
    </Button>
  );
}

/** The agent's reasoning, folded away: a glance says it's thinking, a tap shows how. */
function Thought({ text, active }: { text: string; active: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <Box sx={{ px: 2, py: 0.25 }}>
      <ButtonBase
        onClick={() => setOpen((o) => !o)}
        sx={{ fontSize: 13, color: "text.secondary", gap: 0.5, borderRadius: 1, px: 0.5 }}
      >
        <ChevronRight
          size={14}
          style={{ transform: open ? "rotate(90deg)" : undefined, transition: "transform .15s" }}
        />
        {active ? <ThinkingDots label="Thinking" /> : "Thought"}
      </ButtonBase>
      {open && (
        <Box
          sx={{
            ml: 2.5,
            mt: 0.5,
            pl: 1.25,
            borderLeft: 2,
            borderColor: "divider",
            color: "text.secondary",
            fontSize: 13,
            whiteSpace: "pre-wrap",
          }}
        >
          {text}
        </Box>
      )}
    </Box>
  );
}

function ThinkingDots({ label }: { label: string }) {
  return (
    <Box component="span" sx={{ display: "inline-flex", alignItems: "center", gap: 0.75 }}>
      {label}
      <Box
        component="span"
        aria-hidden
        sx={{
          display: "inline-flex",
          gap: "3px",
          "& span": {
            width: 4,
            height: 4,
            borderRadius: "50%",
            bgcolor: "text.secondary",
            animation: "karmDot 1.2s infinite ease-in-out",
          },
          "& span:nth-of-type(2)": { animationDelay: ".15s" },
          "& span:nth-of-type(3)": { animationDelay: ".3s" },
          "@keyframes karmDot": {
            "0%, 80%, 100%": { opacity: 0.25, transform: "translateY(0)" },
            "40%": { opacity: 1, transform: "translateY(-2px)" },
          },
        }}
      >
        <span />
        <span />
        <span />
      </Box>
    </Box>
  );
}

/** What was, or would be, read aloud in conversation mode. */
function Spoken({ text }: { text: string }) {
  return (
    <Box sx={{ display: "flex", gap: 1, my: 0.75, fontSize: 14.5, lineHeight: 1.55 }}>
      <Box component="span" title="Read aloud" sx={{ color: "text.secondary", pt: "3px" }}>
        <Volume2 size={15} />
      </Box>
      <Box sx={{ minWidth: 0, overflowWrap: "anywhere" }}>{text}</Box>
    </Box>
  );
}

function AttachmentChip({ attachment }: { attachment: ChatAttachment }) {
  const preview =
    attachment.kind === "image" && attachment.data
      ? `data:${attachment.mime || "image/png"};base64,${attachment.data}`
      : null;
  if (preview)
    return (
      <Box
        component="img"
        src={preview}
        alt={attachment.name}
        title={attachment.name}
        sx={{
          display: "block",
          maxWidth: 220,
          maxHeight: 180,
          borderRadius: 2,
          border: 1,
          borderColor: "divider",
          objectFit: "contain",
          bgcolor: "action.hover",
        }}
      />
    );
  return (
    <Box
      sx={{
        display: "flex",
        alignItems: "center",
        gap: 0.75,
        maxWidth: 220,
        px: 1.125,
        py: 0.75,
        border: 1,
        borderColor: "divider",
        borderRadius: 2,
        bgcolor: "background.paper",
      }}
    >
      <File size={16} />
      <Box sx={{ minWidth: 0 }}>
        <Typography noWrap sx={{ fontSize: 12.5 }}>
          {attachment.name}
        </Typography>
        {attachment.size > 0 && (
          <Typography sx={{ fontSize: 11, color: "text.secondary" }}>
            {attachmentSize(attachment.size)}
          </Typography>
        )}
      </Box>
    </Box>
  );
}

function Item({ item, last, busy }: { item: AgentItem; last: boolean; busy: boolean }) {
  const queued = useAgentStore((s) => {
    if (item.kind !== "user") return false;
    const live = s.live.find((l) => l.sessionId === s.sessionId);
    return !!live?.queued?.includes(item.id);
  });
  const sendNow = useAgentStore((s) => s.sendNow);
  switch (item.kind) {
    case "user":
      return (
        <Box
          sx={{
            display: "flex",
            flexDirection: "column",
            alignItems: "flex-end",
            px: 2,
            py: 0.5,
          }}
        >
          {!!item.attachments?.length && (
            <Box
              aria-label="Attachments"
              sx={{
                display: "flex",
                flexWrap: "wrap",
                justifyContent: "flex-end",
                gap: 0.75,
                maxWidth: "85%",
                mb: item.text ? 0.75 : 0,
              }}
            >
              {item.attachments.map((a) => (
                <AttachmentChip key={a.id} attachment={a} />
              ))}
            </Box>
          )}
          {item.text && (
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
                overflowWrap: "anywhere",
              }}
            >
              {item.text}
            </Box>
          )}
          {item.from && (
            <Typography sx={{ fontSize: 11, color: "text.secondary", mt: 0.25 }}>
              from {item.from}
            </Typography>
          )}
          {item.unsent && <Unsent id={item.id} state={item.unsent} />}
          {queued && (
            <Box
              sx={{
                display: "flex",
                alignItems: "center",
                gap: 0.5,
                mt: 0.25,
                fontSize: 12,
                color: "text.secondary",
              }}
            >
              <Clock size={12} /> Queued
              <Button
                size="small"
                title="Interrupt what the agent is doing and send this now"
                onClick={() => void sendNow(item.id)}
                sx={{ fontSize: 11, minWidth: 0, px: 0.75, py: 0.25, lineHeight: 1.2 }}
              >
                Send now
              </Button>
            </Box>
          )}
        </Box>
      );
    case "agent":
      return (
        <Box sx={{ px: 2, py: 0.5 }}>
          <Box sx={{ maxWidth: "100%", px: 0.5 }}>
            {partsOf(item.text).map((part, i) =>
              part.spoken ? (
                <Spoken key={i} text={part.text} />
              ) : (
                <Markdown key={i} text={part.text} />
              ),
            )}
            {/* Once it's all there: half a path names nothing. */}
            {!(last && busy) && <MessageMedia text={item.text} />}
          </Box>
        </Box>
      );
    case "thought":
      return <Thought text={item.text} active={last && busy} />;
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
          ) : busy ? (
            <CircularProgress size={12} />
          ) : null}
        </Box>
      );
    }
    case "permission":
      return <PermissionCard item={item} />;
    case "question":
      return <QuestionCard item={item} />;
    case "note":
      return (
        <Box sx={{ textAlign: "center", px: 3, py: 1 }}>
          <Typography variant="caption" color="text.secondary">
            {item.text}
          </Typography>
          {item.retry !== undefined && (
            <SendAgain text={item.retry} attachments={item.retryAttachments} />
          )}
        </Box>
      );
  }
}

const STARTERS = [
  "What changed in this project since yesterday?",
  "Run the tests and tell me what fails",
  "Summarise the open pull requests",
];

/** Starting a conversation can take a while (an agent loading a local model…): say so. */
function Starting() {
  const starting = useAgentStore((s) => s.starting);
  const [, tick] = useState(0);
  useEffect(() => {
    if (!starting) return;
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [starting]);
  if (!starting) return null;
  const secs = Math.round((Date.now() - starting.since) / 1000);
  return (
    <Box sx={{ px: 3, py: 3, textAlign: "center", color: "text.secondary", fontSize: 13.5 }}>
      <ThinkingDots label={`Starting ${starting.name}`} />
      {secs >= 15 && (
        <Typography sx={{ fontSize: 12.5, mt: 1.5, maxWidth: 420, mx: "auto" }}>
          Still starting after {secs}s. It may be loading a local model, or waiting on something on
          your computer. You can keep waiting, or start a conversation with another agent.
        </Typography>
      )}
    </Box>
  );
}

/** Slash commands the agent offers, shown while typing "/…". */
function CommandHints({ text, onPick }: { text: string; onPick: (cmd: string) => void }) {
  const commands = useAgentStore((s) => s.commands);
  const match = /^\/(\S*)$/.exec(text);
  if (!match || !commands.length) return null;
  const q = match[1].toLowerCase();
  const list = commands.filter((c) => c.name.toLowerCase().startsWith(q)).slice(0, 8);
  if (!list.length) return null;
  return (
    <Box
      sx={{
        mx: 1.5,
        mb: 0.5,
        border: 1,
        borderColor: "divider",
        borderRadius: 2,
        overflow: "hidden",
        maxHeight: 260,
        overflowY: "auto",
      }}
    >
      {list.map((c) => (
        <ButtonBase
          key={c.name}
          onClick={() => onPick(`/${c.name} `)}
          sx={{
            display: "flex",
            justifyContent: "flex-start",
            alignItems: "baseline",
            gap: 1,
            width: "100%",
            px: 1.5,
            py: 0.75,
            textAlign: "left",
            "&:hover": { bgcolor: "action.hover" },
          }}
        >
          <Box component="code" sx={{ fontSize: 13, fontWeight: 600 }}>
            /{c.name}
          </Box>
          <Typography noWrap sx={{ fontSize: 12.5, color: "text.secondary", minWidth: 0 }}>
            {c.description}
          </Typography>
        </ButtonBase>
      ))}
    </Box>
  );
}

export function AgentPage() {
  const status = useAgentStore((s) => s.status);
  const problem = useAgentStore((s) => s.problem);
  const items = useAgentStore((s) => s.items);
  const loading = useAgentStore((s) => s.loading);
  const options = useAgentStore((s) => s.options);
  const sessions = useAgentStore((s) => s.sessions);
  const sessionId = useAgentStore((s) => s.sessionId);
  const cwd = useAgentStore((s) => s.cwd);
  const starting = useAgentStore((s) => s.starting);
  const about = useAgentStore((s) => s.about);
  const projects = useAgentStore((s) => s.projects);
  const agentId = useAgentStore((s) => s.agent);
  const tabs = useAgentStore((s) => s.tabs);
  const activeTabKey = useAgentStore((s) => s.activeTabKey);
  const setDraft = useAgentStore((s) => s.setDraft);
  const activeTab = tabs.find((t) => t.key === activeTabKey);
  const agentPlace = useAgentPlace(agentId);
  const fresh = useNewConversation();
  const { connect, retryNow, send, stop } = useAgentStore.getState();
  const busy = useBusy();
  const talking = useVoiceStore((s) => s.phase !== "off" && !onStandby(s));
  const [text, setText] = useState(activeTab?.draft ?? "");
  const [attachments, setAttachments] = useState<ChatAttachment[]>(() =>
    activeTabKey ? (pickedFiles.get(activeTabKey) ?? []) : [],
  );
  const [attachProblem, setAttachProblem] = useState<string | null>(null);
  const [attaching, setAttaching] = useState(false);
  const [listOpen, setListOpen] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const navigate = useNavigate();
  const node = savedHomeNode();

  useEffect(() => {
    void connect();
  }, [connect]);

  // Never taking down what you say where you can't see it.
  useEffect(() => () => useVoiceStore.getState().leave(), []);

  // It replied while you were on another page; now you see it.
  const unseen = useAgentStore((s) => {
    const tab = s.tabs.find((t) => t.key === s.activeTabKey);
    return tab?.unread ? tab.sessionId : null;
  });
  useEffect(() => {
    if (unseen) useAgentStore.getState().markRead([unseen]);
  }, [unseen]);

  // Each tab keeps its own unsent text. Picked files belong to the tab they were picked in.
  useEffect(() => {
    const state = useAgentStore.getState();
    setText(state.tabs.find((t) => t.key === state.activeTabKey)?.draft ?? "");
    setAttachments(activeTabKey ? (pickedFiles.get(activeTabKey) ?? []) : []);
    setAttachProblem(null);
  }, [activeTabKey]);

  const updateAttachments = (
    update: ChatAttachment[] | ((shown: ChatAttachment[]) => ChatAttachment[]),
  ) => {
    setAttachments((shown) => {
      const next = typeof update === "function" ? update(shown) : update;
      if (activeTabKey) {
        if (next.length) pickedFiles.set(activeTabKey, next);
        else pickedFiles.delete(activeTabKey);
      }
      return next;
    });
  };

  // Open at the latest message and follow new ones, unless you've scrolled up to read.
  const pinned = useRef(true);
  const lastTop = useRef(0);
  const [away, setAway] = useState(false);
  const toLatest = () => {
    pinned.current = true;
    setAway(false);
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  };
  useLayoutEffect(toLatest, [sessionId, loading]);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [items, busy]);
  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    const up = el.scrollTop < lastTop.current;
    lastTop.current = el.scrollTop;
    // Only scrolling up lets go: text arriving also puts the end further away.
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 80) pinned.current = true;
    else if (up && !loading) pinned.current = false;
    setAway(!pinned.current);
  };

  const title = useMemo(() => {
    const listed = sessions?.find((s) => s.sessionId === sessionId)?.title?.trim();
    const fromTab = activeTab?.title?.trim();
    const first = items.find((it) => it.kind === "user");
    if (listed) return listed;
    if (fromTab) return fromTab;
    if (!first) return "New conversation";
    return first.text.trim().slice(0, 80) || first.attachments?.[0]?.name || "New conversation";
  }, [sessions, sessionId, items, activeTab]);
  const folder =
    cwd ??
    sessions?.find((s) => s.sessionId === sessionId)?.cwd ??
    (node?.cwd && node.cwd !== "." ? node.cwd : null);

  const submit = () => {
    const spoken = text;
    const t = text.trim();
    if (!t && !attachments.length) return;
    const files = attachments;
    setText("");
    setDraft("");
    updateAttachments([]);
    setAttachProblem(null);
    pinned.current = true;
    if (talking && !files.length) useVoiceStore.getState().type(spoken);
    else send(t, files.length ? { attachments: files } : undefined);
  };

  const pickFiles = async (picked: File[]) => {
    setAttachProblem(null);
    if (!picked.length) return;
    setAttaching(true);
    try {
      const next: ChatAttachment[] = [];
      const problems: string[] = [];
      let total = attachments.reduce((sum, a) => sum + a.size, 0);
      let count = attachments.length;
      for (const file of picked) {
        if (count >= MAX_CHAT_ATTACHMENTS) {
          problems.push(`Attach at most ${MAX_CHAT_ATTACHMENTS} files in one message.`);
          break;
        }
        try {
          const attachment = await attachmentFromFile(file);
          if (total + attachment.size > MAX_CHAT_ATTACHMENT_TOTAL) {
            problems.push("Those files are too large together. Attach up to 20 MB at once.");
            continue;
          }
          total += attachment.size;
          count++;
          next.push(attachment);
        } catch (e) {
          problems.push((e as Error)?.message ?? "That file couldn't be attached.");
        }
      }
      if (next.length) updateAttachments((shown) => [...shown, ...next]);
      if (problems.length) setAttachProblem([...new Set(problems)].join(" "));
    } finally {
      setAttaching(false);
    }
  };

  if (status === "unpaired") return <ConnectPrompt />;

  const last = items[items.length - 1];
  // Shown for as long as the agent is on it, also under text it has written:
  // Claude Code often writes a line, then thinks or prepares a step in silence.
  const typing =
    busy &&
    !loading &&
    last?.kind !== "thought" && // shows its own dots
    !(last?.kind === "user" && (last.unsent === "waiting" || last.unsent === "ask")) &&
    !(last?.kind === "permission" && !last.answer) &&
    !(last?.kind === "question" && last.answer === undefined);
  const ready = status === "ready" || status === "working";
  const asking = items.some(
    (it) =>
      (it.kind === "permission" && !it.answer) ||
      (it.kind === "question" && it.answer === undefined),
  );
  const inProjects = sessionId ? projectNames(projects, sessionId) : [];

  return (
    <Box
      sx={{
        display: "flex",
        flexDirection: "column",
        height: "100%",
        minHeight: 0,
        width: "100%",
      }}
    >
      <ConversationTabs
        onNew={(anchor) => fresh.start(anchor, cwd ?? undefined)}
        disabled={!ready}
      />
      <Box
        sx={{
          display: "flex",
          flexDirection: "column",
          flex: 1,
          minHeight: 0,
          maxWidth: 780,
          mx: "auto",
          width: "100%",
        }}
      >
        <Box sx={{ px: 1, pt: 1.25, pb: 0.75, display: "flex", alignItems: "center", gap: 0.5 }}>
          <Tooltip title="Conversations">
            <IconButton onClick={() => setListOpen(true)} aria-label="Conversations">
              <MessagesSquare size={19} />
            </IconButton>
          </Tooltip>
          <Box sx={{ flex: 1, minWidth: 0 }}>
            <Typography noWrap sx={{ fontWeight: 600, fontSize: 16 }}>
              {title}
            </Typography>
            {(folder || agentPlace || inProjects.length > 0) && (
              <Typography
                noWrap
                title={folder ?? undefined}
                sx={{ fontSize: 12, color: "text.secondary" }}
              >
                {[
                  folder && folderName(folder),
                  agentPlace,
                  inProjects.length > 0 && `in ${inProjects.join(", ")}`,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </Typography>
            )}
          </Box>
          {sessionId && items.length > 0 && (
            <AddToProject
              size={18}
              conversation={{
                sessionId,
                title,
                agent: agentId ?? undefined,
                cwd: folder ?? undefined,
              }}
            />
          )}
          <Tooltip title="Devices & home nodes">
            <IconButton onClick={() => navigate("/devices")} aria-label="Devices and home nodes">
              <MonitorSmartphone size={18} />
            </IconButton>
          </Tooltip>
          <Tooltip title="New conversation">
            <span>
              <IconButton
                disabled={!ready}
                onClick={(e) => fresh.start(e.currentTarget, cwd ?? undefined)}
                aria-label="New conversation"
              >
                <SquarePen size={18} />
              </IconButton>
            </span>
          </Tooltip>
          {fresh.element}
        </Box>
        <Box sx={{ px: 2, pb: 1 }}>
          <StatusChip onClick={() => setDetailsOpen(true)} />
        </Box>
        <ContextMeter />

        <Box
          ref={scroller}
          onScroll={onScroll}
          sx={{ flex: 1, minHeight: 0, overflowY: "auto", py: 1 }}
        >
          {loading && (
            <Box sx={{ display: "flex", justifyContent: "center", py: 3 }}>
              <Typography sx={{ fontSize: 13.5, color: "text.secondary" }}>
                <ThinkingDots label="Opening conversation" />
              </Typography>
            </Box>
          )}
          <Starting />
          {!loading && !starting && items.length === 0 && !problem && (
            <Box sx={{ px: 3, py: 4, textAlign: "center" }}>
              <Box sx={{ mb: 1.5 }}>
                <KarmMark />
              </Box>
              <Typography color="text.secondary" sx={{ mb: 2 }}>
                {status === "connecting"
                  ? `Connecting to ${node?.name ?? "your computer"}…`
                  : `Ask your agent to do something on ${node?.name ?? "your computer"}. It will ask before running commands.`}
              </Typography>
              {ready &&
                STARTERS.map((s) => (
                  <Chip
                    key={s}
                    label={s}
                    onClick={() => {
                      setText("");
                      setDraft("");
                      send(s);
                    }}
                    sx={{ m: 0.5 }}
                    variant="outlined"
                  />
                ))}
            </Box>
          )}
          {items.map((it, i) => (
            <Item key={it.id} item={it} last={i === items.length - 1} busy={busy} />
          ))}
          {typing && (
            <Box sx={{ px: 2.5, py: 1, fontSize: 13, color: "text.secondary" }}>
              <ThinkingDots
                label={last?.kind === "tool" || last?.kind === "agent" ? "Working" : "Thinking"}
              />
            </Box>
          )}
          {problem && (status === "offline" || status === "connecting") && (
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
              <Box sx={{ display: "flex", gap: 1, mt: 1 }}>
                <Button size="small" disabled={status === "connecting"} onClick={retryNow}>
                  {status === "connecting" ? "Trying…" : "Try again"}
                </Button>
                <Button size="small" color="inherit" onClick={() => setDetailsOpen(true)}>
                  Details
                </Button>
              </Box>
            </Box>
          )}
        </Box>

        <Box sx={{ position: "relative", borderTop: 1, borderColor: "divider", pt: 1 }}>
          {away && (
            <Button
              size="small"
              variant="contained"
              startIcon={<ArrowDown size={15} />}
              onClick={toLatest}
              sx={{
                position: "absolute",
                bottom: "100%",
                left: "50%",
                transform: "translateX(-50%)",
                mb: 1,
                borderRadius: 5,
                whiteSpace: "nowrap",
              }}
            >
              {asking ? "Your agent has a question" : "Latest"}
            </Button>
          )}
          <CommandHints
            text={text}
            onPick={(value) => {
              setText(value);
              setDraft(value);
            }}
          />
          {about && (
            <Box sx={{ px: 1.5, pb: 1 }}>
              <Chip
                size="small"
                label={`About ${about.name}`}
                title="Your agent gets the project's goal and context with your first message"
                onDelete={() => useAgentStore.setState({ about: null })}
              />
            </Box>
          )}
          <VoiceBar />
          {attachments.length > 0 && (
            <Box
              aria-label="Attached files"
              sx={{ px: 1.5, pb: 1, display: "flex", flexWrap: "wrap", gap: 1 }}
            >
              {attachments.map((a) => (
                <Box
                  key={a.id}
                  sx={{
                    display: "flex",
                    alignItems: "center",
                    gap: 0.75,
                    maxWidth: 240,
                    p: 0.75,
                    pr: 0.25,
                    border: 1,
                    borderColor: "divider",
                    borderRadius: 2,
                  }}
                >
                  {a.kind === "image" && a.data ? (
                    <Box
                      component="img"
                      src={`data:${a.mime || "image/png"};base64,${a.data}`}
                      alt={a.name}
                      sx={{
                        width: 40,
                        height: 40,
                        objectFit: "cover",
                        borderRadius: 1,
                        flexShrink: 0,
                      }}
                    />
                  ) : (
                    <File size={18} style={{ flexShrink: 0 }} />
                  )}
                  <Box sx={{ minWidth: 0 }}>
                    <Typography noWrap sx={{ fontSize: 12.5 }}>
                      {a.name}
                    </Typography>
                    <Typography sx={{ fontSize: 11, color: "text.secondary" }}>
                      {attachmentSize(a.size)}
                    </Typography>
                  </Box>
                  <IconButton
                    size="small"
                    aria-label={`Remove ${a.name}`}
                    title="Remove"
                    onClick={() => updateAttachments((shown) => shown.filter((x) => x.id !== a.id))}
                  >
                    <X size={14} />
                  </IconButton>
                </Box>
              ))}
            </Box>
          )}
          {attachProblem && (
            <Typography role="alert" sx={{ px: 2, pb: 1, fontSize: 12.5, color: "error.main" }}>
              {attachProblem}
            </Typography>
          )}
          <input
            ref={fileInput}
            type="file"
            multiple
            hidden
            onChange={(e) => {
              const files = Array.from(e.target.files ?? []);
              e.target.value = "";
              void pickFiles(files);
            }}
          />
          <Box sx={{ px: 1.5, display: "flex", gap: 0.5, alignItems: "flex-end" }}>
            <Tooltip title="Attach images or files">
              <span>
                <IconButton
                  onClick={() => fileInput.current?.click()}
                  disabled={attaching}
                  aria-label="Attach images or files"
                  sx={{ mb: 0.25 }}
                >
                  <Paperclip size={18} />
                </IconButton>
              </span>
            </Tooltip>
            <TextField
              fullWidth
              multiline
              maxRows={8}
              size="small"
              placeholder={busy ? "Add to what it's doing…" : "Ask your agent…"}
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                setDraft(e.target.value);
              }}
              onKeyDown={(e) => {
                if (isSendKey(e)) {
                  e.preventDefault();
                  submit();
                }
              }}
              sx={{ "& .MuiOutlinedInput-root": { borderRadius: 5 } }}
            />
            {!text.trim() && !attachments.length && !talking && <TalkButton disabled={!ready} />}
            {busy && !text.trim() && !attachments.length ? (
              <IconButton onClick={stop} sx={{ bgcolor: "action.selected" }} aria-label="Stop">
                <Square size={16} />
              </IconButton>
            ) : (
              <IconButton
                onClick={submit}
                disabled={(!text.trim() && !attachments.length) || attaching}
                sx={{
                  bgcolor: "text.primary",
                  color: "background.paper",
                  "&:hover": { bgcolor: "text.secondary" },
                }}
                aria-label="Send"
                title={SEND_HINT}
              >
                <ArrowUp size={18} />
              </IconButton>
            )}
          </Box>
          <Box
            sx={{
              display: "flex",
              alignItems: "center",
              gap: 0.25,
              px: 1.5,
              pt: 0.25,
              pb: { xs: "6px", md: "max(6px, env(safe-area-inset-bottom))" }, // phones: the tabs have it
              minHeight: 30,
            }}
          >
            {options.map((o) => (
              <OptionPicker key={o.id} option={o} />
            ))}
          </Box>
        </Box>

        <KarmTabs />
      </Box>
      <ConversationList open={listOpen} onClose={() => setListOpen(false)} />
      <ConnectionDetails open={detailsOpen} onClose={() => setDetailsOpen(false)} />
    </Box>
  );
}
