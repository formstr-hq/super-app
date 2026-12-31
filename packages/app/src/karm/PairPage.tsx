/**
 * Connect this device to a computer running Karm: scan the code the computer
 * shows (or open its link), check that both screens show the same three pictures,
 * and confirm on the computer. No npubs, no settings.
 */
import { parsePairLink, requestPairing, type PairLink } from "@formstr/nostr-transport";
import { Box, Button, CircularProgress, TextField, Typography } from "@mui/material";
import jsQR from "jsqr";
import { nip19 } from "nostr-tools";
import { useEffect, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";

import { getTransportRuntime, usableRelays } from "../ai/acp/homeNode";
import { getTransportIdentity } from "../ai/acp/transportIdentity";
import { useAuthStore } from "../stores";

import { useAgentStore } from "./agentStore";
import { FormstrApps } from "./FormstrApps";
import { saveHomeNode } from "./homeNodeLink";
import { publishPairedNode } from "./homeNodeSync";
import { KarmAccount } from "./KarmAccount";
import { GetKarm } from "./KarmScreen";
import { deviceName, devicePlatform, isPhoneApp } from "./platform";

type Step =
  | { name: "welcome" }
  | { name: "scan" }
  | { name: "paste" }
  | { name: "waiting"; pictures: Array<{ emoji: string; name: string }> | null }
  | { name: "done"; computer: string }
  | { name: "apps" }
  | { name: "failed"; why: string };

function Pictures({ pictures }: { pictures: Array<{ emoji: string; name: string }> }) {
  return (
    <Box sx={{ display: "flex", gap: 1.25, justifyContent: "center", my: 3 }}>
      {pictures.map((p) => (
        <Box
          key={p.name}
          sx={{
            width: 88,
            py: 1.5,
            borderRadius: 3.5,
            bgcolor: "action.hover",
            textAlign: "center",
          }}
        >
          <Box sx={{ fontSize: 38, lineHeight: 1.1 }}>{p.emoji}</Box>
          <Typography variant="caption" color="text.secondary">
            {p.name}
          </Typography>
        </Box>
      ))}
    </Box>
  );
}

/** Phones and tablets scan the code; a computer can't easily point its camera at another screen. */
const firstStep = (): Step =>
  isPhoneApp() || window.matchMedia("(pointer: coarse)").matches
    ? { name: "scan" }
    : { name: "paste" };

/** Live camera view that calls onCode with the first pair link it sees. */
function Scanner({
  onCode,
  onError,
}: {
  onCode: (link: PairLink) => void;
  onError: (why: string) => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    let stream: MediaStream | null = null;
    let raf = 0;
    let stopped = false;
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    const tick = () => {
      const v = video.current;
      if (stopped || !v || !ctx) return;
      if (v.readyState === v.HAVE_ENOUGH_DATA) {
        canvas.width = v.videoWidth;
        canvas.height = v.videoHeight;
        ctx.drawImage(v, 0, 0);
        const code = jsQR(
          ctx.getImageData(0, 0, canvas.width, canvas.height).data,
          canvas.width,
          canvas.height,
        );
        const link = code ? parsePairLink(code.data) : null;
        if (link) {
          stopped = true;
          onCode(link);
          return;
        }
      }
      raf = requestAnimationFrame(tick);
    };
    navigator.mediaDevices
      ?.getUserMedia({ video: { facingMode: "environment" }, audio: false })
      .then((s) => {
        stream = s;
        if (video.current) {
          video.current.srcObject = s;
          void video.current.play();
        }
        raf = requestAnimationFrame(tick);
      })
      .catch(() =>
        onError("Karm can't use the camera. Allow camera access, or paste the link instead."),
      );
    return () => {
      stopped = true;
      cancelAnimationFrame(raf);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [onCode, onError]);

  return (
    <Box
      sx={{
        position: "relative",
        flex: 1,
        bgcolor: "#121413",
        display: "grid",
        placeItems: "center",
        overflow: "hidden",
      }}
    >
      <video
        ref={video}
        playsInline
        muted
        style={{
          position: "absolute",
          inset: 0,
          width: "100%",
          height: "100%",
          objectFit: "cover",
        }}
      />
      <Box
        sx={{
          position: "relative",
          width: 240,
          height: 240,
          borderRadius: 5,
          boxShadow: "0 0 0 2000px rgba(0,0,0,.45)",
          border: "3px solid rgba(255,255,255,.85)",
        }}
      />
    </Box>
  );
}

/** The last step: what agents there can use of yours. On already, so it can be skipped. */
function AppsStep({ onDone }: { onDone: () => void }) {
  const connect = useAgentStore((s) => s.connect);
  const status = useAgentStore((s) => s.status);
  useEffect(() => {
    void connect();
  }, [connect]);
  return (
    <Box sx={{ pt: 4 }}>
      <FormstrApps
        otherwise={
          <Typography variant="h5" role="status" sx={{ fontWeight: 600, textAlign: "center" }}>
            {status === "connecting" ? "Connecting…" : "Ready when you are"}
          </Typography>
        }
      />
      <Button
        variant="contained"
        size="large"
        fullWidth
        sx={{ py: 1.5, mt: 3, borderRadius: 3 }}
        onClick={onDone}
      >
        Start
      </Button>
    </Box>
  );
}

export function PairPage() {
  const [step, setStep] = useState<Step>({ name: "welcome" });
  const [pasted, setPasted] = useState("");
  const navigate = useNavigate();
  const signedIn = useAuthStore((s) => !!s.pubkey);
  const [params] = useSearchParams();

  const pair = async (link: PairLink) => {
    setStep({ name: "waiting", pictures: null });
    const result = await requestPairing({
      runtime: getTransportRuntime(),
      signer: getTransportIdentity().signer,
      link: { ...link, relays: usableRelays(link.relays) },
      name: await deviceName(),
      platform: devicePlatform(),
      onWaiting: (pictures) => setStep({ name: "waiting", pictures }),
    });
    if (!result.ok) {
      setStep({
        name: "failed",
        why:
          result.reason === "declined"
            ? "The computer said no. If that was a mistake, show a new code and try again."
            : "The computer didn't answer. Make sure Karm is open on it and the code is still showing.",
      });
      return;
    }
    const computer = result.nodeName ?? "your computer";
    const paired = {
      npub: nip19.npubEncode(link.pubkey),
      relays: usableRelays(link.relays),
      name: computer,
      cwd: result.cwd ?? ".",
      agents: result.agents,
      trusted: true,
      updatedAt: Date.now(),
    };
    saveHomeNode(paired);
    useAgentStore.getState().disconnect();
    if (signedIn) void publishPairedNode(paired);
    setStep({ name: "done", computer });
  };

  // A pair link in the URL: opened from the code with the device's camera, or
  // handed over while this screen is already open (a karm:// link).
  // Either ?link=<pair link>, or this page's own address is the pair link
  // (the QR code opened in a browser: /pair?n=…&s=…&r=…).
  const linkParam =
    params.get("link") ?? (params.get("n") && params.get("s") ? window.location.href : null);
  const started = useRef<string | null>(null);
  useEffect(() => {
    const link = parsePairLink(linkParam ?? "");
    if (!link || started.current === linkParam) return;
    started.current = linkParam;
    void pair(link);
    // pair() only uses setters and stable helpers.
  }, [linkParam]);

  const page = (children: React.ReactNode) => (
    <Box
      sx={{
        minHeight: "100dvh",
        display: "flex",
        flexDirection: "column",
        maxWidth: 480,
        mx: "auto",
        px: 3,
        py: 4,
      }}
    >
      <Box
        sx={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 2,
          mb: 1,
        }}
      >
        <Typography sx={{ fontWeight: 700, letterSpacing: "-.02em" }}>Karm</Typography>
        <KarmAccount />
      </Box>
      {children}
    </Box>
  );

  switch (step.name) {
    case "welcome":
      return page(
        <>
          <Box sx={{ flex: 1, display: "flex", flexDirection: "column", justifyContent: "center" }}>
            <Box
              sx={{
                width: 60,
                height: 60,
                borderRadius: 4,
                bgcolor: "text.primary",
                color: "background.paper",
                display: "grid",
                placeItems: "center",
                fontWeight: 700,
                fontSize: 28,
              }}
            >
              K
            </Box>
            <Typography
              variant="h4"
              sx={{ fontWeight: 600, mt: 2.5, mb: 1, letterSpacing: "-.02em", lineHeight: 1.1 }}
            >
              Serious work,
              <br />
              from anywhere.
            </Typography>
            <Typography color="text.secondary">
              Use your agent and your projects from any device. Your computer does the work; this
              device is the remote.
            </Typography>
          </Box>
          <Button
            variant="contained"
            size="large"
            sx={{ py: 1.5, borderRadius: 3 }}
            onClick={() => setStep(firstStep())}
          >
            Connect to my computer
          </Button>
          {signedIn && (
            <Button sx={{ mt: 1 }} onClick={() => navigate("/projects")}>
              See my shared projects
            </Button>
          )}
          <Button sx={{ mt: 1 }} onClick={() => navigate("/projects")}>
            Use Karm without a computer
          </Button>
          <Box sx={{ textAlign: "center", mt: 1.5 }}>
            <GetKarm />
          </Box>
        </>,
      );
    case "scan":
      return (
        <Box
          sx={{
            height: "100dvh",
            display: "flex",
            flexDirection: "column",
            bgcolor: "#121413",
            color: "#fff",
          }}
        >
          <Scanner
            onCode={(l) => void pair(l)}
            onError={(why) => setStep({ name: "failed", why })}
          />
          <Box sx={{ p: 3, textAlign: "center" }}>
            <Typography sx={{ mb: 1.5 }}>Point at the code on your computer</Typography>
            <Button sx={{ color: "#bbb" }} onClick={() => setStep({ name: "paste" })}>
              Paste the link instead
            </Button>
            <Button sx={{ color: "#bbb" }} onClick={() => setStep({ name: "welcome" })}>
              Cancel
            </Button>
          </Box>
        </Box>
      );
    case "paste": {
      const link = parsePairLink(pasted);
      return page(
        <>
          <Typography variant="h5" sx={{ fontWeight: 600, mb: 1 }}>
            Paste the link
          </Typography>
          <Typography color="text.secondary" sx={{ mb: 2 }}>
            In Karm on your computer, go to Devices and choose “Connect a device”. Under the code,
            use “Copy the link” and send it to this device.
          </Typography>
          <TextField
            multiline
            minRows={3}
            placeholder="karm://pair?…"
            value={pasted}
            onChange={(e) => setPasted(e.target.value)}
          />
          <Button
            variant="contained"
            size="large"
            sx={{ mt: 2 }}
            disabled={!link}
            onClick={() => link && void pair(link)}
          >
            Connect
          </Button>
          <Button sx={{ mt: 1 }} onClick={() => setStep({ name: "scan" })}>
            Use the camera instead
          </Button>
          <Box sx={{ textAlign: "center", mt: 2 }}>
            <GetKarm />
          </Box>
        </>,
      );
    }
    case "waiting":
      return page(
        <Box sx={{ textAlign: "center", pt: 8 }}>
          <CircularProgress size={32} />
          <Typography variant="h5" sx={{ fontWeight: 600, mt: 3, mb: 1 }}>
            Almost there
          </Typography>
          <Typography color="text.secondary">
            Check that your computer shows the same three pictures, then tap <b>Yes, connect it</b>{" "}
            there.
          </Typography>
          {step.pictures && <Pictures pictures={step.pictures} />}
          <Typography variant="caption" color="text.secondary">
            This makes sure nobody else's device sneaks in.
          </Typography>
        </Box>,
      );
    case "done":
      return page(
        <Box sx={{ textAlign: "center", pt: 6 }}>
          <Box
            sx={{
              width: 76,
              height: 76,
              borderRadius: "50%",
              bgcolor: "success.main",
              color: "#fff",
              display: "grid",
              placeItems: "center",
              fontSize: 38,
              mx: "auto",
              mb: 2.5,
            }}
          >
            ✓
          </Box>
          <Typography variant="h5" sx={{ fontWeight: 600, mb: 1 }}>
            Connected to {step.computer}
          </Typography>
          <Box sx={{ textAlign: "left", my: 3, display: "grid", gap: 1.5 }}>
            <Typography>
              🖥 <b>Your agent runs on your computer.</b> Code, files and your Claude account stay
              there.
            </Typography>
            <Typography>
              📱 <b>This device is the remote.</b> Ask, read, approve, keep work moving.
            </Typography>
            <Typography>
              🔒 <b>End-to-end encrypted</b>, on any network.
            </Typography>
          </Box>
          <Button
            variant="contained"
            size="large"
            fullWidth
            sx={{ py: 1.5, borderRadius: 3 }}
            onClick={() => setStep({ name: "apps" })}
          >
            Next
          </Button>
        </Box>,
      );
    case "apps":
      return page(<AppsStep onDone={() => navigate("/agent")} />);
    case "failed":
      return page(
        <Box sx={{ textAlign: "center", pt: 8 }}>
          <Typography variant="h5" sx={{ fontWeight: 600, mb: 1 }}>
            That didn't work
          </Typography>
          <Typography color="text.secondary" sx={{ mb: 3 }}>
            {step.why}
          </Typography>
          <Button variant="contained" size="large" onClick={() => setStep(firstStep())}>
            Try again
          </Button>
          <Button
            sx={{ mt: 1, display: "block", mx: "auto" }}
            onClick={() => setStep({ name: "paste" })}
          >
            Paste the link instead
          </Button>
        </Box>,
      );
  }
}
