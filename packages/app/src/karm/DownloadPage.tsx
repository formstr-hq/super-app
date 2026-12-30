/** Get Karm onto a computer: the right installer, what to click past, and what's next. */
import { Box, Button, CircularProgress, Link, Typography } from "@mui/material";
import { Copy, Download as DownloadIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";

import { copyText } from "../lib/clipboard";

import {
  findDownloads,
  INSTALLERS,
  RELEASES_URL,
  systemOf,
  type Download,
  type InstallerId,
  type System,
} from "./downloads";
import { KarmMark } from "./KarmMark";
import { isDesktopApp, isPhoneApp, KARM_WEB_URL } from "./platform";

/** The builds aren't signed yet, so the computer warns about them. */
const WARNINGS: Partial<Record<System, string>> = {
  windows: "Windows will warn that it doesn’t know Karm. Choose “More info”, then “Run anyway”.",
  mac: "macOS will say it can’t verify Karm. Try to open it once, then go to System Settings → Privacy & Security → Open Anyway.",
};

function Installer({ name, download, main }: { name: string; download: Download; main?: boolean }) {
  return (
    <Button
      fullWidth
      variant={main ? "contained" : "text"}
      size={main ? "large" : "medium"}
      href={download.url}
      rel="noreferrer noopener"
      startIcon={<DownloadIcon size={main ? 18 : 15} />}
      sx={{ justifyContent: main ? "center" : "flex-start", ...(main && { py: 1.5, mb: 1 }) }}
    >
      {main ? `Download for ${name}` : name}
      <Box component="span" sx={{ ml: 1, fontWeight: 400, fontSize: 13, opacity: 0.75 }}>
        {download.version} · {download.size} MB
      </Box>
    </Button>
  );
}

export function DownloadPage() {
  const navigate = useNavigate();
  const [found, setFound] = useState<Partial<Record<InstallerId, Download>>>();
  const [copied, setCopied] = useState(false);
  const system = systemOf();
  const phone = system === "phone";
  useEffect(() => {
    let current = true;
    findDownloads().then(
      (d) => current && setFound(d),
      () => current && setFound({}),
    );
    return () => void (current = false);
  }, []);

  const row = ({ id, name }: (typeof INSTALLERS)[number], main = false) =>
    found?.[id] && <Installer key={id} name={name} download={found[id]} main={main} />;
  const mine = phone ? [] : INSTALLERS.filter((i) => i.system === system && found?.[i.id]);
  const others = INSTALLERS.filter((i) => !mine.includes(i) && found?.[i.id]);
  // An app's own address isn't one another device can open.
  const here = `${isPhoneApp() || isDesktopApp() ? KARM_WEB_URL : window.location.origin}/download`;

  return (
    <Box sx={{ minHeight: "100dvh", maxWidth: 480, mx: "auto", px: 3, py: 5 }}>
      <KarmMark />
      <Typography component="h1" variant="h4" sx={{ fontWeight: 600, mt: 2, mb: 1 }}>
        Get Karm on your computer
      </Typography>
      <Typography color="text.secondary" sx={{ mb: 3 }}>
        Your agents work there, with your own files. Then use them from any device.
      </Typography>

      {phone && (
        <Box sx={{ mb: 3 }}>
          <Typography sx={{ mb: 1 }}>Open this page on your computer:</Typography>
          <Typography
            sx={{ fontFamily: "monospace", fontSize: 14, overflowWrap: "anywhere", mb: 1.5 }}
          >
            {here}
          </Typography>
          <Button
            variant="contained"
            startIcon={<Copy size={16} />}
            onClick={() => void copyText(here).then(setCopied)}
          >
            {copied ? "Copied" : "Copy the link"}
          </Button>
        </Box>
      )}
      {!found && <CircularProgress size={24} aria-label="Looking for the newest version" />}
      {mine.map((i) => row(i, true))}
      {system === "mac" && mine.length > 1 && (
        <Typography sx={{ fontSize: 14, color: "text.secondary", mb: 1 }}>
          Not sure which? See Apple menu → About This Mac.
        </Typography>
      )}
      {mine.length > 0 && WARNINGS[system] && (
        <Typography sx={{ fontSize: 14, color: "text.secondary", mb: 1 }}>
          {WARNINGS[system]}
        </Typography>
      )}
      {others.length > 0 && (
        <Box sx={{ mt: 2 }}>
          <Typography sx={{ fontSize: 14, fontWeight: 600, mb: 0.5 }}>
            {mine.length ? "For another device" : "All downloads"}
          </Typography>
          {others.map((i) => row(i))}
        </Box>
      )}
      {found && (
        <Typography sx={{ mt: 1.5, fontSize: 14, color: "text.secondary" }}>
          {!mine.length && !others.length && "The newest version couldn’t be looked up. "}
          <Link href={RELEASES_URL} target="_blank" rel="noreferrer noopener">
            All versions on GitHub
          </Link>
        </Typography>
      )}

      <Typography component="h2" sx={{ fontWeight: 600, mt: 4, mb: 1 }}>
        Then
      </Typography>
      <Box component="ol" sx={{ m: 0, pl: 2.5, mb: 3, "& li": { mb: 0.75 } }}>
        <li>Install and open Karm on your computer.</li>
        <li>There, go to Devices and choose “Connect a device”.</li>
        <li>Come back here and connect.</li>
      </Box>
      <Button variant="outlined" size="large" fullWidth onClick={() => navigate("/pair")}>
        Connect to my computer
      </Button>
    </Box>
  );
}
