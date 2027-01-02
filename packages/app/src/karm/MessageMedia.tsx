/** Photos, videos and sounds on the computer that an agent's message names. */
import { Box, ButtonBase, Typography } from "@mui/material";
import { Image, Music, Play } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";

import { useSettingsStore } from "../stores/settingsStore";

import { useAgentStore } from "./agentStore";
import { download, fileSize } from "./FilesPage";
import { FileViewer } from "./FileViewer";
import type { HomeEntry } from "./homeFiles";
import {
  findNamed,
  linesWithMedia,
  mediaOf,
  SMALL,
  smallFile,
  useViewServers,
  type MediaKind,
} from "./viewFile";

const ICONS = { image: Image, video: Play, audio: Music };

export function MessageMedia({ text }: { text: string }) {
  const lines = linesWithMedia(text);
  return lines ? <Named lines={lines} /> : null;
}

/** True from when it's first (nearly) on the screen: old messages load nothing. */
function useSeen() {
  const ref = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState(typeof IntersectionObserver === "undefined");
  useEffect(() => {
    if (seen || !ref.current) return;
    const watch = new IntersectionObserver(
      (all) => all.some((e) => e.isIntersecting) && setSeen(true),
      { rootMargin: "200px" },
    );
    watch.observe(ref.current);
    return () => watch.disconnect();
  }, [seen]);
  return { ref, seen };
}

function Named({ lines }: { lines: string }) {
  const { ref, seen } = useSeen();
  const npub = useSettingsStore((s) => s.activeHomeNodeNpub);
  const sessionId = useAgentStore((s) => s.sessionId);
  const reachable = useAgentStore((s) => s.status === "ready" || s.status === "working");
  const [files, setFiles] = useState<HomeEntry[]>([]);
  const [viewing, setViewing] = useState<HomeEntry | null>(null);
  const navigate = useNavigate();

  useEffect(() => {
    if (!seen || !npub || !sessionId || !reachable) return;
    let over = false;
    // An older Karm on the computer can't look them up: then there's just the text.
    findNamed(npub, sessionId, lines).then(
      (f) => over || setFiles(f),
      () => {},
    );
    return () => {
      over = true;
    };
  }, [seen, npub, sessionId, reachable, lines]);

  return (
    <Box ref={ref} sx={{ minHeight: "1px" }}>
      {!!npub && files.length > 0 && (
        <Box aria-label="Files" sx={{ display: "flex", flexWrap: "wrap", gap: 1, my: 1 }}>
          {files.map((f) => (
            <Preview key={f.path} npub={npub} file={f} onOpen={() => setViewing(f)} />
          ))}
        </Box>
      )}
      {!!npub && viewing && (
        <FileViewer
          npub={npub}
          entry={viewing}
          onClose={() => setViewing(null)}
          onDownload={() => {
            void download({ npub, entry: viewing });
            void navigate(`/files?on=${npub}`);
          }}
        />
      )}
    </Box>
  );
}

const frame = { border: 1, borderColor: "divider", borderRadius: 2, overflow: "hidden" } as const;

function Preview({ npub, file, onOpen }: { npub: string; file: HomeEntry; onOpen: () => void }) {
  const { kind, type } = mediaOf(file.name)!;
  const isSmall = !!file.size && file.size <= SMALL;
  const server = useViewServers((s) => s[npub]);
  const [url, setUrl] = useState<string | null>(null);
  const [waiting, setWaiting] = useState(isSmall);

  useEffect(() => {
    if (!isSmall) return;
    let over = false;
    let made: string | undefined;
    setWaiting(true);
    smallFile(npub, file, type).then(
      (blob) => {
        if (over) return;
        made = URL.createObjectURL(blob);
        setUrl(made);
      },
      // Opening it says what's wrong, or asks.
      () => over || setWaiting(false),
    );
    return () => {
      over = true;
      if (made) URL.revokeObjectURL(made);
      setUrl(null);
    };
  }, [npub, file, type, isSmall, server]);

  const cannot = () => {
    setUrl(null);
    setWaiting(false);
  };
  if (!url && !waiting) return <Chip kind={kind} file={file} onOpen={onOpen} />;
  if (kind === "audio")
    return (
      <audio
        controls
        src={url ?? undefined}
        aria-label={file.name}
        title={file.name}
        style={{ maxWidth: "100%" }}
        onError={() => url && cannot()}
      />
    );
  // As high before it's here as after, so what you're reading doesn't move.
  const fit = { display: "block", height: 180, maxWidth: "100%", objectFit: "contain" } as const;
  return (
    <Box sx={{ ...frame, maxWidth: "100%", minWidth: 120, height: 182, bgcolor: "action.hover" }}>
      {url && kind === "video" && (
        <video
          controls
          playsInline
          preload="metadata"
          src={url}
          aria-label={file.name}
          style={fit}
          onError={cannot}
        />
      )}
      {url && kind === "image" && (
        <ButtonBase
          onClick={onOpen}
          aria-label={`Open ${file.name}`}
          title={file.name}
          sx={{ maxWidth: "100%" }}
        >
          <img src={url} alt={file.name} style={fit} onError={cannot} />
        </ButtonBase>
      )}
    </Box>
  );
}

function Chip({ kind, file, onOpen }: { kind: MediaKind; file: HomeEntry; onOpen: () => void }) {
  const Icon = ICONS[kind];
  return (
    <ButtonBase
      onClick={onOpen}
      aria-label={`Open ${file.name}`}
      sx={{ ...frame, gap: 1, px: 1.25, py: 0.75, maxWidth: 280, textAlign: "left" }}
    >
      <Icon size={16} />
      <Box sx={{ minWidth: 0 }}>
        <Typography noWrap sx={{ fontSize: 13 }}>
          {file.name}
        </Typography>
        <Typography sx={{ fontSize: 11.5, color: "text.secondary" }}>
          {fileSize(file.size ?? 0)}
        </Typography>
      </Box>
    </ButtonBase>
  );
}
