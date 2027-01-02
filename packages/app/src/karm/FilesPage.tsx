import {
  Box,
  Button,
  ButtonBase,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  LinearProgress,
  MenuItem,
  TextField,
  Typography,
} from "@mui/material";
import { ArrowUp, Download, File, Folder, Image, Music, Play, X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { create } from "zustand";

import { useSettingsStore } from "../stores/settingsStore";

import { useAgentStore } from "./agentStore";
import { useBlossomServers } from "./blossomServers";
import { FileViewer } from "./FileViewer";
import {
  downloadHomeFile,
  listHomeFiles,
  NeedsCopy,
  type HomeEntry,
  type HomeListing,
} from "./homeFiles";
import { ConnectPrompt, KarmScreen } from "./KarmScreen";
import { message, Problem } from "./projectParts";
import { useTaskComputers } from "./scheduled";
import { ServerChoice } from "./ServerChoice";
import { mediaOf, rememberViewServer, useViewServers } from "./viewFile";

export function fileSize(n: number): string {
  if (n < 1000) return `${n} bytes`;
  const units = ["KB", "MB", "GB", "TB"];
  let i = -1;
  do {
    n /= 1000;
    i++;
  } while (n >= 999.5 && i < units.length - 1);
  return `${n < 10 ? n.toFixed(1) : Math.round(n)} ${units[i]}`;
}

interface Going {
  npub: string;
  entry: HomeEntry;
  received?: number;
  saved?: string;
  problem?: string;
}

/** Kept outside the page, so a download goes on while you're elsewhere in Karm. */
const useDownload = create<{ going: Going | null; asking: Going | null }>(() => ({
  going: null,
  asking: null,
}));
let stop: AbortController | null = null;

function closeDownload(): void {
  stop?.abort();
  stop = null;
  useDownload.setState({ going: null });
}

/** Goes on, and is shown, on the Files page. */
export async function download({ npub, entry }: Going, server?: string): Promise<void> {
  const abort = new AbortController();
  stop = abort;
  const show = (change: Partial<Going>) => {
    if (stop === abort) useDownload.setState({ going: { npub, entry, ...change }, asking: null });
  };
  show({});
  try {
    const saved = await downloadHomeFile(npub, entry.path, {
      server,
      signal: abort.signal,
      onProgress: (received) => show({ received }),
    });
    show({ saved });
  } catch (e) {
    if (abort.signal.aborted) return;
    if (e instanceof NeedsCopy) useDownload.setState({ going: null, asking: { npub, entry } });
    else show({ problem: message(e) });
  }
}

const ICONS = { image: Image, video: Play, audio: Music };
function EntryIcon({ entry }: { entry: HomeEntry }) {
  const media = entry.folder ? null : mediaOf(entry.name);
  const Icon = entry.folder ? Folder : media ? ICONS[media.kind] : File;
  return <Icon size={17} />;
}

const quiet = { fontSize: 13, color: "text.secondary" } as const;

/** Files on your computers: look at photos and videos, and download anything to this device. */
export function FilesPage() {
  const computers = useTaskComputers();
  const connect = useAgentStore((s) => s.connect);
  const [params, setParams] = useSearchParams();
  const computer = computers.find((c) => c.npub === params.get("on")) ?? computers[0];
  const path = params.get("at") ?? undefined;
  const npub = computer?.npub;
  // The tasks of the computer in use are known a moment before it can be asked anything else.
  const inUse = useSettingsStore((s) => s.activeHomeNodeNpub);
  const connected = useAgentStore((s) => s.status === "ready" || s.status === "working");
  // "old" is about scheduled tasks; whether it can do files is found out by asking.
  const reachable =
    npub === inUse ? connected : computer?.state === "ready" || computer?.state === "old";

  const [listing, setListing] = useState<{ npub: string; at?: string; found: HomeListing }>();
  const [problem, setProblem] = useState<string | null>(null);
  const { going, asking } = useDownload();
  const through = useViewServers((s) => (npub ? s[npub] : undefined));
  const [viewing, setViewing] = useState<Going | null>(null);

  useEffect(() => {
    void connect();
  }, [connect]);

  useEffect(() => {
    if (!npub || !reachable) return;
    let over = false;
    setProblem(null);
    listHomeFiles(npub, path).then(
      (found) => over || setListing({ npub, at: path, found }),
      (e) => over || setProblem(message(e)),
    );
    return () => {
      over = true;
    };
  }, [npub, path, reachable]);

  const go = useCallback((at: string) => npub && setParams({ on: npub, at }), [npub, setParams]);

  if (!computer)
    return (
      <KarmScreen>
        <ConnectPrompt />
      </KarmScreen>
    );

  const shown = listing?.npub === npub && listing.at === path ? listing.found : null;
  const busy = !!going && !going.saved && !going.problem;
  return (
    <KarmScreen>
      <Box sx={{ display: "flex", alignItems: "center", gap: 2, mb: 2 }}>
        <Typography component="h1" variant="h5" sx={{ fontWeight: 600, flex: 1 }}>
          Files
        </Typography>
        {computers.length > 1 ? (
          <TextField
            select
            size="small"
            label="Computer"
            value={computer.npub}
            onChange={(e) => setParams({ on: e.target.value })}
          >
            {computers.map((c) => (
              <MenuItem key={c.npub} value={c.npub}>
                {c.name}
              </MenuItem>
            ))}
          </TextField>
        ) : (
          <Typography sx={quiet}>on {computer.name}</Typography>
        )}
      </Box>

      {going && (
        <Box
          role="status"
          aria-label="Download"
          sx={{ border: 1, borderColor: "divider", borderRadius: 2, p: 1.5, mb: 2 }}
        >
          <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
            <Typography sx={{ flex: 1, minWidth: 0, fontSize: 14, overflowWrap: "anywhere" }}>
              {going.saved
                ? `${going.entry.name} is in ${going.saved}.`
                : going.problem
                  ? `${going.entry.name} wasn’t downloaded.`
                  : `Downloading ${going.entry.name}…`}
            </Typography>
            <IconButton
              size="small"
              aria-label={busy ? "Cancel download" : "Close"}
              onClick={closeDownload}
            >
              <X size={16} />
            </IconButton>
          </Box>
          {busy && (
            <LinearProgress
              sx={{ mt: 1 }}
              {...(going.received !== undefined && going.entry.size
                ? {
                    variant: "determinate" as const,
                    value: Math.min(100, (100 * going.received) / going.entry.size),
                  }
                : {})}
            />
          )}
          <Problem text={going.problem ?? null} />
        </Box>
      )}

      {!reachable && (
        <Typography role="status" sx={{ fontSize: 14, color: "text.secondary" }}>
          {computer.state === "away"
            ? `${computer.name} can’t be reached right now. It may be off or asleep.`
            : `Connecting to ${computer.name}…`}
        </Typography>
      )}
      <Problem text={problem} />
      {problem && path && (
        <Button size="small" onClick={() => setParams({ on: computer.npub })}>
          Go to the home folder
        </Button>
      )}
      {reachable && !shown && !problem && (
        <Box sx={{ display: "grid", placeItems: "center", py: 6 }}>
          <CircularProgress size={22} aria-label="Opening the folder" />
        </Box>
      )}

      {shown && !problem && (
        <>
          <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.75, mb: 1 }}>
            {shown.shortcuts.map((s) => (
              <Button
                key={`${s.name} ${s.path}`}
                size="small"
                color="inherit"
                variant={s.path === shown.path ? "outlined" : "text"}
                onClick={() => go(s.path)}
              >
                {s.name}
              </Button>
            ))}
          </Box>
          <Box sx={{ display: "flex", alignItems: "center", gap: 0.5, minHeight: 34 }}>
            {shown.parent && (
              <IconButton
                size="small"
                aria-label="Up one folder"
                title="Up one folder"
                onClick={() => go(shown.parent!)}
              >
                <ArrowUp size={16} />
              </IconButton>
            )}
            <Typography
              sx={{
                fontSize: 13.5,
                fontFamily: "monospace",
                minWidth: 0,
                overflowWrap: "anywhere",
              }}
            >
              {shown.path}
            </Typography>
          </Box>
          <Box sx={{ borderTop: 1, borderColor: "divider", mt: 0.5 }}>
            {shown.entries.map((entry) => (
              <ButtonBase
                key={entry.path}
                disabled={!entry.folder && !mediaOf(entry.name) && busy}
                aria-label={
                  entry.folder || mediaOf(entry.name)
                    ? `Open ${entry.name}`
                    : `Download ${entry.name}`
                }
                onClick={() => {
                  if (entry.folder) go(entry.path);
                  else if (mediaOf(entry.name)) setViewing({ npub: computer.npub, entry });
                  else void download({ npub: computer.npub, entry });
                }}
                sx={{
                  ...{ display: "flex", width: "100%", gap: 1.25, px: 1, py: 1.25 },
                  ...{ textAlign: "left", borderBottom: 1, borderColor: "divider" },
                  "&:hover": { bgcolor: "action.hover" },
                }}
              >
                <EntryIcon entry={entry} />
                <Box sx={{ flex: 1, minWidth: 0 }}>
                  <Typography sx={{ fontSize: 14.5, overflowWrap: "anywhere" }}>
                    {entry.name}
                  </Typography>
                  {!entry.folder && (
                    <Typography sx={quiet}>
                      {fileSize(entry.size ?? 0)}
                      {entry.changedAt && ` · ${new Date(entry.changedAt).toLocaleDateString()}`}
                    </Typography>
                  )}
                </Box>
                {!entry.folder && !mediaOf(entry.name) && <Download size={16} />}
              </ButtonBase>
            ))}
          </Box>
          {shown.entries.length === 0 && (
            <Typography sx={{ ...quiet, fontSize: 14, py: 2 }}>Nothing to show here.</Typography>
          )}
          {through && (
            <Typography sx={{ ...quiet, mt: 1.5 }}>
              When this device can’t reach {computer.name} directly, photos, videos and sounds go by
              way of {through.replace("https://", "")}.{" "}
              <Button
                size="small"
                sx={{ p: 0, minWidth: 0, verticalAlign: "baseline" }}
                onClick={() => rememberViewServer(computer.npub, null)}
              >
                Ask me each time
              </Button>
            </Typography>
          )}
          {shown.truncated && (
            <Typography sx={{ ...quiet, mt: 1.5 }}>Only the first 500 are shown.</Typography>
          )}
          {shown.hidden > 0 && (
            <Typography sx={{ ...quiet, mt: 1.5 }}>
              {shown.hidden === 1 ? "1 item isn’t" : `${shown.hidden} items aren’t`} shown: hidden
              files, and those that usually hold passwords or keys.
            </Typography>
          )}
        </>
      )}

      {viewing && (
        <FileViewer
          npub={viewing.npub}
          entry={viewing.entry}
          onClose={() => setViewing(null)}
          onDownload={
            busy
              ? undefined
              : () => {
                  setViewing(null);
                  void download(viewing);
                }
          }
        />
      )}

      {asking && (
        <CopyDialog
          item={asking}
          onClose={() => useDownload.setState({ asking: null })}
          onAgree={(server) => void download(asking, server)}
        />
      )}
    </KarmScreen>
  );
}

function CopyDialog({
  item,
  onClose,
  onAgree,
}: {
  item: Going;
  onClose: () => void;
  onAgree: (server: string) => void;
}) {
  const [server, setServer] = useState(useBlossomServers.getState().selectedServer);
  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="xs">
      <DialogTitle sx={{ fontSize: 17 }}>Send it by way of a server?</DialogTitle>
      <DialogContent>
        <Typography sx={{ fontSize: 14, mb: 1 }}>
          This device can’t reach the computer directly. Karm can put an encrypted copy of{" "}
          <b>{item.entry.name}</b> ({fileSize(item.entry.size ?? 0)}) on a storage server and
          download it from there.
        </Typography>
        <Typography sx={{ ...quiet, mb: 2 }}>
          The server sees its size, not its name or what’s in it. The computer asks the server to
          delete the copy when you have it, or within about an hour.
        </Typography>
        <ServerChoice server={server} onChange={setServer} />
      </DialogContent>
      <DialogActions>
        <Button color="inherit" onClick={onClose}>
          Cancel
        </Button>
        <Button variant="contained" onClick={() => onAgree(server)}>
          Send and download
        </Button>
      </DialogActions>
    </Dialog>
  );
}
