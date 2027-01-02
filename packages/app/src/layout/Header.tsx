import { AppBar, Avatar, Box, IconButton, InputBase, Toolbar, Typography } from "@mui/material";
import { useTheme } from "@mui/material/styles";
import { Menu as MenuIcon, Moon, Search, Sun } from "lucide-react";
import { NavLink, useLocation } from "react-router-dom";

import { AccountMenu } from "../components/AccountMenu";
import { Wordmark } from "../components/Wordmark";
import { AlwaysListening } from "../karm/voice/AlwaysListening";
import { useAuthStore, useSettingsStore } from "../stores";
import { MONO_FONT } from "../theme";

import { isFullBleedRoute } from "./fullBleed";

const NAV_ITEMS = [
  { label: "Overview", path: "/overview" },
  { label: "Conversations", path: "/agent" },
  { label: "Projects", path: "/projects" },
  { label: "Meet", path: "/meet" },
  { label: "Scheduled", path: "/scheduled" },
  { label: "Files", path: "/files" },
  { label: "Connections", path: "/connections" },
  { label: "Devices", path: "/devices" },
] as const;

const ROUTE_LABELS: Record<string, string> = {
  "/overview": "Overview",
  "/agent": "Karm",
  "/projects": "Projects",
  "/meet": "Meet",
  "/scheduled": "Scheduled",
  "/files": "Files",
  "/connections": "Connections",
  "/devices": "Devices",
};

interface HeaderProps {
  onLoginClick: () => void;
  onOpenCommandPalette?: () => void;
  isMobile: boolean;
}

export function Header({ onLoginClick, onOpenCommandPalette, isMobile }: HeaderProps) {
  const { isLoggedIn } = useAuthStore();
  const { toggleSidebar, themeMode, toggleTheme } = useSettingsStore();
  const location = useLocation();
  const theme = useTheme();

  const routeLabel =
    Object.entries(ROUTE_LABELS).find(([path]) => location.pathname.startsWith(path))?.[1] ??
    "Formstr";
  // Full-bleed pages scroll inside their own fixed-height shell below the bar;
  // adding the sticky offset there pushes the header down twice.
  const fullBleed = isFullBleedRoute(location.pathname);

  return (
    <AppBar
      position="sticky"
      elevation={0}
      sx={{
        ...(fullBleed ? {} : { top: "var(--signer-approval-space, 0px)" }),
        bgcolor: "background.default",
        borderBottom: "1px solid var(--fs-accent-line)",
        color: "text.primary",
        zIndex: theme.zIndex.appBar,
      }}
    >
      <Toolbar variant="dense" sx={{ minHeight: 48, gap: 1, px: 2 }}>
        {/* Sidebar toggle — mobile/tablet only (desktop switches modules via the tabs) */}
        <IconButton
          size="small"
          onClick={toggleSidebar}
          aria-label="Toggle sidebar"
          sx={{ color: "text.secondary", flexShrink: 0, display: { xs: "flex", md: "none" } }}
        >
          <MenuIcon size={18} />
        </IconButton>

        {/* Brand */}
        <Wordmark height={30} />

        {/* Main navigation (desktop) */}
        <Box sx={{ display: { xs: "none", md: "flex" }, alignItems: "center", gap: 0.25, ml: 1 }}>
          {NAV_ITEMS.map(({ label, path }) => (
            <NavLink key={path} to={path} style={{ textDecoration: "none" }}>
              {({ isActive }) => (
                <Box
                  sx={{
                    px: { md: 0.6, lg: 1.25 },
                    py: 0.5,
                    borderRadius: "7px",
                    fontSize: 13.5,
                    fontWeight: isActive ? 600 : 500,
                    color: isActive ? "var(--fs-accent)" : "text.secondary",
                    bgcolor: isActive ? "var(--fs-accent-tint)" : "transparent",
                    "&:hover": { bgcolor: isActive ? "var(--fs-accent-tint)" : "action.hover" },
                  }}
                >
                  {label}
                </Box>
              )}
            </NavLink>
          ))}
        </Box>

        {/* Route label (mobile only) */}
        {isMobile && (
          <Typography
            variant="body2"
            fontWeight={600}
            noWrap
            sx={{ ml: 0.5, display: { md: "none" } }}
          >
            {routeLabel}
          </Typography>
        )}

        <Box sx={{ flex: 1 }} />

        {/* Search pill */}
        {onOpenCommandPalette && (
          <>
            {/* Wide: full pill */}
            <Box
              onClick={onOpenCommandPalette}
              sx={{
                display: { xs: "none", lg: "flex" },
                alignItems: "center",
                gap: 0.75,
                bgcolor: "background.paper",
                border: `1px solid ${theme.palette.divider}`,
                borderRadius: "6px",
                px: 1.25,
                py: 0.5,
                cursor: "pointer",
                "&:hover": { bgcolor: "action.hover" },
              }}
            >
              <Search size={13} color={theme.palette.text.secondary} />
              <Typography variant="caption" sx={{ color: "text.secondary" }}>
                Search
              </Typography>
              <Box
                component="kbd"
                sx={{
                  ml: 0.75,
                  fontSize: 10,
                  bgcolor: theme.palette.divider,
                  color: "text.secondary",
                  px: 0.75,
                  py: 0.25,
                  borderRadius: "3px",
                  fontFamily: MONO_FONT,
                }}
              >
                ⌘K
              </Box>
              <InputBase sx={{ display: "none" }} />
            </Box>
            {/* Narrower: icon only */}
            <IconButton
              size="small"
              onClick={onOpenCommandPalette}
              aria-label="Search"
              sx={{ display: { xs: "flex", lg: "none" }, color: "text.secondary" }}
            >
              <Search size={18} />
            </IconButton>
          </>
        )}

        <AlwaysListening />

        {/* Theme toggle */}
        <IconButton
          size="small"
          onClick={toggleTheme}
          aria-label="Toggle theme"
          sx={{ color: "text.secondary" }}
        >
          {themeMode === "dark" ? <Sun size={18} /> : <Moon size={18} />}
        </IconButton>

        {/* User */}
        {isLoggedIn ? (
          <AccountMenu />
        ) : (
          <IconButton size="small" onClick={onLoginClick} sx={{ color: "text.secondary", ml: 0.5 }}>
            <Avatar sx={{ width: 26, height: 26, fontSize: 11 }} />
          </IconButton>
        )}
      </Toolbar>
    </AppBar>
  );
}
