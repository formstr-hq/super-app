import { Capacitor } from "@capacitor/core";
import { createSigner, type AndroidSignerPlugin, type Signer } from "@formstr/signer";
import { NostrSignerPlugin } from "nostr-signer-capacitor-plugin";

/**
 * The app's single @formstr/signer instance — owns identity, accounts, and
 * persistence (localStorage under the "formstr:signer:" prefix). `appName` is
 * required for the nostrconnect (NIP-46 QR) flow; remote signers show it on the
 * consent screen.
 */
export const isAndroidApp =
  typeof Capacitor !== "undefined" && Capacitor.getPlatform() === "android";

export const appSigner: Signer = createSigner({
  appName: "Formstr",
  appUrl: typeof window !== "undefined" ? window.location.origin : undefined,
  storageKeyPrefix: "formstr:signer:",
  // NIP-55 signer apps (Amber and the like) exist only in the Android app.
  // Only pass the Capacitor plugin there: on the web its bridge is not needed
  // and can interfere with React 19's event handling.
  ...(isAndroidApp
    ? { androidSignerPlugin: NostrSignerPlugin as unknown as AndroidSignerPlugin }
    : {}),
});
