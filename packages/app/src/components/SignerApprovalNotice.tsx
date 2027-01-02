import { Box, Button, CircularProgress, Typography } from "@mui/material";

import {
  hideSignerApprovals,
  useSignerApproval,
  type SignerApproval,
} from "../auth/signerApproval";

const WHERE: Record<SignerApproval, string> = {
  extension: "Approve the request in your browser extension.",
  remote: "Approve the request in your remote signer.",
  "signer-app": "Approve the request in your signer app.",
};

/**
 * A fixed bar above the app and its dialogs while something waits for the
 * person to approve it in their signer. Mounted once at the root so it also
 * shows on /pair, while scrolled, and on top of a full-screen card on a phone.
 */
export function SignerApprovalNotice() {
  const pending = useSignerApproval((s) => s.pending);
  const kind = useSignerApproval((s) => s.kind);
  const slow = useSignerApproval((s) => s.slow);
  if (!pending || !kind) return null;
  return (
    <Box
      role="status"
      aria-live="polite"
      sx={{
        position: "fixed",
        top: 0,
        left: 0,
        right: 0,
        zIndex: (t) => t.zIndex.modal + 2,
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        gap: 1,
        px: 2,
        pt: "calc(8px + env(safe-area-inset-top, 0px))",
        pb: 1,
        bgcolor: "background.paper",
        borderBottom: 1,
        borderColor: "divider",
        boxShadow: 3,
      }}
    >
      <CircularProgress size={14} color="warning" aria-hidden />
      <Typography sx={{ fontSize: 13, fontWeight: 600, flexShrink: 0 }}>
        Waiting for signer approval
      </Typography>
      <Typography
        sx={{ fontSize: 13, color: "text.secondary", minWidth: 0, overflowWrap: "anywhere" }}
      >
        {slow ? "Your signer hasn’t answered. It may be offline." : WHERE[kind]}
        {pending > 1 ? ` ${pending} requests are waiting.` : ""}
      </Typography>
      {slow && (
        <Button
          size="small"
          color="inherit"
          onClick={hideSignerApprovals}
          sx={{ ml: "auto", flexShrink: 0 }}
        >
          Hide
        </Button>
      )}
    </Box>
  );
}
