import { Box, Button, Typography } from "@mui/material";
import { Check, Copy, Download } from "lucide-react";
import { useState } from "react";

import { isDesktopApp, isPhoneApp } from "../karm/platform";
import { copyText } from "../lib/clipboard";
import { downloadTextFile } from "../lib/downloadTextFile";
import { MONO_FONT } from "../theme";

const recoveryText = (value: string) =>
  `Karm recovery key\n\n${value}\n\nAnyone with this key can use your account. Keep it private.\nTo get back in: open Karm, choose Sign in, then “Use my recovery key”.\n`;

/** A recovery key on screen, with ways to save it. */
export function RecoveryKey({
  value,
  file = ["karm-recovery-key.txt", recoveryText(value)],
}: {
  value: string;
  /** What it's saved as: a name, and what's in it. */
  file?: [name: string, text: string];
}) {
  const [copied, setCopied] = useState<boolean | null>(null);
  return (
    <>
      <Box
        data-testid="recovery-key"
        sx={{
          p: 1.5,
          border: 1,
          borderColor: "divider",
          borderRadius: 1.5,
          bgcolor: "action.hover",
          fontFamily: MONO_FONT,
          fontSize: 14,
          lineHeight: 1.7,
          wordBreak: "break-all",
          userSelect: "all",
        }}
      >
        {value}
      </Box>
      <Box sx={{ display: "flex", gap: 1 }}>
        <Button
          size="small"
          variant="outlined"
          startIcon={copied ? <Check size={14} /> : <Copy size={14} />}
          onClick={() => void copyText(value).then(setCopied)}
        >
          {copied ? "Copied" : "Copy"}
        </Button>
        {/* The desktop and phone apps can't save a file this way. */}
        {!isDesktopApp() && !isPhoneApp() && (
          <Button
            size="small"
            variant="outlined"
            startIcon={<Download size={14} />}
            onClick={() => downloadTextFile(file[0], "text/plain", file[1])}
          >
            Save as a file
          </Button>
        )}
      </Box>
      {copied === false && (
        <Typography role="alert" sx={{ fontSize: 13, color: "error.main" }}>
          Couldn’t copy it. Select the key and copy it yourself, or write it down.
        </Typography>
      )}
    </>
  );
}
