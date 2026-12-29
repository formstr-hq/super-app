/** Inline players for videos, images and sounds on a card's comments. */
import {
  Box,
  Button,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  ListSubheader,
  MenuItem,
  TextField,
  Typography,
} from "@mui/material";
import { CloudUpload, Plus, Server } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useBlossomServers } from "./blossomServers";
import type { CardMedia, DriveFileRef } from "./boards";
import { openCardMedia, uploadCardMedia } from "./cardRecordings";
import { downloadDriveBlobUrl, openMediaSession, type MediaPlayback } from "./mediaStream";
import { message, Problem } from "./projectParts";

const ADD_CUSTOM = "__add_custom__";
const RETRY_DELAY_MS = 500;
/** Waits between whole-file fallback attempts: enough for a short network drop. */
const DOWNLOAD_RETRY_DELAYS_MS = [500, 1000];

const sourceLabel = (source: "default" | "relay" | "custom") =>
  source === "relay" ? " (from relay)" : source === "custom" ? " (custom)" : "";

function formatBytes(bytes: number): string {
  if (bytes === 0) return "0 B";
  const k = 1024;
  const units = ["B", "KB", "MB", "GB"];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(k)), units.length - 1);
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(1))} ${units[i]}`;
}

/** Pick a Blossom server, or add one of your own, as in the Drive screen. */
function BlossomServerField({
  value,
  onChange,
  disabled,
}: {
  value: string;
  onChange: (url: string) => void;
  disabled?: boolean;
}) {
  const servers = useBlossomServers((s) => s.servers);
  const loadServers = useBlossomServers((s) => s.loadServers);
  const addCustomServer = useBlossomServers((s) => s.addCustomServer);
  const [adding, setAdding] = useState(false);
  const [customUrl, setCustomUrl] = useState("");

  useEffect(() => {
    void loadServers();
  }, [loadServers]);

  const add = () => {
    const url = customUrl.trim();
    if (!url) return;
    addCustomServer(url);
    setCustomUrl("");
    setAdding(false);
  };

  return (
    <>
      <TextField
        select
        size="small"
        label="Blossom server"
        value={value}
        disabled={disabled || adding}
        onChange={(e) => {
          if (e.target.value === ADD_CUSTOM) {
            setAdding(true);
            return;
          }
          onChange(e.target.value);
        }}
        helperText="Where the encrypted file is stored. The same server picks the default for Drive uploads."
        slotProps={{
          input: {
            startAdornment: <Server size={14} style={{ marginRight: 6, opacity: 0.6 }} />,
          },
        }}
      >
        <ListSubheader sx={{ fontSize: 11, lineHeight: 2 }}>Blossom server</ListSubheader>
        {servers.map((s) => (
          <MenuItem key={s.url} value={s.url} sx={{ fontSize: 13 }}>
            {s.url.replace(/^https?:\/\//, "")}
            <Typography
              component="span"
              variant="caption"
              sx={{ ml: 0.5, color: "text.secondary" }}
            >
              {sourceLabel(s.source)}
            </Typography>
          </MenuItem>
        ))}
        <Divider />
        <MenuItem value={ADD_CUSTOM} sx={{ fontSize: 13, gap: 0.75 }}>
          <Plus size={13} /> Add custom server…
        </MenuItem>
      </TextField>
      {adding && (
        <Box sx={{ display: "flex", gap: 0.75, alignItems: "center" }}>
          <TextField
            value={customUrl}
            onChange={(e) => setCustomUrl(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                add();
              }
              if (e.key === "Escape") setAdding(false);
            }}
            placeholder="https://your-blossom-server.com"
            size="small"
            autoFocus
            fullWidth
            slotProps={{ htmlInput: { "aria-label": "Custom Blossom server" } }}
          />
          <Button size="small" onClick={add} disabled={!customUrl.trim()}>
            Add
          </Button>
        </Box>
      )}
    </>
  );
}

function UploadMediaDialog({
  projectId,
  cardId,
  commentId,
  media,
  onClose,
  onUploaded,
}: {
  projectId: string;
  cardId: string;
  commentId: string;
  media: CardMedia;
  onClose: () => void;
  onUploaded: (drive: DriveFileRef) => void;
}) {
  const selectedServer = useBlossomServers((s) => s.selectedServer);
  const setSelectedServer = useBlossomServers((s) => s.setSelectedServer);
  const [fileName, setFileName] = useState(media.name);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const upload = async () => {
    if (!media.path || !fileName.trim()) return;
    setBusy(true);
    setProblem(null);
    try {
      const drive = await uploadCardMedia(
        projectId,
        cardId,
        commentId,
        media,
        selectedServer,
        fileName.trim(),
      );
      onUploaded(drive);
      onClose();
    } catch (e) {
      setProblem(message(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onClose={busy ? undefined : onClose} fullWidth maxWidth="xs">
      <DialogTitle sx={{ fontSize: 18 }}>Save {media.name} to Formstr Drive</DialogTitle>
      <DialogContent sx={{ display: "grid", gap: 2 }}>
        <Typography color="text.secondary" sx={{ fontSize: 14 }}>
          It’s encrypted and uploaded straight from the computer to your Blossom server. Then it
          plays on all your devices; on a shared project it also plays when the computer is offline.
        </Typography>
        <TextField
          label="Name in Drive"
          size="small"
          value={fileName}
          disabled={busy}
          onChange={(e) => setFileName(e.target.value)}
          helperText="Change it if this card already has a recording with this name."
          slotProps={{ htmlInput: { maxLength: 200 } }}
        />
        <BlossomServerField value={selectedServer} onChange={setSelectedServer} disabled={busy} />
        <Problem text={problem} />
      </DialogContent>
      <DialogActions>
        <Button color="inherit" onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button
          variant="contained"
          onClick={() => void upload()}
          disabled={busy || !media.path || !fileName.trim()}
          startIcon={
            busy ? <CircularProgress size={14} color="inherit" /> : <CloudUpload size={16} />
          }
        >
          {busy ? "Uploading…" : "Upload to Drive"}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

function CardMediaItem({
  projectId,
  cardId,
  commentId,
  media,
  away,
}: {
  projectId: string;
  cardId: string;
  commentId: string;
  media: CardMedia;
  away?: boolean;
}) {
  const [uploaded, setUploaded] = useState<{
    drive: DriveFileRef;
    path?: string;
    size?: number;
    modifiedAt?: number;
  } | null>(null);
  const uploadedForCurrent =
    uploaded &&
    uploaded.path === media.path &&
    uploaded.size === media.size &&
    uploaded.modifiedAt === media.modifiedAt
      ? uploaded.drive
      : null;
  const drive = media.drive ?? uploadedForCurrent;
  const [url, setUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const { name, kind, mime, path, size, modifiedAt } = media;
  const driveKey = drive
    ? `${drive.blobHash ?? drive.hash ?? ""}:${drive.server}:${drive.encryptionKey}`
    : "";
  const latestDrive = useRef(drive);
  latestDrive.current = drive;
  const playbackRef = useRef<MediaPlayback | null>(null);
  const mediaRef = useRef<HTMLVideoElement | HTMLAudioElement | null>(null);
  const recoveringRef = useRef(false);
  const retriesRef = useRef(0);
  const failedAtRef = useRef<number | null>(null);
  const pendingRestore = useRef<{ at: number; playing: boolean } | null>(null);
  /** Where to resume after "Try again" reopens the media from scratch. */
  const resumeRef = useRef<{ at: number; playing: boolean } | null>(null);
  const prevDriveKey = useRef(driveKey);

  useEffect(() => {
    let live = true;
    setProblem(null);
    retriesRef.current = 0;
    failedAtRef.current = null;
    pendingRestore.current = null;
    if (prevDriveKey.current !== driveKey) {
      prevDriveKey.current = driveKey;
      resumeRef.current = null;
    }
    if (!latestDrive.current) {
      setUrl(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    openCardMedia({
      name,
      kind,
      mime,
      ...(path ? { path } : {}),
      ...(size !== undefined ? { size } : {}),
      drive: latestDrive.current,
    }).then(
      (opened) => {
        if (!live) {
          opened.release();
          return;
        }
        playbackRef.current = opened;
        setUrl(opened.url);
        setLoading(false);
      },
      (e) => {
        if (!live) return;
        setUrl(null);
        setProblem(message(e));
        setLoading(false);
      },
    );
    return () => {
      live = false;
      if (playbackRef.current) {
        playbackRef.current.release();
        playbackRef.current = null;
      }
    };
  }, [driveKey, name, kind, mime, path, size, modifiedAt, reloadKey]);

  const onLoadedMetadata = (el: HTMLVideoElement | HTMLAudioElement) => {
    const pending = pendingRestore.current ?? resumeRef.current;
    if (!pending) return;
    pendingRestore.current = null;
    resumeRef.current = null;
    if (pending.at > 0 && Number.isFinite(pending.at)) {
      try {
        el.currentTime = pending.at;
      } catch {
        /* not seekable yet; leave at the start */
      }
    }
    if (pending.playing) void el.play().catch(() => {});
  };

  const onTimeUpdate = (el: HTMLVideoElement | HTMLAudioElement) => {
    if (failedAtRef.current === null || el.currentTime <= failedAtRef.current + 0.5) return;
    // Only once playback has really moved past the failed spot is another retry allowed.
    retriesRef.current = 0;
    failedAtRef.current = null;
  };

  const recoverStream = async () => {
    const driveNow = latestDrive.current;
    const current = playbackRef.current;
    if (recoveringRef.current) return;
    if (!driveNow || !current?.streamId) {
      setProblem("Couldn't play this recording.");
      return;
    }
    recoveringRef.current = true;
    const el = mediaRef.current;
    const at = el?.currentTime ?? 0;
    const playing = !!el && !el.paused;
    failedAtRef.current = at;
    pendingRestore.current = { at, playing };
    resumeRef.current = { at, playing };
    try {
      current.release();
      if (retriesRef.current < 1) {
        retriesRef.current += 1;
        // Wait a little first, then register the same session again so the worker
        // (possibly stopped while the card was idle) serves the retried load.
        await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
        if (playbackRef.current !== current) return;
        const reopened = await openMediaSession(driveNow, current.streamId);
        if (playbackRef.current !== current) {
          reopened.release();
          return;
        }
        playbackRef.current = reopened;
        el?.load();
      } else {
        // Streaming still fails after the retry: fall back to decrypting the whole file,
        // retrying briefly so a short network drop doesn't leave the player dead.
        let lastError: unknown;
        const waits = [0, ...DOWNLOAD_RETRY_DELAYS_MS];
        for (const wait of waits) {
          if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
          if (playbackRef.current !== current) return;
          try {
            const blobUrl = await downloadDriveBlobUrl(driveNow);
            if (playbackRef.current !== current) return;
            playbackRef.current = { url: blobUrl, release: () => {} };
            setUrl(blobUrl);
            return;
          } catch (e) {
            lastError = e;
          }
        }
        throw lastError;
      }
    } catch (e) {
      pendingRestore.current = null;
      playbackRef.current = null;
      setProblem(message(e));
    } finally {
      recoveringRef.current = false;
    }
  };

  const tryAgain = () => {
    if (!resumeRef.current) {
      const el = mediaRef.current;
      resumeRef.current = {
        at: failedAtRef.current ?? (el && Number.isFinite(el.currentTime) ? el.currentTime : 0),
        playing: !!el && !el.paused,
      };
    }
    setProblem(null);
    setUrl(null);
    setLoading(true);
    setReloadKey((n) => n + 1);
  };

  const player = url ? (
    kind === "video" ? (
      <Box
        component="video"
        ref={(el: HTMLVideoElement | null) => {
          mediaRef.current = el;
        }}
        controls
        playsInline
        preload="metadata"
        src={url}
        aria-label={name}
        onLoadedMetadata={(e) => onLoadedMetadata(e.currentTarget)}
        onTimeUpdate={(e) => onTimeUpdate(e.currentTarget)}
        onError={() => void recoverStream()}
        sx={{
          width: "100%",
          maxHeight: 360,
          display: "block",
          borderRadius: 1,
          bgcolor: "#000",
        }}
      />
    ) : kind === "image" ? (
      <Box
        component="img"
        src={url}
        alt={name}
        sx={{ maxWidth: "100%", maxHeight: 360, borderRadius: 1, display: "block" }}
      />
    ) : (
      <Box
        component="audio"
        ref={(el: HTMLAudioElement | null) => {
          mediaRef.current = el;
        }}
        controls
        src={url}
        aria-label={name}
        onLoadedMetadata={(e) => onLoadedMetadata(e.currentTarget)}
        onTimeUpdate={(e) => onTimeUpdate(e.currentTarget)}
        onError={() => void recoverStream()}
        sx={{ width: "100%" }}
      />
    )
  ) : null;

  return (
    <Box sx={{ mt: 1 }}>
      {player}
      {!url && loading && (
        <Box sx={{ display: "flex", alignItems: "center", gap: 1, py: 1 }}>
          <CircularProgress size={14} />
          <Typography sx={{ fontSize: 13, color: "text.secondary" }}>Opening {name}…</Typography>
        </Box>
      )}
      {problem && (
        <Box sx={{ display: "flex", alignItems: "center", gap: 1, flexWrap: "wrap" }}>
          <Box sx={{ flex: 1, minWidth: 0 }}>
            <Problem text={problem} />
          </Box>
          {drive && (
            <Button size="small" variant="outlined" color="inherit" onClick={tryAgain}>
              Try again
            </Button>
          )}
        </Box>
      )}
      {!url && !loading && !problem && !drive && (!path || away) && (
        <Typography sx={{ fontSize: 13, color: "text.secondary", py: 0.5 }}>
          {name} is on the computer. Connect to it to save it to Drive.
        </Typography>
      )}
      {!url && !loading && !problem && !drive && path && !away && (
        <Typography sx={{ fontSize: 13, color: "text.secondary", py: 0.5 }}>
          Save this recording to Formstr Drive to play it on all your devices.
        </Typography>
      )}
      <Box sx={{ display: "flex", alignItems: "center", gap: 1, mt: 0.75, flexWrap: "wrap" }}>
        <Typography noWrap sx={{ fontSize: 12.5, color: "text.secondary", flex: 1, minWidth: 0 }}>
          {name}
          {size !== undefined ? ` · ${formatBytes(size)}` : ""}
        </Typography>
        {drive ? (
          <Typography sx={{ fontSize: 12.5, color: "success.main" }}>
            Saved to Formstr Drive
          </Typography>
        ) : path && !away ? (
          <Button
            size="small"
            variant="outlined"
            color="inherit"
            aria-label={`Save ${name} to Formstr Drive`}
            onClick={() => setSaving(true)}
          >
            Save to Drive
          </Button>
        ) : null}
      </Box>
      {saving && (
        <UploadMediaDialog
          projectId={projectId}
          cardId={cardId}
          commentId={commentId}
          media={media}
          onClose={() => setSaving(false)}
          onUploaded={(next) => setUploaded({ drive: next, path, size, modifiedAt })}
        />
      )}
    </Box>
  );
}

/** Everything a comment names that can be played or shown inline. */
export function CardMediaList({
  projectId,
  cardId,
  commentId,
  media,
  away,
}: {
  projectId: string;
  cardId: string;
  commentId: string;
  media?: CardMedia[];
  away?: boolean;
}) {
  if (!media?.length) return null;
  return (
    <>
      {media.map((m, i) => (
        <CardMediaItem
          key={`${m.path ?? m.drive?.blobHash ?? m.drive?.hash ?? m.name}-${i}`}
          projectId={projectId}
          cardId={cardId}
          commentId={commentId}
          media={m}
          away={away}
        />
      ))}
    </>
  );
}
