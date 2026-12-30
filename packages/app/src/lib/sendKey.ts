import type { KeyboardEvent } from "react";

/** In a message box Enter starts a new line, so nothing is sent half-written. Ctrl+Enter (⌘ on a Mac) sends. */
export const isSendKey = (e: KeyboardEvent): boolean =>
  e.key === "Enter" && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing;

export const SEND_HINT = /Mac|iPhone|iPad/.test(globalThis.navigator?.userAgent ?? "")
  ? "Send (⌘+Enter)"
  : "Send (Ctrl+Enter)";
