import {
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Typography,
} from "@mui/material";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";

import { getTransportNpub } from "../ai/acp/transportIdentity";
import { useSettingsStore } from "../stores/settingsStore";

import { useAgentStore } from "./agentStore";
import { ROUTE_LABEL, useConnectionStats, type RelayStats } from "./connectionStats";
import { forgetHomeNode, savedHomeNode } from "./homeNodeLink";

const short = (npub: string) => `${npub.slice(0, 12)}…${npub.slice(-6)}`;

function since(at: number | null, now: number): string {
  if (!at) return "never";
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 2) return "just now";
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  return `${Math.floor(s / 3600)}h ago`;
}

function Dot({ on }: { on: boolean }) {
  return (
    <Box
      component="span"
      sx={{
        display: "inline-block",
        width: 8,
        height: 8,
        borderRadius: "50%",
        bgcolor: on ? "#0f9f6e" : "#d4d4d0",
        flexShrink: 0,
      }}
    />
  );
}

function RelayRow({ r, isLast, now }: { r: RelayStats; isLast: boolean; now: number }) {
  return (
    <Box sx={{ py: 1.25, borderTop: 1, borderColor: "divider" }}>
      <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
        <Dot on={r.connected && !r.lastError} />
        <Typography sx={{ fontWeight: 600, fontSize: 14, flex: 1 }}>
          {ROUTE_LABEL[r.kind]}
        </Typography>
        {isLast && (
          <Typography sx={{ fontSize: 11.5, fontWeight: 600, color: "success.main" }}>
            DELIVERING
          </Typography>
        )}
      </Box>
      <Typography
        component="code"
        sx={{ display: "block", fontSize: 12, color: "text.secondary", ml: 2, mt: 0.25 }}
      >
        {r.url}
      </Typography>
      <Typography sx={{ fontSize: 12.5, color: "text.secondary", ml: 2, mt: 0.5 }}>
        {r.connected ? "Connected" : "Not connected"}
        {r.lastSendMs !== null && ` · accepts in ${r.lastSendMs} ms`}
        {` · ${r.sent} sent`}
        {r.failed > 0 && ` · ${r.failed} failed`}
        {` · first to deliver ${r.firstDeliveries}× (last ${since(r.lastDeliveryAt, now)})`}
      </Typography>
      {r.lastError && (
        <Typography sx={{ fontSize: 12.5, color: "error.main", ml: 2 }}>
          Last problem: {r.lastError}
        </Typography>
      )}
    </Box>
  );
}

/**
 * The connection, for anyone who wants to look: every route your messages
 * take to the computer, whether each is up and how fast, and which one is
 * actually delivering the replies.
 */
export function ConnectionDetails({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { relays, last } = useConnectionStats();
  const status = useAgentStore((s) => s.status);
  const startupError = useAgentStore((s) =>
    s.status === "offline" && !s.trouble ? s.problem : null,
  );
  const switchNode = useAgentStore((s) => s.switchNode);
  const homeNodes = useSettingsStore((s) => s.homeNodes);
  const activeNpub = useSettingsStore((s) => s.activeHomeNodeNpub);
  const node = savedHomeNode();
  const navigate = useNavigate();
  const [now, setNow] = useState(() => Date.now());
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!open) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [open]);

  const list = Object.values(relays).sort(
    (a, b) =>
      ["this-computer", "home-network", "public"].indexOf(a.kind) -
      ["this-computer", "home-network", "public"].indexOf(b.kind),
  );
  const via = last ? relays[last.url] : undefined;

  const summary = !last
    ? "Nothing received from the computer yet."
    : via?.kind === "public"
      ? `Replies are coming through a public relay (${new URL(last.url).host}). Encrypted end to end; the relay sees only that two keys are talking.`
      : via?.kind === "home-network"
        ? "Replies are coming straight from your computer over your home network."
        : "Replies are coming from Karm on this computer.";

  const copy = () => {
    const report = {
      at: new Date().toISOString(),
      status,
      device: getTransportNpub(),
      computer: node ? { name: node.name, npub: node.npub, relays: node.relays } : null,
      lastDelivery: last ? { ...last, at: new Date(last.at).toISOString() } : null,
      relays: list,
      userAgent: navigator.userAgent,
    };
    navigator.clipboard.writeText(JSON.stringify(report, null, 2)).then(
      () => setCopied(true),
      () => setCopied(false),
    );
  };

  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="sm">
      <DialogTitle sx={{ pb: 0.5 }}>Connection</DialogTitle>
      <DialogContent>
        <Typography sx={{ fontSize: 14.5, mb: 0.5 }}>{startupError ?? summary}</Typography>
        {last && (
          <Typography sx={{ fontSize: 12.5, color: "text.secondary", mb: 1.5 }}>
            Last message {since(last.at, now)}.
          </Typography>
        )}
        <Typography sx={{ fontSize: 12.5, color: "text.secondary", mb: 1 }}>
          Every message goes out over all of these at once; whichever arrives first wins, so one
          route failing doesn't break the conversation.
        </Typography>
        {list.length === 0 ? (
          <Typography color="text.secondary" sx={{ fontSize: 14, py: 2 }}>
            No routes yet. Connect first.
          </Typography>
        ) : (
          list.map((r) => <RelayRow key={r.url} r={r} isLast={last?.url === r.url} now={now} />)
        )}
        <Box sx={{ borderTop: 1, borderColor: "divider", pt: 1.25, mt: 0.5 }}>
          <Typography sx={{ fontSize: 12.5, color: "text.secondary" }}>
            Computer: {node?.name ?? "not paired"} {node && <code>{short(node.npub)}</code>}
          </Typography>
          <Typography sx={{ fontSize: 12.5, color: "text.secondary" }}>
            This device: <code>{short(getTransportNpub())}</code>
          </Typography>
        </Box>
        {homeNodes.length > 0 && (
          <Box sx={{ borderTop: 1, borderColor: "divider", pt: 1.25, mt: 1.25 }}>
            <Typography sx={{ fontWeight: 600, fontSize: 14, mb: 0.5 }}>Home nodes</Typography>
            {homeNodes.map((n) => {
              const active = n.npub === activeNpub;
              return (
                <Box key={n.npub} sx={{ display: "flex", alignItems: "center", gap: 1, py: 0.75 }}>
                  <Box sx={{ flex: 1, minWidth: 0 }}>
                    <Typography sx={{ fontSize: 14 }}>
                      {n.name}
                      {active ? " · in use" : ""}
                    </Typography>
                    <Typography noWrap sx={{ fontSize: 12, color: "text.secondary" }}>
                      {n.agents?.length ? n.agents.map((a) => a.name).join(", ") : short(n.npub)}
                    </Typography>
                  </Box>
                  {!active && (
                    <Button
                      size="small"
                      onClick={() => {
                        void switchNode(n.npub);
                        onClose();
                      }}
                    >
                      Use
                    </Button>
                  )}
                  <Button
                    size="small"
                    color="inherit"
                    onClick={() => {
                      const next = homeNodes.find((x) => x.npub !== n.npub)?.npub ?? null;
                      if (active) useAgentStore.getState().disconnect({ keepSession: true });
                      forgetHomeNode(n.npub);
                      if (active) {
                        if (next) void switchNode(next);
                        else useAgentStore.getState().disconnect();
                      }
                    }}
                  >
                    Forget
                  </Button>
                </Box>
              );
            })}
            <Button
              size="small"
              sx={{ mt: 0.5 }}
              onClick={() => {
                onClose();
                navigate("/devices");
              }}
            >
              See all devices &amp; home nodes
            </Button>
            <Button
              size="small"
              sx={{ mt: 0.5 }}
              onClick={() => {
                onClose();
                navigate("/pair");
              }}
            >
              Connect another computer
            </Button>
          </Box>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={copy}>{copied ? "Copied" : "Copy details"}</Button>
        <Button onClick={onClose} variant="contained">
          Done
        </Button>
      </DialogActions>
    </Dialog>
  );
}
