import { useEffect, useState } from "react";

function readSubscriptions(key: string): Set<string> {
  const value: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
  return new Set(Array.isArray(value) ? value.filter((name) => typeof name === "string") : []);
}

export function useCategorySubscriptions(pubkey: string | null) {
  const key = `formstr:public-event-categories:${pubkey ?? "guest"}`;
  const [subscriptions, setSubscriptions] = useState(() => {
    try {
      return readSubscriptions(key);
    } catch {
      return new Set<string>();
    }
  });

  useEffect(() => {
    function onStorage(event: StorageEvent) {
      if (event.key !== key && event.key !== null) return;
      try {
        setSubscriptions(readSubscriptions(key));
      } catch {
        setSubscriptions(new Set());
      }
    }
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [key]);

  function toggleSubscription(category: string) {
    let next = new Set(subscriptions);
    try {
      next = readSubscriptions(key);
    } catch {
      // The in-memory selection also works when browser storage is unavailable.
    }
    if (subscriptions.has(category)) next.delete(category);
    else next.add(category);
    setSubscriptions(next);
    try {
      localStorage.setItem(key, JSON.stringify([...next]));
    } catch {
      // Keep the selection for this session.
    }
  }

  return { subscriptions, toggleSubscription };
}
