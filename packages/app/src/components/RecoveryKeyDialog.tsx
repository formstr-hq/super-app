import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  TextField,
  Typography,
} from "@mui/material";
import { useState } from "react";

import { useAuthStore } from "../stores";

import { letPaint } from "./CreateAccount";
import { RecoveryKey } from "./RecoveryKey";

/** See the recovery key again. Asks for the password, even when unlocked. */
export function RecoveryKeyDialog({ onClose }: { onClose: () => void }) {
  const readRecoveryKey = useAuthStore((s) => s.readRecoveryKey);
  const [password, setPassword] = useState("");
  const [key, setKey] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const show = async () => {
    setBusy(true);
    setProblem(null);
    try {
      await letPaint();
      setKey(readRecoveryKey(password));
    } catch (e) {
      setProblem((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="xs">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (password && !key) void show();
        }}
      >
        <DialogTitle sx={{ fontSize: 18 }}>Your recovery key</DialogTitle>
        <DialogContent sx={{ display: "flex", flexDirection: "column", gap: 1.5 }}>
          <Typography sx={{ fontSize: 14 }}>
            It gets you back into your account on any device. Anyone who has it can use your
            account, so make sure nobody is looking.
          </Typography>
          {key ? (
            <RecoveryKey value={key} />
          ) : (
            <TextField
              size="small"
              type="password"
              label="Password"
              sx={{ mt: 1 }}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
              error={!!problem}
              helperText={problem}
              autoFocus
            />
          )}
        </DialogContent>
        <DialogActions>
          <Button color="inherit" onClick={onClose}>
            Close
          </Button>
          {!key && (
            <Button type="submit" variant="contained" disabled={!password || busy}>
              {busy ? "Opening…" : "Show key"}
            </Button>
          )}
        </DialogActions>
      </form>
    </Dialog>
  );
}
