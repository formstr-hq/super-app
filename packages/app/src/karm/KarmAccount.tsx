import { Box, Button, Chip } from "@mui/material";
import { Lock, LogIn } from "lucide-react";

import { AccountMenu } from "../components/AccountMenu";
import { useAuthStore } from "../stores";

/**
 * Karm's optional sign-in control: the active account with its menu (switch,
 * unlock, sign out), or a plain "Sign in" button when signed out. Karm's
 * conversations and projects never require either.
 */
export function KarmAccount() {
  const { isLoggedIn, pubkey, locked, openAuthModal } = useAuthStore();

  if (!isLoggedIn || !pubkey) {
    return (
      <Button
        variant="outlined"
        size="small"
        startIcon={<LogIn size={14} />}
        onClick={() => openAuthModal("login")}
        sx={{ flexShrink: 0, borderColor: "divider" }}
      >
        Sign in
      </Button>
    );
  }

  return (
    <Box sx={{ display: "flex", alignItems: "center", gap: 1, minWidth: 0 }}>
      {locked && (
        <Chip
          size="small"
          icon={<Lock size={12} />}
          label="Locked"
          sx={{ bgcolor: "action.hover" }}
        />
      )}
      <AccountMenu variant="inline" />
    </Box>
  );
}
