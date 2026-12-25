import { hasNostrExtension, watchNostrExtension } from "@formstr/signer";
import { useEffect, useState } from "react";

import { isDesktopApp, isPhoneApp } from "../karm/platform";

import { appSigner, isAndroidApp } from "./appSigner";

/**
 * Where a remote signer (NIP-46 QR pairing) meets this app. Keep it the same as
 * Nail's list (`NOSTRCONNECT_RELAYS` in its `client/web/src/lib/signer.ts`).
 * Accounts already paired keep the relays they were paired on.
 */
export const NOSTRCONNECT_RELAYS = [
  "wss://relay.formstr.app",
  "wss://relay.primal.net",
  "wss://nos.lol",
];

export interface SignInMethods {
  /** Browser extension (NIP-07). */
  extension: boolean;
  /** Installed signer apps such as Amber (NIP-55), through the Android app. */
  signerApps: boolean;
  /** The same signer apps from a browser on Android, which needs the clipboard. */
  signerAppsWeb: { visible: boolean; warning?: string };
}

/** The sign-in methods that can work where Karm is running. Remote signers work everywhere. */
export function signInMethods(extensionFound = hasNostrExtension()): SignInMethods {
  const inBrowser = !isPhoneApp() && !isDesktopApp();
  const phoneBrowser = inBrowser && /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent);
  return {
    // The apps' web views can't load extensions, and few phone browsers can. A computer's browser
    // can, so it's offered there even before one is installed.
    extension: inBrowser && (!phoneBrowser || extensionFound),
    signerApps: isAndroidApp,
    signerAppsWeb: inBrowser ? appSigner.nip55WebSupport() : { visible: false },
  };
}

/** `signInMethods`, kept current: an extension can show up after the page has loaded. */
export function useSignInMethods(): SignInMethods {
  const [extensionFound, setExtensionFound] = useState(hasNostrExtension);
  useEffect(() => watchNostrExtension(setExtensionFound), []);
  return signInMethods(extensionFound);
}
