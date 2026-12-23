import { useAuthStore } from "../stores";

import { LoginDialog } from "./LoginDialog";
import { UnlockDialog } from "./UnlockDialog";

/**
 * The app's sign-in and unlock dialogs. Mounted once at the root so every
 * route — including the phone's standalone Connect screen — can open them
 * through `authStore`.
 */
export function AuthDialogs() {
  const authModalOpen = useAuthStore((s) => s.authModalOpen);
  const authModalMode = useAuthStore((s) => s.authModalMode);
  const closeAuthModal = useAuthStore((s) => s.closeAuthModal);
  return (
    <>
      <LoginDialog open={authModalOpen && authModalMode === "login"} onClose={closeAuthModal} />
      <UnlockDialog open={authModalOpen && authModalMode === "unlock"} onClose={closeAuthModal} />
    </>
  );
}
