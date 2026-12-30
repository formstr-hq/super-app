import { IconButton, Tooltip } from "@mui/material";
import { Ear, EarOff } from "lucide-react";
import { useEffect } from "react";
import { useLocation, useNavigate } from "react-router-dom";

import { useSettingsStore } from "../../stores";
import { savedHomeNode } from "../homeNodeLink";
import { keepListening, watchListeningTurnedOff } from "../notifications";
import { isDesktopApp, isPhoneApp } from "../platform";

import { alwaysOn, canTalk, onStandby, useVoiceStore } from "./voiceStore";

/** Browsers keep a page silent until it's been touched once. */
const mayStart = () =>
  isDesktopApp() || isPhoneApp() || navigator.userActivation?.hasBeenActive === true;

/**
 * Waits for "Hey partner" whenever Karm runs, if that's turned on in Settings,
 * and shows that it does. Called by name, it opens the conversation it talks to.
 */
export function AlwaysListening() {
  const connected = useSettingsStore(() => !!savedHomeNode());
  const on = useVoiceStore(alwaysOn) && canTalk() && connected;
  const phase = useVoiceStore((s) => s.phase);
  const standby = useVoiceStore(onStandby);
  const problem = useVoiceStore((s) => s.problem);
  const start = useVoiceStore((s) => s.start);
  const navigate = useNavigate();
  const { pathname } = useLocation();

  useEffect(() => {
    if (!on || phase !== "off") return;
    const begin = () => void start(true);
    if (mayStart()) return begin();
    window.addEventListener("pointerup", begin, { once: true });
    window.addEventListener("keyup", begin, { once: true });
    return () => {
      window.removeEventListener("pointerup", begin);
      window.removeEventListener("keyup", begin);
    };
  }, [on, phase, start]);

  // Another app may have had the microphone: try again when you're back.
  const failed = on && standby && phase === "problem";
  useEffect(() => {
    if (!failed) return;
    const again = () => {
      if (document.visibilityState === "visible") void start(true);
    };
    document.addEventListener("visibilitychange", again);
    return () => document.removeEventListener("visibilitychange", again);
  }, [failed, start]);

  const open = on && !["off", "starting", "paused", "problem"].includes(phase);
  useEffect(() => {
    if (!open) return;
    const keep = () => {
      if (document.visibilityState === "visible") void keepListening(true);
    };
    keep();
    document.addEventListener("visibilitychange", keep);
    return () => {
      document.removeEventListener("visibilitychange", keep);
      void keepListening(false);
    };
  }, [open]);
  useEffect(
    () =>
      watchListeningTurnedOff(() => {
        useVoiceStore.getState().setAlways(false);
        // Also in the middle of a conversation: it says the microphone goes off.
        useVoiceStore.getState().stop();
      }),
    [],
  );

  const called = open && !standby;
  useEffect(() => {
    if (called && !pathname.startsWith("/agent")) navigate("/agent");
    // Only when it's called: you can still go elsewhere, which ends the talking.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [called]);

  if (!on || !standby) return null;
  const label =
    phase === "problem"
      ? `Not listening: ${problem ?? "something went wrong."}`
      : phase === "starting"
        ? "Getting ready to listen for “Hey partner”"
        : "Listening for “Hey partner”. Tap to talk.";
  return (
    <Tooltip title={label}>
      <IconButton
        size="small"
        onClick={() => void start()}
        aria-label={label}
        sx={{ color: phase === "listening" ? "#0f9f6e" : "text.disabled" }}
      >
        {phase === "problem" ? <EarOff size={18} /> : <Ear size={18} />}
      </IconButton>
    </Tooltip>
  );
}
