import { Box, Button, ButtonBase, Typography } from "@mui/material";
import { CalendarClock, Folder, FolderKanban, Inbox, MessagesSquare } from "lucide-react";
import type { ReactNode } from "react";
import { useLocation, useNavigate } from "react-router-dom";

import { useAuthStore } from "../stores";

import { KarmAccount } from "./KarmAccount";
import { KarmMark } from "./KarmMark";
import { isDesktopApp } from "./platform";

const TABS = [
  { label: "Overview", path: "/overview", icon: Inbox },
  { label: "Conversations", path: "/agent", icon: MessagesSquare },
  { label: "Projects", path: "/projects", icon: FolderKanban },
  { label: "Scheduled", path: "/scheduled", icon: CalendarClock },
  { label: "Files", path: "/files", icon: Folder },
];

/** On phones: Karm's main pages, one tap apart. */
export function KarmTabs() {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  return (
    <Box
      component="nav"
      aria-label="Karm"
      sx={{
        display: { xs: "flex", md: "none" },
        flexShrink: 0,
        borderTop: 1,
        borderColor: "divider",
        pb: "env(safe-area-inset-bottom)",
      }}
    >
      {TABS.map(({ label, path, icon: Icon }) => {
        const on = pathname.startsWith(path);
        return (
          <ButtonBase
            key={path}
            aria-current={on ? "page" : undefined}
            onClick={() => navigate(path)}
            sx={{
              flex: 1,
              flexDirection: "column",
              gap: 0.25,
              py: 0.75,
              fontFamily: "inherit",
              fontSize: 11,
              fontWeight: on ? 600 : 400,
              color: on ? "text.primary" : "text.secondary",
            }}
          >
            <Icon size={18} />
            {label}
          </ButtonBase>
        );
      })}
    </Box>
  );
}

/** A scrolling page with the phone tabs under it. */
export function KarmScreen({ children, wide }: { children: ReactNode; wide?: boolean }) {
  return (
    <Box sx={{ display: "flex", flexDirection: "column", height: "100%", minHeight: 0 }}>
      <Box sx={{ flex: 1, minHeight: 0, overflowY: "auto" }}>
        <Box sx={{ maxWidth: wide ? 1240 : 780, mx: "auto", px: { xs: 2, md: 3 }, py: 3 }}>
          {children}
        </Box>
      </Box>
      <KarmTabs />
    </Box>
  );
}

/** For people who don't have it on their computer yet. */
export function GetKarm() {
  const navigate = useNavigate();
  if (isDesktopApp()) return null;
  return (
    <Typography component="div" sx={{ fontSize: 14, color: "text.secondary" }}>
      Karm isn’t on your computer yet?{" "}
      <Button size="small" onClick={() => navigate("/download")}>
        Get Karm
      </Button>
    </Typography>
  );
}

/** Shown until this device is connected to a computer. */
export function ConnectPrompt() {
  const navigate = useNavigate();
  const signedIn = useAuthStore((s) => !!s.pubkey);
  return (
    <Box sx={{ maxWidth: 440, mx: "auto", px: 3, py: 8, textAlign: "center" }}>
      <Box sx={{ display: "flex", justifyContent: "flex-end", mb: 1 }}>
        <KarmAccount />
      </Box>
      <Box sx={{ mb: 2 }}>
        <KarmMark />
      </Box>
      <Typography variant="h5" sx={{ fontWeight: 600, mb: 1 }}>
        Connect to your computer
      </Typography>
      <Typography color="text.secondary" sx={{ mb: 3 }}>
        Your agent runs on your computer. Connect this device to use it from here.
      </Typography>
      <Button
        variant="contained"
        size="large"
        onClick={() => navigate(isDesktopApp() ? "/devices" : "/pair")}
      >
        Connect to my computer
      </Button>
      {signedIn ? (
        <>
          <Typography sx={{ mt: 2, fontSize: 14, color: "text.secondary" }}>
            Signed in with the same account as your computer? Karm will find it and connect
            automatically.
          </Typography>
          <Button
            sx={{ display: "block", mx: "auto", mt: 1 }}
            onClick={() => navigate("/projects")}
          >
            See my shared projects
          </Button>
          <Button
            sx={{ display: "block", mx: "auto", mt: 0.5 }}
            onClick={() => navigate("/devices")}
          >
            Devices &amp; home nodes
          </Button>
        </>
      ) : (
        <Typography sx={{ mt: 3, fontSize: 14, color: "text.secondary" }}>
          Projects you’ve shared or joined open without a computer. Sign in with the account you use
          on your computer to find it automatically.
        </Typography>
      )}
      {!isDesktopApp() && (
        <Box sx={{ mt: 3 }}>
          <GetKarm />
        </Box>
      )}
    </Box>
  );
}
