/** Shows a photo, or plays a video or sound, from one of your computers. */
import {
  Box,
  Button,
  Checkbox,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  Typography,
} from "@mui/material";
import { Download } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useBlossomServers } from "./blossomServers";
import type { HomeEntry } from "./homeFiles";
import { message, Problem } from "./projectParts";
import { ServerChoice } from "./ServerChoice";
import {
  FileChanged,
  mediaOf,
  NotNearby,
  rememberViewServer,
  ServerTrouble,
  useViewServers,
  viewHomeFile,
  type Showing,
} from "./viewFile";

export function FileViewer({
  npub,
  entry,
  onClose,
  onDownload,
}: {
  npub: string;
  entry: HomeEntry;
  onClose: () => void;
  /** Left out while something else is being downloaded. */
  onDownload?: () => void;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  /** Agreed: show it by way of this server. */
  const [server, setServer] = useState(useViewServers.getState()[npub]);
  const [asking, setAsking] = useState(false);
  const showing = useRef<Showing | null>(null);
  /** Where it was when it stopped working. */
  const resume = useRef<{ at: number; playing: boolean } | null>(null);
  const retried = useRef<number | null>(null);
  const media = mediaOf(entry.name);
  const kind = media?.kind;
  const { path, name } = entry;

  useEffect(() => {
    const what = mediaOf(name);
    if (!what) return;
    let over = false;
    setUrl(null);
    setProblem(null);
    setAsking(false);
    viewHomeFile(npub, path, what, server).then(
      (opened) => {
        if (over) return opened.release();
        showing.current = opened;
        setUrl(opened.url);
      },
      (e) => {
        if (over) return;
        stopped(e);
      },
    );
    return () => {
      over = true;
      showing.current?.release();
      showing.current = null;
    };
  }, [npub, path, name, round, server]);

  const stopped = (e: unknown) => {
    showing.current?.release();
    showing.current = null;
    setUrl(null);
    setAsking(e instanceof NotNearby || e instanceof ServerTrouble);
    if (!(e instanceof NotNearby)) setProblem(message(e));
  };

  const failed = (el?: HTMLMediaElement) => {
    const trouble = showing.current?.trouble();
    // Opened again by itself, it would go on with the new version.
    if (trouble instanceof FileChanged) return stopped(trouble);
    // The browser can put the worker that streams to sleep during a long pause: open it again, once per spot.
    const at = el?.currentTime ?? 0;
    if (el && el.readyState > 0 && retried.current !== at) {
      retried.current = at;
      resume.current = { at, playing: !el.paused };
      setRound((n) => n + 1);
      return;
    }
    if (trouble) return stopped(trouble);
    stopped(
      new Error(
        "This device can’t show this file. It may be damaged, or a format it doesn’t know. You can download it instead.",
      ),
    );
  };
  const goOn = (el: HTMLMediaElement) => {
    const was = resume.current;
    resume.current = null;
    if (!was) return;
    el.currentTime = was.at;
    if (was.playing) void el.play().catch(() => {});
  };
  const player = {
    ...{
      controls: true,
      autoPlay: retried.current === null,
      src: url ?? undefined,
      "aria-label": name,
    },
    onLoadedMetadata: (e: React.SyntheticEvent<HTMLMediaElement>) => goOn(e.currentTarget),
    onError: (e: React.SyntheticEvent<HTMLMediaElement>) => failed(e.currentTarget),
  };
  const fit = { display: "block", maxWidth: "100%", maxHeight: "70vh", margin: "0 auto" } as const;

  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="md">
      <DialogTitle sx={{ fontSize: 16, overflowWrap: "anywhere" }}>{name}</DialogTitle>
      <DialogContent>
        {!url && !problem && !asking && (
          <Box sx={{ display: "grid", placeItems: "center", gap: 1.5, py: 6 }}>
            <CircularProgress size={22} aria-label="Opening the file" />
            <Typography sx={{ fontSize: 13, color: "text.secondary" }}>
              Getting it from the computer…
            </Typography>
          </Box>
        )}
        {url && kind === "image" && (
          <img src={url} alt={name} style={fit} onError={() => failed()} />
        )}
        {url && kind === "video" && <video {...player} playsInline style={fit} />}
        {url && kind === "audio" && <audio {...player} style={{ width: "100%" }} />}
        <Problem text={problem} />
        {asking && (
          <AskServer
            entry={entry}
            again={!!problem}
            onAgree={(to, always) => {
              rememberViewServer(npub, always ? to : null);
              setServer(to);
              setRound((n) => n + 1);
            }}
          />
        )}
      </DialogContent>
      <DialogActions>
        {onDownload && (
          <Button color="inherit" startIcon={<Download size={16} />} onClick={onDownload}>
            Download
          </Button>
        )}
        <Button onClick={onClose}>Close</Button>
      </DialogActions>
    </Dialog>
  );
}

function AskServer({
  entry,
  again,
  onAgree,
}: {
  entry: HomeEntry;
  /** The last server didn't work. */
  again: boolean;
  onAgree: (server: string, always: boolean) => void;
}) {
  const [server, setServer] = useState(useBlossomServers.getState().selectedServer);
  const [always, setAlways] = useState(false);
  return (
    <Box sx={{ display: "grid", gap: 1.5, pt: 1 }}>
      {!again && (
        <Typography sx={{ fontSize: 14 }}>
          This device can’t reach the computer directly. Karm can show <b>{entry.name}</b> by way of
          a storage server: encrypted, and a little at a time.
        </Typography>
      )}
      <Typography sx={{ fontSize: 13, color: "text.secondary" }}>
        The server sees how much is sent, when, and both internet addresses, but not the name or
        what’s in it. The computer asks it to delete each piece when you have it, or within about an
        hour.
      </Typography>
      <ServerChoice server={server} onChange={setServer} />
      <FormControlLabel
        control={<Checkbox size="small" checked={always} onChange={(_, on) => setAlways(on)} />}
        label="Don’t ask again for photos, videos and sounds from this computer"
        slotProps={{ typography: { fontSize: 14 } }}
      />
      <Button
        variant="contained"
        sx={{ justifySelf: "start" }}
        onClick={() => onAgree(server, always)}
      >
        {again ? "Try this server" : "Show it"}
      </Button>
    </Box>
  );
}
