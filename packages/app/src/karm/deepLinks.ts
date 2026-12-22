import { App } from "@capacitor/app";

import { isPhoneApp } from "./platform";

/**
 * The computer's pairing code is a `karm://pair?…` link. When the phone opens
 * one (camera app, a message), go straight to pairing with it.
 */
export function listenForPairLinks(navigate: (to: string) => void): void {
  if (!isPhoneApp()) return;
  void App.addListener("appUrlOpen", ({ url }) => {
    if (url.startsWith("karm://pair")) navigate(`/pair?link=${encodeURIComponent(url)}`);
  });
}
