/**
 * On the computer: connect a device (QR code + three-picture check) and manage
 * the devices that can use this computer's agent.
 */
import { Box, Button, Dialog, TextField, Typography } from "@mui/material";
import { Check, Copy, Laptop, MonitorSmartphone, Smartphone } from "lucide-react";
import QRCode from "qrcode";
import { useCallback, useEffect, useState } from "react";

import { getTransportNpub } from "../ai/acp/transportIdentity";

import {
  adminApi,
  adminApiRaw,
  connectToOwnNode,
  type NodeStatus,
  type PairStatus,
} from "./desktopNode";
import { isDesktopApp, webPairLink } from "./platform";
import { reachability } from "./relayStatus";

function Row({
  ok,
  title,
  text,
  action,
}: {
  ok: boolean;
  title: string;
  text: string;
  action?: React.ReactNode;
}) {
  return (
    <Box
      sx={{
        display: "flex",
        gap: 1.75,
        alignItems: "center",
        py: 1.75,
        borderBottom: 1,
        borderColor: "divider",
      }}
    >
      <Box
        sx={{
          width: 26,
          height: 26,
          borderRadius: "50%",
          display: "grid",
          placeItems: "center",
          flexShrink: 0,
          bgcolor: ok ? "success.main" : "transparent",
          border: ok ? 0 : 1.5,
          borderColor: "divider",
          color: "#fff",
        }}
      >
        {ok && <Check size={15} />}
      </Box>
      <Box sx={{ flex: 1 }}>
        <Typography sx={{ fontWeight: 600 }}>{title}</Typography>
        <Typography variant="body2" color="text.secondary">
          {text}
        </Typography>
      </Box>
      {action}
    </Box>
  );
}

export function DevicesPage() {
  const [status, setStatus] = useState<NodeStatus | null>(null);
  const [pair, setPair] = useState<PairStatus | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  /** The work folder being edited, or null. */
  const [folder, setFolder] = useState<string | null>(null);
  const [folderError, setFolderError] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const me = getTransportNpub();

  const refresh = useCallback(async () => {
    try {
      setStatus(await adminApi<NodeStatus>("/api/status"));
    } catch {
      setProblem("Karm's home node isn't answering. Try restarting Karm.");
    }
  }, []);

  useEffect(() => {
    if (!isDesktopApp()) return;
    void connectToOwnNode().then((s) =>
      s ? setStatus(s) : setProblem("Karm's home node didn't start. Try restarting Karm."),
    );
  }, []);

  // Relays come and go: keep "listening" true while the page is open.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!isDesktopApp()) return;
    const t = setInterval(() => {
      setNow(Date.now());
      adminApi<NodeStatus>("/api/status").then(setStatus, () => {});
    }, 5000);
    return () => clearInterval(t);
  }, []);
  const reach = reachability(status?.relayStatus, now);
  const [showRelays, setShowRelays] = useState(false);

  // While a code is showing, watch for a device asking to connect.
  useEffect(() => {
    if (!pair?.offer) return;
    const t = setInterval(() => {
      void adminApi<PairStatus>("/api/pair/status").then((p) => {
        setPair(p);
        if (!p.offer) void refresh();
      });
    }, 1000);
    return () => clearInterval(t);
  }, [pair?.offer, refresh]);

  const showCode = async () => {
    const offer = await adminApi<{ link: string; expiresAt: number }>("/api/pair/start", {});
    setQr(await QRCode.toDataURL(webPairLink(offer.link), { width: 440, margin: 1 }));
    setPair({ offer, pending: null });
  };

  const confirm = async (accept: boolean) => {
    await adminApi("/api/pair/confirm", { accept });
    setPair(await adminApi<PairStatus>("/api/pair/status"));
    void refresh();
  };

  const saveFolder = async () => {
    const result = await adminApiRaw("/api/cwd", { cwd: folder });
    if (result.ok) {
      setFolder(null);
      setFolderError(null);
      void refresh();
    } else setFolderError(result.error ?? "That folder didn't work.");
  };

  const [renaming, setRenaming] = useState<{ npub: string; name: string } | null>(null);
  const rename = async () => {
    if (!renaming?.name.trim()) return setRenaming(null);
    const d = status?.devices.find((x) => x.npub === renaming.npub);
    await adminApi("/api/whitelist", {
      npub: renaming.npub,
      action: "add",
      name: renaming.name.trim(),
      platform: d?.platform,
    });
    setRenaming(null);
    void refresh();
  };

  const [showAgents, setShowAgents] = useState(false);
  const makeDefault = async (id: string) => {
    await adminApi("/api/default-agent", { id });
    void refresh();
  };

  const remove = async (npub: string) => {
    await adminApi("/api/whitelist", { npub, action: "remove" });
    void refresh();
  };

  if (!isDesktopApp())
    return (
      <Box sx={{ maxWidth: 520, mx: "auto", py: 8, textAlign: "center" }}>
        <Typography variant="h5" sx={{ fontWeight: 600, mb: 1 }}>
          Devices are managed from your computer
        </Typography>
        <Typography color="text.secondary">
          Open the Karm app on the computer your agent runs on.
        </Typography>
      </Box>
    );

  const agent = status?.node.exposed.find((h) => h.default);
  const minutesLeft = pair?.offer
    ? Math.max(0, Math.round((pair.offer.expiresAt - Date.now()) / 60000))
    : 0;

  return (
    <Box sx={{ maxWidth: 720, mx: "auto", px: { xs: 2, sm: 4 }, py: 4 }}>
      <Typography variant="h5" sx={{ fontWeight: 600, mb: 0.5 }}>
        This computer is your Karm home
      </Typography>
      <Typography color="text.secondary" sx={{ mb: 2 }}>
        Your agent runs here. Your files, keys and AI account never leave it.
      </Typography>
      {problem && (
        <Typography sx={{ p: 1.5, mb: 2, borderRadius: 2, bgcolor: "#fff7e6", color: "#7a5300" }}>
          {problem}
        </Typography>
      )}

      <Row
        ok={!!status}
        title="Karm is running"
        text={status ? `${status.node.name} is ready.` : "Starting…"}
      />
      <Row
        ok={!!agent}
        title={agent ? `Your agent: ${agent.name}` : "No agent found"}
        text={
          agent
            ? (status?.node.exposed.length ?? 0) > 1
              ? `Also here: ${status!.node.exposed
                  .filter((h) => !h.default)
                  .map((h) => h.name)
                  .join(", ")}. Pick one when you start a conversation.`
              : "Works in the folders you allow and asks before running commands."
            : "Install Claude Code or opencode, then restart Karm."
        }
        action={
          (status?.node.exposed.length ?? 0) > 0 && (
            <Button onClick={() => setShowAgents((v) => !v)}>
              {showAgents ? "Done" : "Agents"}
            </Button>
          )
        }
      />
      {showAgents && status && (
        <Box sx={{ py: 1, pl: 7, borderBottom: 1, borderColor: "divider" }}>
          {status.node.exposed.map((h) => (
            <Box key={h.id} sx={{ display: "flex", alignItems: "center", gap: 1, py: 0.75 }}>
              <Box sx={{ flex: 1, minWidth: 0 }}>
                <Typography sx={{ fontSize: 14.5 }}>{h.name}</Typography>
                <Typography noWrap sx={{ fontSize: 12, color: "text.secondary" }}>
                  {Object.entries(h.defaults ?? {})
                    .map(([k, v]) => `${k}: ${v}`)
                    .join(" · ") || "Its own defaults"}
                </Typography>
              </Box>
              {h.default ? (
                <Typography sx={{ fontSize: 12.5, color: "text.secondary" }}>Default</Typography>
              ) : (
                <Button size="small" onClick={() => void makeDefault(h.id)}>
                  Make default
                </Button>
              )}
            </Box>
          ))}
          <Typography sx={{ fontSize: 12, color: "text.secondary", mt: 1 }}>
            The model you last pick for an agent becomes its default for new conversations. To add
            another agent that speaks ACP, list it under <code>agents</code> in{" "}
            <code>{status.node.configPath}</code> and restart Karm.
          </Typography>
        </Box>
      )}
      <Row
        ok={!!status?.node.cwd}
        title={`Work folder: ${status?.node.cwd ?? "…"}`}
        text="Where your agent works. New conversations start here, from any device."
        action={
          folder === null && (
            <Button onClick={() => setFolder(status?.node.cwd ?? "")} disabled={!status}>
              Change
            </Button>
          )
        }
      />
      {folder !== null && (
        <Box
          sx={{
            display: "flex",
            gap: 1,
            alignItems: "flex-start",
            py: 1.5,
            borderBottom: 1,
            borderColor: "divider",
          }}
        >
          <TextField
            size="small"
            fullWidth
            autoFocus
            label="Folder"
            placeholder="/home/you/projects"
            value={folder}
            error={!!folderError}
            helperText={folderError ?? "A full path, like /home/you/projects"}
            onChange={(e) => setFolder(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && void saveFolder()}
          />
          <Button variant="contained" onClick={() => void saveFolder()}>
            Save
          </Button>
          <Button onClick={() => setFolder(null)}>Cancel</Button>
        </Box>
      )}
      {reach && (
        <Row
          ok={reach.ok}
          title={reach.title}
          text={reach.text}
          action={
            <Button onClick={() => setShowRelays((v) => !v)}>
              {showRelays ? "Done" : "Details"}
            </Button>
          }
        />
      )}
      {reach && showRelays && (
        <Box sx={{ py: 1, pl: 7, borderBottom: 1, borderColor: "divider" }}>
          {reach.relays.map((r) => (
            <Box key={r.host} sx={{ py: 0.75 }}>
              <Typography sx={{ fontSize: 14.5 }}>{r.host}</Typography>
              <Typography sx={{ fontSize: 12, color: "text.secondary" }}>{r.note}</Typography>
            </Box>
          ))}
        </Box>
      )}
      <Row
        ok={(status?.devices.length ?? 0) > 1}
        title="Your other devices"
        text="Use Karm from your phone, tablet or another computer. Takes about 20 seconds."
        action={
          !pair?.offer && (
            <Button
              variant="contained"
              startIcon={<MonitorSmartphone size={16} />}
              onClick={() => void showCode()}
              disabled={!status}
            >
              Connect a device
            </Button>
          )
        }
      />

      {pair?.offer && qr && (
        <Box
          sx={{
            mt: 3,
            p: 3,
            border: 1,
            borderColor: "divider",
            borderRadius: 3,
            display: "grid",
            gridTemplateColumns: { xs: "1fr", sm: "220px 1fr" },
            gap: 3,
            alignItems: "center",
          }}
        >
          <Box
            component="img"
            src={qr}
            alt="Pairing code"
            sx={{ width: 220, height: 220, borderRadius: 2, border: 1, borderColor: "divider" }}
          />
          <Box>
            <Typography sx={{ fontWeight: 600, mb: 0.5 }}>
              Scan this with a phone or tablet
            </Typography>
            <Typography variant="body2" color="text.secondary">
              Use its camera or the Karm app. On another computer, copy the link and open it in a
              browser. Works on any network.
            </Typography>
            <Box sx={{ display: "flex", alignItems: "center", gap: 1, mt: 2 }}>
              <Box
                sx={{
                  width: 9,
                  height: 9,
                  borderRadius: "50%",
                  bgcolor: "primary.main",
                  animation: "karmPulse 1.4s infinite",
                  "@keyframes karmPulse": { "50%": { opacity: 0.25 } },
                }}
              />
              <Typography variant="body2">
                Waiting for your device… (code works for {minutesLeft} more min)
              </Typography>
            </Box>
            <Button
              size="small"
              sx={{ mt: 1.5 }}
              startIcon={copied ? <Check size={14} /> : <Copy size={14} />}
              onClick={() => {
                navigator.clipboard.writeText(webPairLink(pair.offer!.link)).then(
                  () => setCopied(true),
                  () => setCopyFailed(true),
                );
              }}
            >
              {copied ? "Copied" : "Copy the link"}
            </Button>
            {copyFailed && (
              <Box
                component="code"
                sx={{
                  display: "block",
                  mt: 1,
                  p: 1,
                  fontSize: 11,
                  wordBreak: "break-all",
                  userSelect: "all",
                  bgcolor: "action.hover",
                  borderRadius: 1,
                }}
              >
                {webPairLink(pair.offer.link)}
              </Box>
            )}
          </Box>
        </Box>
      )}

      <Typography sx={{ fontWeight: 600, mt: 4, mb: 1 }}>
        Devices that can use your agent
      </Typography>
      {status?.devices.map((d) => (
        <Box
          key={d.npub}
          sx={{
            display: "flex",
            gap: 1.5,
            alignItems: "center",
            py: 1.25,
            borderBottom: 1,
            borderColor: "divider",
          }}
        >
          {d.platform === "android" || d.platform === "ios" ? (
            <Smartphone size={18} />
          ) : (
            <Laptop size={18} />
          )}
          <Box sx={{ flex: 1, minWidth: 0 }}>
            {renaming?.npub === d.npub ? (
              <TextField
                size="small"
                autoFocus
                fullWidth
                value={renaming.name}
                onChange={(e) => setRenaming({ npub: d.npub, name: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void rename();
                  if (e.key === "Escape") setRenaming(null);
                }}
                onBlur={() => void rename()}
                slotProps={{ htmlInput: { maxLength: 60, "aria-label": "Device name" } }}
              />
            ) : (
              <Typography>{d.npub === me ? "This computer" : (d.name ?? "A device")}</Typography>
            )}
            <Typography variant="caption" color="text.secondary">
              {d.addedAt ? `Connected ${new Date(d.addedAt).toLocaleDateString()}` : "Connected"}
            </Typography>
          </Box>
          {d.npub !== me && renaming?.npub !== d.npub && (
            <>
              <Button
                size="small"
                color="inherit"
                onClick={() => setRenaming({ npub: d.npub, name: d.name ?? "" })}
              >
                Rename
              </Button>
              <Button size="small" color="inherit" onClick={() => void remove(d.npub)}>
                Remove
              </Button>
            </>
          )}
        </Box>
      ))}

      <Dialog open={!!pair?.pending} PaperProps={{ sx: { borderRadius: 3, p: 3, maxWidth: 440 } }}>
        {pair?.pending && (
          <>
            <Typography variant="overline" color="text.secondary">
              A device wants to connect
            </Typography>
            <Typography variant="h6" sx={{ fontWeight: 600 }}>
              {pair.pending.name}
            </Typography>
            <Typography color="text.secondary">
              Check that it shows the same three pictures.
            </Typography>
            <Box sx={{ display: "flex", gap: 1.25, justifyContent: "center", my: 2.5 }}>
              {pair.pending.pictures.map((p) => (
                <Box
                  key={p.name}
                  sx={{
                    width: 88,
                    py: 1.25,
                    borderRadius: 3.5,
                    bgcolor: "action.hover",
                    textAlign: "center",
                  }}
                >
                  <Box sx={{ fontSize: 36, lineHeight: 1.1 }}>{p.emoji}</Box>
                  <Typography variant="caption" color="text.secondary">
                    {p.name}
                  </Typography>
                </Box>
              ))}
            </Box>
            <Box sx={{ display: "flex", gap: 1 }}>
              <Button
                variant="outlined"
                color="inherit"
                sx={{ flex: 1 }}
                onClick={() => void confirm(false)}
              >
                Not my device
              </Button>
              <Button variant="contained" sx={{ flex: 1.4 }} onClick={() => void confirm(true)}>
                Yes, connect it
              </Button>
            </Box>
          </>
        )}
      </Dialog>
    </Box>
  );
}
