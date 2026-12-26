/**
 * Connecting a signed-in device to a computer that already trusts its account:
 * the account signs a short-lived grant for this device's transport key, the
 * computer checks the account is on its list, and allows the device. No QR
 * code and nobody at the computer.
 */
import { signerManager, type NostrSigner } from "@formstr/core";
import { requestDeviceAccess } from "@formstr/nostr-transport";
import { nip19, type EventTemplate } from "nostr-tools";

import { getTransportRuntime, usableRelays } from "../ai/acp/homeNode";
import { getTransportIdentity, getTransportNpub } from "../ai/acp/transportIdentity";
import { useSettingsStore, type HomeNodeLink } from "../stores/settingsStore";

import { deviceName, devicePlatform } from "./platform";

export const ACCESS_GRANT_KIND = 27235;
export const ACCESS_GRANT_PATH = "/api/device-access";
export const ACCESS_GRANT_ACTION = "add-device";

/** What the signed-in account signs to let this device connect to `nodeNpub`. */
export function deviceGrantTemplate(
  nodeNpub: string,
  deviceTransportNpub: string,
  createdAt = Math.floor(Date.now() / 1000),
): EventTemplate {
  const node = nip19.decode(nodeNpub);
  const device = nip19.decode(deviceTransportNpub);
  if (node.type !== "npub" || device.type !== "npub")
    throw new Error("Expected the node's and device's npub");
  return {
    kind: ACCESS_GRANT_KIND,
    created_at: createdAt,
    tags: [
      ["u", ACCESS_GRANT_PATH],
      ["method", "POST"],
      ["action", ACCESS_GRANT_ACTION],
      ["p", node.data],
      ["d", device.data],
    ],
    content: "",
  };
}

function accessKey(nodeNpub: string, accountPubkey: string, deviceNpub: string): string {
  return `karm:node-access:${nodeNpub}:${accountPubkey}:${deviceNpub}`;
}

export function hasNodeAccess(
  nodeNpub: string,
  accountPubkey: string,
  deviceNpub = getTransportNpub(),
): boolean {
  try {
    return localStorage.getItem(accessKey(nodeNpub, accountPubkey, deviceNpub)) === "1";
  } catch {
    return false;
  }
}

export function markNodeAccess(
  nodeNpub: string,
  accountPubkey: string,
  deviceNpub = getTransportNpub(),
): void {
  try {
    localStorage.setItem(accessKey(nodeNpub, accountPubkey, deviceNpub), "1");
  } catch {
    /* storage unavailable; asking again next time is fine */
  }
}

/**
 * Ask `node` to allow this device, if we're signed in as an account and haven't
 * already been allowed for this install. Failures are ignored: the normal
 * connection attempt follows (a paired device may already be allowed).
 */
export async function ensureNodeAccess(node: HomeNodeLink): Promise<void> {
  if (node.own || node.trusted) return; // already allowed (or our own computer)
  let signer: NostrSigner | null = null;
  try {
    signer = signerManager.getSignerIfAvailable();
  } catch {
    signer = null;
  }
  if (!signer) return;
  let accountPubkey: string;
  try {
    accountPubkey = await signer.getPublicKey();
  } catch {
    return;
  }
  const deviceNpub = getTransportNpub();
  if (hasNodeAccess(node.npub, accountPubkey, deviceNpub)) return;
  let grant;
  try {
    grant = await signer.signEvent(deviceGrantTemplate(node.npub, deviceNpub));
  } catch {
    return;
  }
  const decoded = nip19.decode(node.npub);
  if (decoded.type !== "npub") return;
  const identity = getTransportIdentity();
  const result = await requestDeviceAccess({
    runtime: getTransportRuntime(),
    signer: identity.signer,
    link: { pubkey: decoded.data, relays: usableRelays(node.relays) },
    grant,
    name: await deviceName(),
    platform: devicePlatform(),
    timeoutMs: 8_000,
  });
  if (!result.ok) return;
  markNodeAccess(node.npub, accountPubkey, deviceNpub);
  // The computer can give a fresher name, folder and agent list.
  const current = useSettingsStore.getState().homeNodes.find((n) => n.npub === node.npub);
  if (current) {
    useSettingsStore.getState().upsertHomeNode(
      {
        ...current,
        name: result.nodeName ?? current.name,
        cwd: result.cwd ?? current.cwd,
        agents: result.agents ?? current.agents,
        trusted: true,
        updatedAt: Date.now(),
      },
      { activate: false },
    );
  }
}

/** A normal connection worked, so this device is allowed at `node`. */
export function rememberNodeAccess(node: HomeNodeLink): void {
  if (node.own) return;
  const signer = signerManager.getSignerIfAvailable();
  if (!signer) return;
  void signer.getPublicKey().then(
    (account) => {
      markNodeAccess(node.npub, account);
      const current = useSettingsStore.getState().homeNodes.find((n) => n.npub === node.npub);
      if (current && !current.trusted)
        useSettingsStore
          .getState()
          .upsertHomeNode({ ...current, trusted: true }, { activate: false });
    },
    () => {},
  );
}
