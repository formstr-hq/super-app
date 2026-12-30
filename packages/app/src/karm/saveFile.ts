/**
 * Saving a file on this device as it arrives. The desktop and phone apps write
 * it to Downloads themselves, because their windows can't save files the way
 * a browser does.
 */
import { registerPlugin } from "@capacitor/core";
import { invoke } from "@tauri-apps/api/core";

import { isDesktopApp, isPhoneApp } from "./platform";

export interface Saver {
  write(bytes: Uint8Array): Promise<void>;
  /** Everything is written. Returns where, in words. */
  finish(): Promise<string>;
  /** Leave nothing behind. */
  cancel(): Promise<void>;
}

interface KarmFilesPlugin {
  begin(options: { name: string }): Promise<{ id: string }>;
  write(options: { id: string; data: string }): Promise<void>;
  finish(options: { id: string }): Promise<{ where: string }>;
  cancel(options: { id: string }): Promise<void>;
}

const phone = registerPlugin<KarmFilesPlugin>("KarmFiles");

export function base64(bytes: Uint8Array): string {
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

export async function openSaver(name: string): Promise<Saver> {
  if (isDesktopApp()) {
    const id = await invoke<string>("save_begin", { name });
    return {
      write: (bytes) => invoke("save_write", { id, data: base64(bytes) }),
      finish: () => invoke<string>("save_finish", { id }),
      cancel: () => invoke("save_cancel", { id }),
    };
  }
  if (isPhoneApp()) {
    const { id } = await phone.begin({ name });
    return {
      write: (bytes) => phone.write({ id, data: base64(bytes) }),
      finish: async () => (await phone.finish({ id })).where,
      cancel: () => phone.cancel({ id }),
    };
  }
  const parts: BlobPart[] = [];
  return {
    write: async (bytes) => void parts.push(bytes as BlobPart),
    async finish() {
      const url = URL.createObjectURL(new Blob(parts, { type: "application/octet-stream" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      // Some browsers start reading it a moment later.
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      return "your browser’s downloads";
    },
    cancel: async () => void parts.splice(0),
  };
}
