import { Box, Button, IconButton, Paper, Typography } from "@mui/material";
import { Video, X } from "lucide-react";
import { useSnackbar } from "notistack";
import { useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { create } from "zustand";

import { profileNameSoon, useProfileName } from "../../lib/profileCache";
import { looking } from "../looking";
import { useMeetStore } from "../meet/meetStore";
import { dismissNotification, showSystemNotification, watchDeclinedCalls } from "../notifications";
import { isPhoneApp } from "../platform";

const RING_MS = 30_000;

interface Call {
  /** The message that started it, and its system notification. */
  id: string;
  secret: string;
  from: string;
  /** Of the project. */
  chat: string;
}
/** The call this device rings for. */
export const useRinging = create<{ call: Call | null }>(() => ({ call: null }));
const stop = () => {
  const { call } = useRinging.getState();
  if (call) dismissNotification(call.id);
  useRinging.setState({ call: null });
};

/** Nobody answered. Shown until it's closed: whoever was away should still find it. */
function Missed({ call }: { call: Call }) {
  const name = useProfileName(call.from);
  return (
    <span>
      Missed call from {name} in {call.chat}
    </span>
  );
}

async function tellMissed({ id, secret, from, chat }: Call): Promise<void> {
  const name = await profileNameSoon(from);
  await showSystemNotification({
    // Not the id of the call: that one is being dismissed.
    id: `missed:${id}`,
    title: `Missed call from ${name}`,
    body: chat,
    path: `/meet#${secret}`,
  });
}

/** Two short tones and a pause, over and over. */
function sound(): () => void {
  let context: AudioContext;
  try {
    context = new AudioContext();
  } catch {
    return () => {};
  }
  const tone = (at: number, pitch: number) => {
    const [source, volume] = [context.createOscillator(), context.createGain()];
    source.frequency.value = pitch;
    volume.gain.setValueAtTime(0, at);
    volume.gain.linearRampToValueAtTime(0.15, at + 0.03);
    volume.gain.setValueAtTime(0.15, at + 0.32);
    volume.gain.linearRampToValueAtTime(0, at + 0.4);
    source.connect(volume).connect(context.destination);
    source.start(at);
    source.stop(at + 0.4);
  };
  const ring = () => {
    // Browsers allow no sound before the first click on the page.
    if (context.state !== "running") return void context.resume().catch(() => {});
    tone(context.currentTime + 0.05, 660);
    tone(context.currentTime + 0.5, 880);
  };
  void context
    .resume()
    .then(ring)
    .catch(() => {});
  const timer = setInterval(ring, 2_500);
  return () => {
    clearInterval(timer);
    void context.close().catch(() => {});
  };
}

/** Someone calls a project you're on. Not a dialog: it mustn't take the key you're about to press. */
export function Ringing() {
  const call = useRinging((s) => s.call);
  const inMeeting = useMeetStore((s) => s.stage !== "none");
  const name = useProfileName(call?.from ?? "");
  const navigate = useNavigate();
  const { enqueueSnackbar, closeSnackbar } = useSnackbar();

  useEffect(() => watchDeclinedCalls(stop), []);
  useEffect(() => {
    if (!call) return;
    const timer = setTimeout(() => {
      stop();
      if (!isPhoneApp() || !looking()) void tellMissed(call);
      const key = enqueueSnackbar(<Missed call={call} />, {
        autoHideDuration: null,
        action: (
          <>
            <Button
              size="small"
              color="inherit"
              onClick={() => {
                closeSnackbar(key);
                navigate(`/meet#${call.secret}`);
              }}
            >
              Join
            </Button>
            <IconButton
              size="small"
              color="inherit"
              aria-label="Close"
              onClick={() => closeSnackbar(key)}
            >
              <X size={15} />
            </IconButton>
          </>
        ),
      });
    }, RING_MS);
    // Out of sight on a phone, the notification rings.
    const quiet = isPhoneApp() && document.visibilityState === "hidden" ? () => {} : sound();
    return () => {
      clearTimeout(timer);
      quiet();
    };
    // Only a new call starts it again: `navigate` changes with every page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [call]);
  // Joined, here or from the notification.
  useEffect(() => {
    if (inMeeting) stop();
  }, [inMeeting]);

  if (!call) return null;
  return (
    <Paper
      role="alertdialog"
      aria-label="Incoming call"
      elevation={8}
      sx={{
        ...{ position: "fixed", zIndex: "snackbar", top: 16, left: "50%", p: 2 },
        ...{ transform: "translateX(-50%)", width: "min(380px, calc(100vw - 32px))" },
        ...{ borderRadius: 3 },
      }}
    >
      <Box sx={{ display: "flex", alignItems: "center", gap: 1.5, mb: 1.5 }}>
        <Video size={22} />
        <Box sx={{ minWidth: 0 }}>
          <Typography noWrap sx={{ fontWeight: 600 }}>
            {name} is calling
          </Typography>
          <Typography noWrap sx={{ fontSize: 13, color: "text.secondary" }}>
            {call.chat}
          </Typography>
        </Box>
      </Box>
      <Box sx={{ display: "flex", gap: 1 }}>
        <Button fullWidth variant="outlined" color="inherit" onClick={stop}>
          Decline
        </Button>
        <Button
          fullWidth
          variant="contained"
          onClick={() => {
            stop();
            navigate(`/meet#${call.secret}`);
          }}
        >
          Join
        </Button>
      </Box>
    </Paper>
  );
}
