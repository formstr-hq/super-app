import { Box, Button, CircularProgress, Typography } from "@mui/material";
import { useEffect, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";

import {
  hideSignerApprovals,
  useSignerApproval,
  type SignerApproval,
} from "../auth/signerApproval";

const WHERE: Record<SignerApproval, string> = {
  extension: "Approve the request in your browser extension.",
  remote: "Approve the request in your remote signer.",
  "signer-app": "Approve the request in your signer app.",
};

const TABBABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function isTabbable(el: HTMLElement): boolean {
  return (
    el.tabIndex >= 0 &&
    el.getClientRects().length > 0 &&
    el.closest('[aria-hidden="true"]') === null
  );
}

/** The topmost open MUI dialog or drawer, if one is open. */
function topDialog(): HTMLElement | null {
  const modals = [
    ...document.querySelectorAll<HTMLElement>(".MuiDialog-root, .MuiDrawer-root"),
  ].filter((el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden");
  return modals.at(-1) ?? null;
}

/**
 * A fixed bar while something waits for the person to approve it in their
 * signer. Mounted once at the root (in a portal) and reserves its height at
 * the top of the page and dialogs, so it never covers header controls or a
 * dialog's top buttons.
 */
export function SignerApprovalNotice() {
  const pending = useSignerApproval((s) => s.pending);
  const kind = useSignerApproval((s) => s.kind);
  const slow = useSignerApproval((s) => s.slow);
  const visible = !!(pending && kind);
  const ref = useRef<HTMLDivElement>(null);

  // Make room under the bar on the page and in dialogs.
  useLayoutEffect(() => {
    const root = document.documentElement;
    if (!visible) {
      root.style.removeProperty("--signer-approval-space");
      return;
    }
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const height = Math.ceil(el.getBoundingClientRect().height);
      root.style.setProperty("--signer-approval-space", `${height}px`);
    };
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(el);
    window.addEventListener("resize", measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
      root.style.removeProperty("--signer-approval-space");
    };
  }, [visible, pending, kind, slow]);

  // MUI hides all siblings of an open modal from screen readers. The bar is a
  // status region of its own, so keep it out of that hiding.
  useEffect(() => {
    if (!visible) return;
    const el = ref.current;
    if (!el) return;
    const keep = () => {
      if (el.getAttribute("aria-hidden") === "true") el.removeAttribute("aria-hidden");
    };
    keep();
    const observer = new MutationObserver(keep);
    observer.observe(el, { attributes: true, attributeFilter: ["aria-hidden"] });
    return () => observer.disconnect();
  }, [visible]);

  // While a dialog is open its focus trap keeps the keyboard inside it. Let
  // the slow-request Hide button take part in the Tab cycle.
  useEffect(() => {
    if (!visible || !slow) return;
    const notice = ref.current;
    const hide = notice?.querySelector<HTMLElement>("button");
    if (!notice || !hide) return;
    const focusIn = (event: FocusEvent) => {
      const target = event.target as Node | null;
      if (target && notice.contains(target)) event.stopImmediatePropagation();
    };
    const keyDown = (event: KeyboardEvent) => {
      if (event.key !== "Tab" || event.defaultPrevented) return;
      const dialog = topDialog();
      if (!dialog) return;
      const paper =
        dialog.querySelector<HTMLElement>('[role="dialog"], .MuiDrawer-paper') ?? dialog;
      const focusable = [...paper.querySelectorAll<HTMLElement>(TABBABLE)].filter(isTabbable);
      if (!focusable.length) return;
      const active = document.activeElement as HTMLElement | null;
      const onNotice = !!active && notice.contains(active);
      const inDialog = !!active && dialog.contains(active);
      if (!onNotice && !inDialog) return;
      const order = [...focusable, hide];
      const index = active ? order.indexOf(active) : -1;
      if (index === -1) return;
      if (event.shiftKey) {
        if (index === 0) {
          event.preventDefault();
          hide.focus();
        } else if (onNotice) {
          event.preventDefault();
          focusable[focusable.length - 1].focus();
        }
      } else if (onNotice) {
        event.preventDefault();
        focusable[0].focus();
      } else if (index === focusable.length - 1) {
        event.preventDefault();
        hide.focus();
      }
    };
    document.addEventListener("focusin", focusIn, true);
    document.addEventListener("keydown", keyDown, true);
    return () => {
      document.removeEventListener("focusin", focusIn, true);
      document.removeEventListener("keydown", keyDown, true);
    };
  }, [visible, slow]);

  if (!visible || !kind) return null;
  const detail = slow && kind === "remote" ? `${WHERE[kind]} It may be offline.` : WHERE[kind];
  return createPortal(
    <Box
      ref={ref}
      role="status"
      aria-live="polite"
      sx={{
        position: "fixed",
        top: 0,
        left: 0,
        right: 0,
        zIndex: (t) => t.zIndex.modal + 2,
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        gap: 1,
        px: 2,
        pt: "calc(8px + env(safe-area-inset-top, 0px))",
        pb: 1,
        bgcolor: "background.paper",
        borderBottom: 1,
        borderColor: "divider",
        boxShadow: 3,
      }}
    >
      <CircularProgress size={14} color="warning" aria-hidden />
      <Typography sx={{ fontSize: 13, fontWeight: 600, flexShrink: 0 }}>
        Waiting for signer approval
      </Typography>
      <Typography
        sx={{ fontSize: 13, color: "text.secondary", minWidth: 0, overflowWrap: "anywhere" }}
      >
        {detail}
        {pending > 1 ? ` ${pending} requests are waiting.` : ""}
      </Typography>
      {slow && (
        <Button
          size="small"
          color="inherit"
          onClick={hideSignerApprovals}
          sx={{ ml: "auto", flexShrink: 0 }}
        >
          Hide
        </Button>
      )}
    </Box>,
    document.body,
  );
}
