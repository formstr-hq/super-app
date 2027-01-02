import { lazy, Suspense } from "react";
import { Outlet } from "react-router-dom";

import { NotificationToasts } from "../karm/NotificationToasts";

const ChatNews = lazy(() => import("../karm/chat/ChatNews").then((m) => ({ default: m.ChatNews })));

/**
 * Notifications, and what a tapped one opens, on every page. Also the one for
 * connecting a computer: without one, that's where Karm opens.
 */
export function WithNews() {
  return (
    <>
      <Outlet />
      <NotificationToasts />
      <Suspense>
        <ChatNews />
      </Suspense>
    </>
  );
}
