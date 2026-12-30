/**
 * Pairing new devices with this home node (see @formstr/nostr-transport
 * pairing.ts for the protocol). One offer at a time: a pair link valid for
 * 10 minutes and usable once. A device that presents the secret becomes
 * "pending"; it's allowlisted only when the person confirms on the computer
 * that both screens show the same pictures.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { hostname, networkInterfaces } from "node:os";

import type { NostrSigner } from "@formstr/core";
import {
  PAIR_KIND,
  buildPairLink,
  newPairSecret,
  openPairMessage,
  pairPictures,
  sendDeviceAccessResult,
  sendPairResult,
  type DeviceAccessRequest,
  type TransportRuntime,
} from "@formstr/nostr-transport";
import { nip19, type Event } from "nostr-tools";

import { json, readJson } from "./admin/server.js";
import { rememberDevice, updateWhitelist, type ResolvedConfig } from "./config.js";
import { verifyDeviceGrant } from "./owner.js";
import type { HomeNodeState } from "./state.js";

const OFFER_MS = 10 * 60_000;

interface Offer {
  secret: string;
  link: string;
  expiresAt: number;
}

interface Pending {
  devicePubkey: string;
  name: string;
  platform?: string;
  pictures: Array<{ emoji: string; name: string }>;
}

export interface PairingDeps {
  cfg: ResolvedConfig;
  runtime: TransportRuntime;
  signer: NostrSigner;
  myPubkey: string;
  /** Every relay the node listens on (its own relay first). */
  relays: string[];
  state: HomeNodeState;
}

/** Virtual interfaces a phone can't reach: containers, VMs, VPNs, bridges. */
const VIRTUAL =
  /^(docker|br-|veth|virbr|vmnet|vboxnet|lxc|lxd|cni|flannel|podman|tailscale|zt|tun|tap|utun|wg|ygg|awdl|llw|bridge)/i;

/**
 * This machine's addresses on real local networks (Wi-Fi, Ethernet), for the
 * phone-on-the-same-network path. At most three, to keep the QR code small.
 */
export function lanAddresses(): string[] {
  const physical: string[] = [];
  const other: string[] = [];
  for (const [name, list] of Object.entries(networkInterfaces())) {
    if (VIRTUAL.test(name)) continue;
    for (const a of list ?? [])
      if (
        a.family === "IPv4" &&
        !a.internal &&
        /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address)
      )
        // Ethernet and Wi-Fi first; anything else (often a VPN) only if there's nothing better.
        (/^(en|eth|wl)/i.test(name) ? physical : other).push(a.address);
  }
  return (physical.length ? physical : other).slice(0, 3);
}

export class Pairing {
  private offer: Offer | null = null;
  private pending: Pending | null = null;
  /** Last device paired with the current secret, so a lost answer can be resent. */
  private lastPaired: { devicePubkey: string; secret: string } | null = null;

  constructor(private readonly deps: PairingDeps) {}

  /** Listen for pair requests addressed to this node. */
  start(): () => void {
    const { runtime, relays, myPubkey } = this.deps;
    const handle = runtime.subscribe(relays, [{ kinds: [PAIR_KIND], "#p": [myPubkey] }], {
      onEvent: (event: Event) => void this.onRequest(event.pubkey, event),
    });
    return () => handle.unsub();
  }

  /** Relays a device should use: the home relay on the LAN, then the public ones. */
  private linkRelays(): string[] {
    const { cfg } = this.deps;
    const lan =
      cfg.relay && (cfg.relay.host === "0.0.0.0" || cfg.relay.host === "::")
        ? lanAddresses().map((ip) => `ws://${ip}:${cfg.relay!.port}`)
        : [];
    return [...lan, ...cfg.relays];
  }

  newOffer(): Offer {
    const secret = newPairSecret();
    this.offer = {
      secret,
      link: buildPairLink({ pubkey: this.deps.myPubkey, relays: this.linkRelays(), secret }),
      expiresAt: Date.now() + OFFER_MS,
    };
    this.pending = null;
    this.deps.state.emit("change");
    return this.offer;
  }

  private liveOffer(): Offer | null {
    if (this.offer && Date.now() > this.offer.expiresAt) this.offer = null;
    return this.offer;
  }

  private async onRequest(devicePubkey: string, event: Event) {
    const req = await openPairMessage(this.deps.signer, event);
    if (!req) return;
    if (req.type === "access-request") {
      await this.onAccess(devicePubkey, req);
      return;
    }
    if (req.type !== "pair-request") return;
    // The answer got lost and the device is asking again: answer again.
    if (this.lastPaired?.devicePubkey === devicePubkey && this.lastPaired.secret === req.secret) {
      await this.answer(devicePubkey, true);
      return;
    }
    const offer = this.liveOffer();
    if (!offer || req.secret !== offer.secret) return;
    if (this.pending?.devicePubkey === devicePubkey) return; // a resend
    if (this.pending) return; // someone else is already waiting; first come first served
    this.pending = {
      devicePubkey,
      name: (req.name || "A device").slice(0, 60),
      platform: req.platform?.slice(0, 20),
      pictures: await pairPictures(req.secret, devicePubkey, this.deps.myPubkey),
    };
    this.deps.state.emit("change");
  }

  private agents(): Array<{ id: string; name: string }> {
    return (this.deps.cfg.exposed ?? []).map((h) => ({ id: h.id, name: h.name }));
  }

  private async answer(devicePubkey: string, ok: boolean): Promise<void> {
    await sendPairResult(
      { runtime: this.deps.runtime, signer: this.deps.signer, relays: this.deps.relays },
      devicePubkey,
      ok
        ? {
            ok,
            nodeName: hostname(),
            cwd: this.deps.cfg.harness.cwd ?? this.deps.cfg.raw.cwd,
            agents: this.agents(),
          }
        : { ok, reason: "declined" },
    ).catch(() => {});
  }

  /**
   * A signed-in device asks to connect without a QR code. Allow it only when
   * the grant is signed by an account already on this computer; the account's
   * key is the authorization, so there is nobody to ask here.
   */
  private async onAccess(devicePubkey: string, req: DeviceAccessRequest): Promise<void> {
    const { cfg, runtime, signer, myPubkey, relays } = this.deps;
    const refuse = (reason: string) =>
      sendDeviceAccessResult({ runtime, signer, relays }, devicePubkey, {
        ok: false,
        reason,
      }).catch(() => {});
    let ownerPubkey: string;
    try {
      ownerPubkey = verifyDeviceGrant(req.grant, myPubkey, devicePubkey).pubkey;
    } catch {
      await refuse("invalid-grant");
      return;
    }
    if (!cfg.owners?.has(ownerPubkey)) {
      await refuse("not-owner");
      return;
    }
    const npub = nip19.npubEncode(devicePubkey);
    updateWhitelist(cfg, npub, "add");
    rememberDevice(cfg, npub, {
      name: (req.name || "A device").slice(0, 60),
      platform: req.platform?.slice(0, 20),
      addedAt: new Date().toISOString(),
    });
    this.deps.state.emit("change");
    await sendDeviceAccessResult({ runtime, signer, relays }, devicePubkey, {
      ok: true,
      nodeName: hostname(),
      cwd: cfg.harness.cwd ?? cfg.raw.cwd,
      agents: this.agents(),
    }).catch(() => {});
  }

  /** The person confirmed (or declined) on the computer. */
  async confirm(accept: boolean): Promise<{ ok: boolean; error?: string }> {
    const offer = this.liveOffer();
    const pending = this.pending;
    if (!offer || !pending) return { ok: false, error: "nothing to confirm" };
    this.pending = null;
    if (accept) {
      const npub = nip19.npubEncode(pending.devicePubkey);
      updateWhitelist(this.deps.cfg, npub, "add");
      rememberDevice(this.deps.cfg, npub, {
        name: pending.name,
        platform: pending.platform,
        addedAt: new Date().toISOString(),
      });
      this.lastPaired = { devicePubkey: pending.devicePubkey, secret: offer.secret };
      this.offer = null; // single use
    }
    await this.answer(pending.devicePubkey, accept);
    this.deps.state.emit("change");
    return { ok: true };
  }

  status() {
    const offer = this.liveOffer();
    return {
      offer: offer ? { link: offer.link, expiresAt: offer.expiresAt } : null,
      pending: this.pending
        ? {
            name: this.pending.name,
            platform: this.pending.platform,
            pictures: this.pending.pictures,
          }
        : null,
    };
  }

  /** Admin API routes: POST /api/pair/start, GET /api/pair/status, POST /api/pair/confirm. */
  routes = (req: IncomingMessage, res: ServerResponse, url: URL): boolean => {
    if (req.method === "POST" && url.pathname === "/api/pair/start") {
      const offer = this.newOffer();
      json(res, 200, { link: offer.link, expiresAt: offer.expiresAt });
      return true;
    }
    if (req.method === "GET" && url.pathname === "/api/pair/status") {
      json(res, 200, this.status());
      return true;
    }
    if (req.method === "POST" && url.pathname === "/api/pair/confirm") {
      void readJson(req).then(async (body) =>
        json(res, 200, await this.confirm(body.accept === true)),
      );
      return true;
    }
    return false;
  };
}
