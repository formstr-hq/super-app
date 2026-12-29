import { useAuthStore } from "../../stores/authStore";

/**
 * Which store re-reads itself when a scope changes.
 *
 * The Karm app only keeps the profile warm now; the standalone app modules are
 * no longer rendered here.
 */
const BINDINGS: Record<string, () => Promise<void>> = {
  profile: () => useAuthStore.getState().refreshProfile(),
};

/** The refetch for a module, or undefined if the scope is warm-only. */
export function refetchFor(module: string): (() => Promise<void>) | undefined {
  return BINDINGS[module];
}
