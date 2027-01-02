import { Box, Button, Typography } from "@mui/material";
import { useEffect, useRef } from "react";
import { useLocation, useNavigate } from "react-router-dom";

import { useMeetStore } from "./meetStore";

function Sound({ stream }: { stream: MediaStream }) {
  const audio = useRef<HTMLAudioElement>(null);
  useEffect(() => {
    if (audio.current) audio.current.srcObject = stream;
  }, [stream]);
  return <audio ref={audio} autoPlay />;
}

/** While in a call: its sound on every page, and the way back to it. */
export function CallBar() {
  const { stage, secret, peers, me, toggle, leave } = useMeetStore();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  if (stage !== "in") return null;
  return (
    <>
      {peers.map((p) => (
        <Sound key={p.id} stream={p.stream} />
      ))}
      {!pathname.startsWith("/meet") && (
        <Box
          role="status"
          sx={{
            ...{ display: "flex", alignItems: "center", gap: 1, px: 2, py: 0.5, flexShrink: 0 },
            ...{ bgcolor: "success.main", color: "#fff" },
          }}
        >
          <Typography noWrap sx={{ flex: 1, fontSize: 14 }}>
            In a meeting
            {peers.length > 0 && ` with ${peers.map((p) => p.state.name).join(", ")}`}
          </Typography>
          <Button size="small" color="inherit" onClick={() => toggle("mic")}>
            {me.mic ? "Mute" : "Unmute"}
          </Button>
          <Button size="small" color="inherit" onClick={() => navigate(`/meet#${secret}`)}>
            Return
          </Button>
          <Button size="small" color="inherit" onClick={() => leave()}>
            Leave
          </Button>
        </Box>
      )}
    </>
  );
}
