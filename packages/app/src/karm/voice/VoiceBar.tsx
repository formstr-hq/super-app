import { Box, Button, ButtonBase, IconButton, Tooltip, Typography } from "@mui/material";
import { AudioLines, Hand, Mic, MicOff, RotateCcw, Volume2 } from "lucide-react";
import type { ReactNode } from "react";

import { useAgentStore } from "../agentStore";
import { isDesktopApp, isPhoneApp } from "../platform";

import { canTalk, onStandby, useVoiceStore, type VoicePhase } from "./voiceStore";

/** Starts conversation mode; nothing where it can't work or is turned off. */
export function TalkButton({ disabled }: { disabled?: boolean }) {
  const enabled = useVoiceStore((s) => s.enabled);
  const start = useVoiceStore((s) => s.start);
  if (!enabled || !canTalk()) return null;
  return (
    <Tooltip title="Talk with your agent">
      <span>
        <IconButton disabled={disabled} onClick={() => void start()} aria-label="Conversation mode">
          <AudioLines size={19} />
        </IconButton>
      </span>
    </Tooltip>
  );
}

const LOOK: Record<Exclude<VoicePhase, "off">, { icon: ReactNode; tap: string; color: string }> = {
  starting: { icon: <Mic size={24} />, tap: "Starting", color: "text.disabled" },
  listening: { icon: <Mic size={24} />, tap: "Pause", color: "#0f9f6e" },
  working: { icon: <Hand size={24} />, tap: "Add something", color: "#c27803" },
  speaking: { icon: <Volume2 size={24} />, tap: "Interrupt", color: "#3b6fe0" },
  paused: { icon: <MicOff size={24} />, tap: "Go on", color: "text.disabled" },
  problem: { icon: <RotateCcw size={24} />, tap: "Try again", color: "#e5484d" },
};

/** Above the message box while you're talking. */
export function VoiceBar() {
  const { phase, words, hearing, awake, kept, wakeWord, problem, tap, stop } = useVoiceStore();
  const standby = useVoiceStore(onStandby);
  const asking = useAgentStore((s) => s.items.some((it) => it.kind === "permission" && !it.answer));
  const offline = useAgentStore((s) => s.status === "offline" || s.status === "connecting");
  if (phase === "off" || standby) return null;
  const look = LOOK[phase];
  const inBrowser = !isDesktopApp() && !isPhoneApp();
  const label = {
    starting: inBrowser
      ? "Getting ready. The first time, this downloads about 100 MB."
      : "Getting ready…",
    listening: awake
      ? asking
        ? "Yes or no?"
        : hearing
          ? "Listening…"
          : "I'm listening. Just talk."
      : asking
        ? "Say “Hey partner, yes” or “Hey partner, no”."
        : "Say “Hey partner” to talk.",
    working: asking
      ? "Please answer the question above"
      : offline
        ? "Waiting for a connection…"
        : wakeWord
          ? "Working on it. Say “Hey partner” or tap to add something."
          : "Working on it. Tap to add something.",
    speaking: "Tap to interrupt",
    paused: "Paused. The microphone is off.",
    problem: problem ?? "Something went wrong.",
  }[phase];
  const moving = phase === "speaking" || (phase === "listening" && hearing && awake);
  return (
    <Box
      role="region"
      aria-label="Conversation mode"
      sx={{ px: 2, py: 1, display: "flex", alignItems: "center", gap: 1.5 }}
    >
      <ButtonBase
        onClick={tap}
        disabled={phase === "starting"}
        aria-label={look.tap}
        title={look.tap}
        sx={{
          width: 60,
          height: 60,
          flexShrink: 0,
          borderRadius: "50%",
          bgcolor: look.color,
          color: "#fff",
          animation:
            moving || phase === "starting" ? "karmVoice 1.4s infinite ease-in-out" : undefined,
          "@keyframes karmVoice": {
            "0%, 100%": { transform: "scale(1)" },
            "50%": { transform: "scale(1.08)" },
          },
          "@media (prefers-reduced-motion: reduce)": { animation: "none" },
        }}
      >
        {look.icon}
      </ButtonBase>
      <Box sx={{ flex: 1, minWidth: 0 }}>
        <Typography role="status" sx={{ fontSize: 13, color: "text.secondary" }}>
          {label}
        </Typography>
        {kept && phase !== "speaking" && (
          <Typography sx={{ fontSize: 14, color: "text.secondary", overflowWrap: "anywhere" }}>
            Kept: {kept}
          </Typography>
        )}
        {words && (
          <Typography
            sx={{ fontSize: 15, maxHeight: 92, overflowY: "auto", overflowWrap: "anywhere" }}
          >
            {words}
          </Typography>
        )}
      </Box>
      <Button size="small" color="inherit" variant="outlined" onClick={stop}>
        End
      </Button>
    </Box>
  );
}
