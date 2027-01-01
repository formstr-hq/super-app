import type { Org } from "@formstr/concord";
import { Box, Button, Typography } from "@mui/material";
import { useState, type ReactNode } from "react";

import { useAgentStore } from "./agentStore";
import { savedHomeNode } from "./homeNodeLink";
import { letComputerIn, useComputerInOrg, useOrgsStore } from "./orgs";
import { message, Problem } from "./projectParts";

/** Adds the connected computer as this account's bot in an organization. */
export function AddComputer({ org, boxed }: { org: Org; boxed?: boolean }) {
  // It changes in place; this says when.
  useOrgsStore((s) => s.version);
  const me = useOrgsStore((s) => s.account);
  const connected = useAgentStore((s) => s.status === "ready" || s.status === "working");
  const inOrg = useComputerInOrg(org.id);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  if (!me || !org.ready) return null;
  const wrap = (children: ReactNode) =>
    boxed ? (
      <Box sx={{ mb: 2, p: 1.5, border: 1, borderColor: "divider", borderRadius: 2 }}>
        {children}
      </Box>
    ) : (
      <Box sx={{ mt: 2 }}>{children}</Box>
    );
  if (inOrg) {
    return wrap(
      <Typography sx={{ fontSize: 14 }}>
        {savedHomeNode()?.name ?? "This computer"} is already in {org.name} as your bot.
      </Typography>,
    );
  }
  // Asking this computer which bot key it uses.
  if (inOrg === undefined) return null;
  const removed = org.removedBots().some((b) => b.computerOf === me);
  const add = async () => {
    setBusy(true);
    setProblem(null);
    try {
      await letComputerIn(org);
    } catch (e) {
      setProblem(message(e));
    } finally {
      setBusy(false);
    }
  };
  const inner = (
    <>
      <Button
        variant="outlined"
        size="small"
        disabled={busy || !connected}
        onClick={() => void add()}
      >
        {busy ? "Adding your computer…" : "Add your computer to this organization"}
      </Button>
      <Typography sx={{ mt: 0.5, fontSize: 13, color: "text.secondary" }}>
        {connected
          ? "Adds the computer in use right now (see Devices & home nodes) as your bot. It works on cards under your name, also while the app is closed. To add another computer, switch to it there first."
          : "Connect to your computer first, then add it here."}
        {removed && " If your computer was removed by an admin, ask one to let it back in."}
      </Typography>
      <Problem text={problem} />
    </>
  );
  return wrap(inner);
}
