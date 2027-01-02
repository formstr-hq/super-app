import { useSyncExternalStore } from "react";

/** Someone is at this device and has Karm in front of them. */
export const looking = () => document.visibilityState === "visible" && document.hasFocus();

const follow = (changed: () => void) => {
  document.addEventListener("visibilitychange", changed);
  window.addEventListener("focus", changed);
  window.addEventListener("blur", changed);
  return () => {
    document.removeEventListener("visibilitychange", changed);
    window.removeEventListener("focus", changed);
    window.removeEventListener("blur", changed);
  };
};
export const useLooking = () => useSyncExternalStore(follow, looking);
