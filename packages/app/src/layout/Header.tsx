import { AppBar, Avatar, Box, IconButton, InputBase, Toolbar, Typography } from "@mui/material";
import { useTheme } from "@mui/material/styles";
import { Menu as MenuIcon, Moon, Search, Sparkles, Sun } from "lucide-react";
import { NavLink, useLocation } from "react-router-dom";

import { AccountMenu } from "../components/AccountMenu";
import { RelayStatus } from "../components/RelayStatus";
import { Wordmark } from "../components/Wordmark";
import { isDesktopApp } from "../karm/platform";
import { moduleForPath } from "../lib/moduleAccent";
import { useAuthStore, useSettingsStore } from "../stores";
import { MONO_FONT } from "../theme";

const NAV_ITEMS = [
  { label: "Conversations", path: "/agent" },
  { label: "Projects", path: "/projects" },
  { label: "Scheduled", path: "/scheduled" },
  { label: "Forms", path: "/forms" },
  { label: "Calendar", path: "/calendar" },
  { label: "Kanban", path: "/kanban" },
  { label: "Drive", path: "/drive" },
] as const;

/** In the desktop app, also the page for connecting phones and other devices. */
const navItems = () =>
  isDesktopApp() ? [...NAV_ITEMS, { label: "Devices", path: "/devices" } as const] : NAV_ITEMS;

const ROUTE_LABELS: Record<string, string> = {
  "/agent": "Karm",
  "/projects": "Projects",
  "/scheduled": "Scheduled",
  "/forms": "Forms",
  "/calendar": "Calendar",
  "/kanban": "Kanban",
  "/drive": "Drive",
};

interface HeaderProps {
  onLoginClick: () => void;
  onOpenCommandPalette?: () => void;
  isMobile: boolean;
}

export function Header({ onLoginClick, onOpenCommandPalette, isMobile }: HeaderProps) {
  const { isLoggedIn } = useAuthStore();
  const { toggleSidebar, aiPanelOpen, setAIPanelOpen, themeMode, toggleTheme } = useSettingsStore();
  const location = useLocation();
  const theme = useTheme();

  const routeLabel =
    Object.entries(ROUTE_LABELS).find(([path]) => location.pathname.startsWith(path))?.[1] ??
    "Formstr";
  const activeModule = moduleForPath(location.pathname);

  return (
    <AppBar
      position="sticky"
      elevation={0}
      sx={{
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

        {/* Brand — the asterisk carries the active module's ink */}
        <Wordmark height={30} />

        {/* Module tabs (desktop) */}
        <Box sx={{ display: { xs: "none", md: "flex" }, alignItems: "center", gap: 0.25, ml: 1 }}>
          {navItems().map(({ label, path }) => (
            <NavLink key={path} to={path} style={{ textDecoration: "none" }}>
              {({ isActive }) => (
                <Box
                  sx={{
                    px: 1.25,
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
          <Typography variant="body2" fontWeight={600} noWrap sx={{ ml: 0.5 }}>
            {routeLabel}
          </Typography>
        )}

        <Box sx={{ flex: 1 }} />

        {/* Relay asterisk — one arm per relay this module publishes to */}
        {activeModule && <RelayStatus module={activeModule} />}

        {/* Search pill */}
        {onOpenCommandPalette && (
          <>
            {/* Desktop: full pill */}
            <Box
              onClick={onOpenCommandPalette}
              sx={{
                display: { xs: "none", md: "flex" },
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
            {/* Mobile: icon only */}
            <IconButton
              size="small"
              onClick={onOpenCommandPalette}
              sx={{ display: { xs: "flex", md: "none" }, color: "text.secondary" }}
            >
              <Search size={18} />
            </IconButton>
          </>
        )}

        {/* Theme toggle */}
        <IconButton
          size="small"
          onClick={toggleTheme}
          aria-label="Toggle theme"
          sx={{ color: "text.secondary" }}
        >
          {themeMode === "dark" ? <Sun size={18} /> : <Moon size={18} />}
        </IconButton>

        {/* AI toggle */}
        <IconButton
          size="small"
          onClick={() => setAIPanelOpen(!aiPanelOpen)}
          aria-label="Toggle AI assistant"
          sx={{ color: aiPanelOpen ? "text.primary" : "text.secondary" }}
        >
          <Sparkles size={18} />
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
