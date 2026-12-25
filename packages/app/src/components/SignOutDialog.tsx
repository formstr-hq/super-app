import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Typography,
} from "@mui/material";

import { useAuthStore } from "../stores";

/** Signing out deletes this device's copy of the key, so say what it takes to come back. */
export function SignOutDialog({ onClose }: { onClose: () => void }) {
  const { method, logout, openAuthModal } = useAuthStore();
  const keptHere = method === "local";
  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="xs">
      <DialogTitle sx={{ fontSize: 18 }}>Sign out?</DialogTitle>
      <DialogContent>
        <Typography sx={{ fontSize: 14 }}>
          {keptHere
            ? "This removes your account from this device. You need your recovery key to get back in. Without it, the account is lost for good."
            : "You can sign in again the same way."}
        </Typography>
      </DialogContent>
      <DialogActions>
        {keptHere && (
          <Button sx={{ mr: "auto" }} onClick={() => openAuthModal("recovery")}>
            See recovery key
          </Button>
        )}
        <Button color="inherit" onClick={onClose}>
          Cancel
        </Button>
        <Button
          color="error"
          onClick={() => {
            void logout();
            onClose();
          }}
        >
          Sign out
        </Button>
      </DialogActions>
    </Dialog>
  );
}
