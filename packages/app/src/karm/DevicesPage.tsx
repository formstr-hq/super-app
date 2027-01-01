/**
 * Your devices and home nodes: see every device signed in to the account and
 * every home node it knows. On the computer, also connect phones/tablets (QR
 * code + three-picture check) and manage the devices that can use its agent.
 */
import { NODE_PRESENCE_STALE_MS } from "@formstr/nostr-transport";
import { Box, Button, Dialog, TextField, Typography } from "@mui/material";
import { Check, Copy, Laptop, MonitorSmartphone, Server, Smartphone } from "lucide-react";
import QRCode from "qrcode";
import { useCallback, useEffect, useMemo, useState } from "react";

import { getTransportNpub } from "../ai/acp/transportIdentity";
import { formatNpub, npubToHex } from "../lib/npub";
import { useProfileName } from "../lib/profileCache";
import { useAuthStore } from "../stores";
import { useSettingsStore, type HomeNodeLink } from "../stores/settingsStore";

import { useAgentStore } from "./agentStore";
import {
  adminApi,
  adminApiRaw,
  connectToOwnNode,
  type NodeStatus,
  type OwnerResult,
  type PairStatus,
} from "./desktopNode";
import { fetchNodePresence } from "./homeNodeDirectory";
import { removeAccountDevice, resyncAccount } from "./homeNodeSync";
import { KarmAccount } from "./KarmAccount";
import { clearOwnerRemoved, markOwnerRemoved } from "./ownerRemoval";
import { signOwnerRequest } from "./ownerRequest";
import { isDesktopApp, webPairLink } from "./platform";
import { reachability } from "./relayStatus";
import { RunAccess } from "./RunAccess";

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

function AccountRow({
  npub,
  currentPubkey,
  busy,
  onRemove,
}: {
  npub: string;
  currentPubkey: string | null;
  busy: boolean;
  onRemove: (npub: string) => void;
}) {
  const hex = npubToHex(npub);
  const name = useProfileName(hex);
  const short = hex ? formatNpub(hex) : npub;
  const hasProfileName = !!name && name !== short;
  const isCurrent = !!hex && hex === currentPubkey;
  const label = hasProfileName ? name : isCurrent ? "This account" : "Account";
  return (
    <Box
      sx={{
        display: "flex",
        gap: 1.5,
        alignItems: "center",
        py: 1.25,
        pl: 7,
        borderBottom: 1,
        borderColor: "divider",
      }}
    >
      <Box sx={{ flex: 1, minWidth: 0 }}>
        <Typography>
          {label}
          {hasProfileName && isCurrent ? " (this account)" : ""}
        </Typography>
        <Typography variant="caption" color="text.secondary">
          {short}
        </Typography>
      </Box>
      <Button size="small" color="inherit" disabled={busy} onClick={() => onRemove(npub)}>
        Remove
      </Button>
    </Box>
  );
}

function platformLabel(platform?: string): string | null {
  if (!platform) return null;
  if (platform === "android") return "Android";
  if (platform === "ios") return "iPhone / iPad";
  if (platform === "desktop") return "Desktop app";
  if (platform === "web") return "Web browser";
  return platform;
}

function genericDeviceName(name?: string): boolean {
  return (
    !name ||
    name === "This computer" ||
    name === "This device" ||
    name === "A device" ||
    name === "your computer"
  );
}

function ago(at: number, now: number): string {
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 60) return "just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  return new Date(at).toLocaleDateString();
}

function shortNpub(npub: string): string {
  const hex = npubToHex(npub);
  if (hex) return formatNpub(hex);
  return npub.length > 22 ? `${npub.slice(0, 12)}…${npub.slice(-6)}` : npub;
}

interface OverviewDevice {
  npub: string;
  name?: string;
  platform?: string;
  addedAt?: string;
  updatedAt?: number;
  lastSeen?: number;
  own: boolean;
  signedIn: boolean;
  local: boolean;
  online: boolean;
  nodes: string[];
}

/** Every device under the account, and every home node this account knows. */
function AccountOverview({
  status,
  statusAt,
  me,
  pubkey,
  onRemoveDevice,
}: {
  status: NodeStatus | null;
  statusAt: number | null;
  me: string;
  pubkey: string | null;
  onRemoveDevice?: (npub: string) => void;
}) {
  const storedHomeNodes = useSettingsStore((s) => s.homeNodes);
  const homeNodes = useMemo(
    () => storedHomeNodes.filter((n) => !n.account || (pubkey !== null && n.account === pubkey)),
    [storedHomeNodes, pubkey],
  );
  const activeNpub = useSettingsStore((s) => s.activeHomeNodeNpub);
  const accountDevices = useSettingsStore((s) => s.accountDevices);
  const switchNode = useAgentStore((s) => s.switchNode);
  const agentStatus = useAgentStore((s) => s.status);
  const signedIn = !!pubkey;
  const [presence, setPresence] = useState<Record<string, number>>({});
  const [presenceChecked, setPresenceChecked] = useState(false);

  const nodeKey = homeNodes
    .map((n) => `${n.npub}|${(n.remoteRelays?.length ? n.remoteRelays : n.relays).join(",")}`)
    .join(";");
  useEffect(() => {
    const list = useSettingsStore.getState().homeNodes;
    if (!list.length) {
      setPresence({});
      setPresenceChecked(true);
      return;
    }
    let cancelled = false;
    const load = () => {
      void fetchNodePresence(list).then(
        (found) => {
          if (cancelled) return;
          setPresence(found);
          setPresenceChecked(true);
        },
        () => {
          if (!cancelled) setPresenceChecked(true);
        },
      );
    };
    load();
    const timer = setInterval(load, 10_000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [nodeKey]);

  const accountRecords = useMemo(
    () => (signedIn ? accountDevices.filter((d) => !d.account || d.account === pubkey) : []),
    [accountDevices, signedIn, pubkey],
  );
  const hiddenDevices = useMemo(
    () => new Set(accountRecords.filter((d) => d.removed).map((d) => d.npub)),
    [accountRecords],
  );

  const devices = useMemo(() => {
    const map = new Map<string, OverviewDevice>();
    const merge = (
      npub: string,
      patch: Partial<Omit<OverviewDevice, "npub" | "nodes">> & {
        nodes?: string[];
        name?: string;
      },
    ) => {
      const prev = map.get(npub) ?? {
        npub,
        own: npub === me,
        signedIn: false,
        local: false,
        online: false,
        nodes: [],
      };
      const nextName = !genericDeviceName(patch.name)
        ? patch.name
        : genericDeviceName(prev.name)
          ? (patch.name ?? prev.name)
          : prev.name;
      const nextNodes = [...new Set([...prev.nodes, ...(patch.nodes ?? [])])];
      map.set(npub, {
        ...prev,
        ...patch,
        name: nextName,
        platform: patch.platform ?? prev.platform,
        addedAt: patch.addedAt ?? prev.addedAt,
        updatedAt: patch.updatedAt ?? prev.updatedAt,
        lastSeen: patch.lastSeen ?? prev.lastSeen,
        own: prev.own || npub === me,
        signedIn: prev.signedIn || !!patch.signedIn,
        local: prev.local || !!patch.local,
        online: prev.online || !!patch.online,
        nodes: nextNodes,
      });
    };

    // This device is always known, even before signing in.
    merge(me, { signedIn });

    for (const node of homeNodes) {
      for (const d of node.devices ?? []) {
        if (hiddenDevices.has(d.npub)) continue;
        merge(d.npub, {
          name: d.name,
          platform: d.platform,
          addedAt: d.addedAt,
          nodes: [node.name],
        });
      }
    }

    const online = new Set(
      (status?.sessions ?? [])
        .filter((session) => session.status === "active")
        .map((session) => session.peerNpub),
    );
    const localName = status?.node.name ?? homeNodes.find((n) => n.own)?.name;
    for (const d of status?.devices ?? []) {
      if (hiddenDevices.has(d.npub)) continue;
      merge(d.npub, {
        name: d.name,
        platform: d.platform,
        addedAt: d.addedAt,
        local: true,
        online: online.has(d.npub),
        nodes: localName ? [localName] : [],
      });
    }

    // The device directory is the device's own name; prefer it over names
    // stored on a home node ("This computer" / "Linux computer").
    if (signedIn) {
      for (const d of accountRecords) {
        if (d.removed) continue;
        merge(d.npub, {
          name: d.name,
          platform: d.platform,
          updatedAt: d.updatedAt,
          lastSeen: d.lastSeen ?? d.updatedAt,
          signedIn: true,
        });
      }
    }

    return [...map.values()].sort(
      (a, b) =>
        Number(b.own) - Number(a.own) ||
        Number(b.online) - Number(a.online) ||
        (a.name ?? "").localeCompare(b.name ?? ""),
    );
  }, [accountRecords, hiddenDevices, homeNodes, me, signedIn, status]);

  const nodes = useMemo(() => {
    const list: HomeNodeLink[] = [...homeNodes];
    if (status && !list.some((n) => n.npub === status.node.npub)) {
      list.unshift({
        npub: status.node.npub,
        relays: [],
        name: status.node.name,
        cwd: status.node.cwd ?? ".",
        agents: status.node.exposed.map((h) => ({ id: h.id, name: h.name })),
        devices: status.devices,
        own: true,
      });
    }
    return list;
  }, [homeNodes, status]);

  return (
    <Box sx={{ mb: 3 }}>
      <Box sx={{ display: "flex", alignItems: "baseline", gap: 1, mt: 1, mb: 0.5 }}>
        <Typography component="h2" variant="subtitle1" sx={{ fontWeight: 600, flex: 1 }}>
          Home nodes
        </Typography>
        <Typography variant="caption" color="text.secondary">
          {nodes.length} {nodes.length === 1 ? "computer" : "computers"}
        </Typography>
      </Box>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
        Computers running Karm under this account. Pick one to use its agent.
      </Typography>
      {nodes.length === 0 ? (
        <Typography color="text.secondary" sx={{ py: 1, fontSize: 14 }}>
          No home nodes yet. Install Karm on a computer, or connect one below.
        </Typography>
      ) : (
        <Box sx={{ borderTop: 1, borderColor: "divider" }}>
          {nodes.map((node) => {
            const active = node.npub === activeNpub;
            const isThis = node.own || node.npub === status?.node.npub;
            const now = Date.now();
            const localFresh =
              isThis && !!status && !!statusAt && now - statusAt <= NODE_PRESENCE_STALE_MS;
            const presenceAt = presence[node.npub];
            const running =
              localFresh || (!!presenceAt && now - presenceAt <= NODE_PRESENCE_STALE_MS);
            const stateText = running
              ? "Running"
              : presenceAt
                ? `Not running · last seen ${ago(presenceAt, now)}`
                : presenceChecked || (isThis && !status)
                  ? "Not running"
                  : "Checking…";
            const agents = node.agents?.length ? node.agents.map((a) => a.name).join(", ") : null;
            const visibleDeviceCount = (node.devices ?? []).filter(
              (d) => !hiddenDevices.has(d.npub),
            ).length;
            const details = [
              agents,
              node.cwd && node.cwd !== "." ? node.cwd : null,
              visibleDeviceCount
                ? `${visibleDeviceCount} device${visibleDeviceCount === 1 ? "" : "s"}`
                : null,
            ].filter(Boolean);
            return (
              <Box
                key={node.npub}
                sx={{
                  display: "flex",
                  gap: 1.5,
                  alignItems: "center",
                  py: 1.25,
                  borderBottom: 1,
                  borderColor: "divider",
                }}
              >
                <Server size={18} />
                <Box sx={{ flex: 1, minWidth: 0 }}>
                  <Typography sx={{ fontWeight: 600 }}>
                    {node.name}
                    {active ? " · in use" : ""}
                    {isThis && isDesktopApp() ? " · this computer" : ""}
                  </Typography>
                  <Typography variant="caption" color="text.secondary">
                    {[
                      stateText,
                      details.join(" · ") || null,
                      active && agentStatus === "ready" ? "Connected" : null,
                      shortNpub(node.npub),
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </Typography>
                </Box>
                {!active && (
                  <Button size="small" onClick={() => void switchNode(node.npub)}>
                    Use
                  </Button>
                )}
              </Box>
            );
          })}
        </Box>
      )}

      <Box sx={{ display: "flex", alignItems: "baseline", gap: 1, mt: 3, mb: 0.5 }}>
        <Typography component="h2" variant="subtitle1" sx={{ fontWeight: 600, flex: 1 }}>
          Devices on this account
        </Typography>
        <Typography variant="caption" color="text.secondary">
          {devices.length} {devices.length === 1 ? "device" : "devices"}
        </Typography>
      </Box>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
        {signedIn
          ? "Every device connected under this account, from all its home nodes."
          : "Sign in to see the devices connected under the same Nostr account."}
      </Typography>
      <Box sx={{ borderTop: 1, borderColor: "divider" }}>
        {devices.map((device) => {
          const phone = device.platform === "android" || device.platform === "ios";
          const genericName = genericDeviceName(device.name);
          const title = device.own
            ? isDesktopApp()
              ? "This computer"
              : "This device"
            : !genericName
              ? device.name!
              : platformLabel(device.platform) || "A device";
          const details = [
            device.own && !genericName ? device.name : null,
            platformLabel(device.platform),
            shortNpub(device.npub),
          ].filter(Boolean);
          const seenAt = device.lastSeen ?? device.updatedAt;
          const badges = [
            device.online ? "Online now" : null,
            device.signedIn ? "Signed in" : null,
            device.nodes.length ? `On ${device.nodes.join(", ")}` : null,
            seenAt && !device.online ? `Last seen ${new Date(seenAt).toLocaleDateString()}` : null,
            device.addedAt && !seenAt
              ? `Connected ${new Date(device.addedAt).toLocaleDateString()}`
              : null,
          ].filter(Boolean);
          return (
            <Box
              key={device.npub}
              sx={{
                display: "flex",
                gap: 1.5,
                alignItems: "center",
                py: 1.25,
                borderBottom: 1,
                borderColor: "divider",
              }}
            >
              {phone ? <Smartphone size={18} /> : <Laptop size={18} />}
              <Box sx={{ flex: 1, minWidth: 0 }}>
                <Typography>{title}</Typography>
                <Typography variant="caption" color="text.secondary">
                  {details.join(" · ")}
                </Typography>
                {badges.length > 0 && (
                  <Typography variant="caption" color="text.secondary" sx={{ display: "block" }}>
                    {badges.join(" · ")}
                  </Typography>
                )}
              </Box>
              {!device.own && signedIn && onRemoveDevice && (
                <Button size="small" color="inherit" onClick={() => onRemoveDevice(device.npub)}>
                  Remove
                </Button>
              )}
            </Box>
          );
        })}
      </Box>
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
  const [addDialogOpen, setAddDialogOpen] = useState(false);
  const [removeAccount, setRemoveAccount] = useState<string | null>(null);
  const [ownerBusy, setOwnerBusy] = useState(false);
  const [ownerError, setOwnerError] = useState<string | null>(null);
  const [statusAt, setStatusAt] = useState<number | null>(null);
  const me = getTransportNpub();
  const pubkey = useAuthStore((s) => s.pubkey);
  const profile = useAuthStore((s) => s.profile);
  const openAuthModal = useAuthStore((s) => s.openAuthModal);
  const accounts = status?.owner ?? [];
  const accountHexes = new Set(
    accounts.map((npub) => npubToHex(npub)).filter((hex): hex is string => !!hex),
  );
  const alreadyAdded = !!pubkey && accountHexes.has(pubkey);
  const pendingHex = status?.ownerPending?.npub ? npubToHex(status.ownerPending.npub) : null;
  const pendingOwnerName = useProfileName(pendingHex);
  const removingHex = removeAccount ? npubToHex(removeAccount) : null;
  const removingName = useProfileName(removingHex);
  const accountName =
    profile?.displayName || profile?.name || (pubkey ? formatNpub(pubkey) : "this account");

  const applyStatus = useCallback((next: NodeStatus) => {
    setStatus(next);
    setStatusAt(Date.now());
    // Keep this computer's device list in the account directory so other
    // devices can see everyone connected to it.
    const changed = useSettingsStore.getState().setHomeNodeDevices(
      next.node.npub,
      next.devices.map((d) => ({ ...d })),
    );
    if (changed) void resyncAccount();
  }, []);

  const refresh = useCallback(async () => {
    try {
      applyStatus(await adminApi<NodeStatus>("/api/status"));
    } catch {
      setProblem("Karm's home node isn't answering. Try restarting Karm.");
    }
  }, [applyStatus]);

  const removeOverviewDevice = useCallback(
    async (npub: string) => {
      if (!pubkey || npub === me) return;
      if (isDesktopApp() && status?.devices.some((d) => d.npub === npub)) {
        await adminApi("/api/whitelist", { npub, action: "remove" });
      }
      await removeAccountDevice(pubkey, npub);
      await refresh();
    },
    [pubkey, me, status, refresh],
  );

  useEffect(() => {
    if (!isDesktopApp()) return;
    void connectToOwnNode().then((s) =>
      s ? applyStatus(s) : setProblem("Karm's home node didn't start. Try restarting Karm."),
    );
  }, [applyStatus]);

  // Relays come and go: keep "listening" true while the page is open.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!isDesktopApp()) return;
    const t = setInterval(() => {
      setNow(Date.now());
      adminApi<NodeStatus>("/api/status").then(applyStatus, () => {});
    }, 5000);
    return () => clearInterval(t);
  }, [applyStatus]);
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

  /** Sign with the active account, then ask the node to add it on this computer. */
  const addAccount = async () => {
    if (!status || !pubkey) return;
    setOwnerBusy(true);
    setOwnerError(null);
    try {
      const event = await signOwnerRequest(status.node.npub);
      const result = await adminApiRaw<OwnerResult>("/api/owner", { event });
      if (!result.ok) {
        setOwnerError(result.error ?? "Couldn't add the account.");
        return;
      }
      // We already confirmed on this computer in the dialog, so finish the add.
      // Name the account so a newer request can't be confirmed by mistake.
      if (result.needsConfirmation) {
        if (!result.pending?.npub) {
          setOwnerError("The waiting account changed. Check the list and try again.");
          return;
        }
        const confirmed = await adminApiRaw<OwnerResult>("/api/owner/confirm", {
          accept: true,
          npub: result.pending.npub,
        });
        if (!confirmed.ok) {
          setOwnerError(confirmed.error ?? "Couldn't confirm the account.");
          return;
        }
      }
      clearOwnerRemoved(status.node.npub, pubkey);
      await refresh();
    } catch (e) {
      setOwnerError(e instanceof Error ? e.message : "Couldn't add the account.");
    } finally {
      setOwnerBusy(false);
    }
  };

  const confirmPendingOwner = async (accept: boolean, npub: string) => {
    setOwnerBusy(true);
    setOwnerError(null);
    try {
      const result = await adminApiRaw<OwnerResult>("/api/owner/confirm", { accept, npub });
      if (!result.ok) setOwnerError(result.error ?? "Couldn't confirm the account.");
      await refresh();
    } catch (e) {
      setOwnerError(e instanceof Error ? e.message : "Couldn't confirm the account.");
    } finally {
      setOwnerBusy(false);
    }
  };

  const removeOwnerAccount = async () => {
    if (!removeAccount) return;
    setOwnerBusy(true);
    setOwnerError(null);
    try {
      const result = await adminApiRaw<OwnerResult>("/api/owner/remove", { npub: removeAccount });
      if (result.ok && status) markOwnerRemoved(status.node.npub, removeAccount);
      if (!result.ok) setOwnerError(result.error ?? "Couldn't remove the account.");
      setRemoveAccount(null);
      await refresh();
    } catch (e) {
      setOwnerError(e instanceof Error ? e.message : "Couldn't remove the account.");
    } finally {
      setOwnerBusy(false);
    }
  };

  if (!isDesktopApp())
    return (
      <Box sx={{ maxWidth: 720, mx: "auto", px: { xs: 2, sm: 4 }, py: 4 }}>
        <Box sx={{ display: "flex", alignItems: "flex-start", gap: 2, mb: 2 }}>
          <Box sx={{ flex: 1 }}>
            <Typography variant="h5" sx={{ fontWeight: 600, mb: 0.5 }}>
              Devices &amp; home nodes
            </Typography>
            <Typography color="text.secondary">
              Every device connected under your Nostr account and every computer running Karm for
              it.
            </Typography>
          </Box>
          <KarmAccount />
        </Box>
        <AccountOverview
          status={null}
          statusAt={null}
          me={me}
          pubkey={pubkey}
          onRemoveDevice={(npub) => void removeOverviewDevice(npub)}
        />
        <Button variant="contained" href="/pair">
          Connect to a home node
        </Button>
      </Box>
    );

  const agent = status?.node.exposed.find((h) => h.default);
  const minutesLeft = pair?.offer
    ? Math.max(0, Math.round((pair.offer.expiresAt - Date.now()) / 60000))
    : 0;

  return (
    <Box sx={{ maxWidth: 720, mx: "auto", px: { xs: 2, sm: 4 }, py: 4 }}>
      <Box sx={{ display: "flex", alignItems: "flex-start", gap: 2, mb: 2 }}>
        <Box sx={{ flex: 1 }}>
          <Typography variant="h5" sx={{ fontWeight: 600, mb: 0.5 }}>
            This computer is your Karm home
          </Typography>
          <Typography color="text.secondary">
            Your agent runs here. Your files, keys and AI account never leave it.
          </Typography>
        </Box>
        <KarmAccount />
      </Box>
      {problem && (
        <Typography sx={{ p: 1.5, mb: 2, borderRadius: 2, bgcolor: "#fff7e6", color: "#7a5300" }}>
          {problem}
        </Typography>
      )}

      <AccountOverview
        status={status}
        statusAt={statusAt}
        me={me}
        pubkey={pubkey}
        onRemoveDevice={(npub) => void removeOverviewDevice(npub)}
      />

      <Row
        ok={!!status}
        title="Karm is running"
        text={status ? `${status.node.name} is ready.` : "Starting…"}
      />
      <Row
        ok={accounts.length > 0}
        title="Accounts on this computer"
        text={
          alreadyAdded
            ? "This account is already on the list. Switch to the account you want to add."
            : accounts.length > 0
              ? "Accounts on this list can use this computer and connect their own devices without a QR code. Devices stay listed below until you remove them."
              : "Add the accounts you use here. You can remove them on this computer too."
        }
        action={
          status && (
            <Button
              disabled={ownerBusy || alreadyAdded}
              onClick={() => {
                setOwnerError(null);
                if (!pubkey) openAuthModal("login");
                else setAddDialogOpen(true);
              }}
            >
              Add account
            </Button>
          )
        }
      />
      {accounts.length === 0 ? (
        <Typography
          sx={{
            pl: 7,
            py: 1.25,
            borderBottom: 1,
            borderColor: "divider",
            color: "text.secondary",
            fontSize: 13.5,
          }}
        >
          No accounts on this computer yet.
        </Typography>
      ) : (
        accounts.map((npub) => (
          <AccountRow
            key={npub}
            npub={npub}
            currentPubkey={pubkey}
            busy={ownerBusy}
            onRemove={setRemoveAccount}
          />
        ))
      )}
      {ownerError && (
        <Typography role="alert" sx={{ pl: 7, py: 1, color: "error.main", fontSize: 13.5 }}>
          {ownerError}
        </Typography>
      )}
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
            : "Install Claude Code, Codex or opencode, then restart Karm."
        }
        action={
          (status?.node.exposed.length ?? 0) > 0 && (
            <Button onClick={() => setShowAgents((v) => !v)}>
              {showAgents ? "Done" : "Agents"}
            </Button>
          )
        }
      />
      {status?.node.outdated?.map((a) => (
        <Row
          key={a.name}
          ok={false}
          title={`${a.name} is too old`}
          text={`Karm needs ${a.needs} or newer, and this computer has ${a.version}. Update ${a.name}, then restart Karm.`}
        />
      ))}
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

      {status && <RunAccess />}

      <Dialog
        open={addDialogOpen}
        onClose={() => !ownerBusy && setAddDialogOpen(false)}
        PaperProps={{ sx: { borderRadius: 3, p: 3, maxWidth: 440 } }}
      >
        {addDialogOpen && (
          <>
            <Typography variant="overline" color="text.secondary">
              Add account
            </Typography>
            <Typography variant="h6" sx={{ fontWeight: 600 }}>
              {accountName}
            </Typography>
            <Typography color="text.secondary" sx={{ mt: 1 }}>
              Add {accountName} to this computer? This account can use this computer and connect its
              devices here without a QR code.
            </Typography>
            <Typography variant="caption" color="text.secondary" sx={{ display: "block", mt: 1 }}>
              Karm will ask this account to sign the request before adding it here.
            </Typography>
            <Box sx={{ display: "flex", gap: 1, mt: 2.5 }}>
              <Button
                variant="outlined"
                color="inherit"
                sx={{ flex: 1 }}
                disabled={ownerBusy}
                onClick={() => setAddDialogOpen(false)}
              >
                Cancel
              </Button>
              <Button
                variant="contained"
                sx={{ flex: 1.4 }}
                disabled={ownerBusy}
                onClick={() => {
                  setAddDialogOpen(false);
                  void addAccount();
                }}
              >
                Add account
              </Button>
            </Box>
          </>
        )}
      </Dialog>

      <Dialog
        open={!!status?.ownerPending}
        PaperProps={{ sx: { borderRadius: 3, p: 3, maxWidth: 440 } }}
      >
        {status?.ownerPending && (
          <>
            <Typography variant="overline" color="text.secondary">
              Confirm account
            </Typography>
            <Typography variant="h6" sx={{ fontWeight: 600 }}>
              {pendingOwnerName}
            </Typography>
            <Typography color="text.secondary" sx={{ mt: 1 }}>
              This account signed a request to be added to this computer. Only confirm if you made
              this request on this computer.
            </Typography>
            <Typography
              variant="caption"
              color="text.secondary"
              sx={{ display: "block", mt: 1, wordBreak: "break-all" }}
            >
              {status.ownerPending.npub}
            </Typography>
            <Box sx={{ display: "flex", gap: 1, mt: 2.5 }}>
              <Button
                variant="outlined"
                color="inherit"
                sx={{ flex: 1 }}
                disabled={ownerBusy}
                onClick={() => void confirmPendingOwner(false, status.ownerPending!.npub)}
              >
                Don&apos;t add
              </Button>
              <Button
                variant="contained"
                sx={{ flex: 1.4 }}
                disabled={ownerBusy}
                onClick={() => void confirmPendingOwner(true, status.ownerPending!.npub)}
              >
                Yes, add account
              </Button>
            </Box>
          </>
        )}
      </Dialog>

      <Dialog
        open={!!removeAccount}
        onClose={() => !ownerBusy && setRemoveAccount(null)}
        PaperProps={{ sx: { borderRadius: 3, p: 3, maxWidth: 440 } }}
      >
        {removeAccount && (
          <>
            <Typography variant="overline" color="text.secondary">
              Remove account
            </Typography>
            <Typography variant="h6" sx={{ fontWeight: 600 }}>
              {removingName}
            </Typography>
            <Typography color="text.secondary" sx={{ mt: 1 }}>
              Remove {removingName} from this computer? It will no longer be listed here and won’t
              be added back when Karm reopens. Devices already connected are not affected; remove
              them below.
            </Typography>
            <Box sx={{ display: "flex", gap: 1, mt: 2.5 }}>
              <Button
                variant="outlined"
                color="inherit"
                sx={{ flex: 1 }}
                disabled={ownerBusy}
                onClick={() => setRemoveAccount(null)}
              >
                Cancel
              </Button>
              <Button
                variant="contained"
                color="error"
                sx={{ flex: 1.4 }}
                disabled={ownerBusy}
                onClick={() => void removeOwnerAccount()}
              >
                Remove
              </Button>
            </Box>
          </>
        )}
      </Dialog>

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
