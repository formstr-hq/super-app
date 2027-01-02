import { Box, Skeleton } from "@mui/material";
import { lazy, Suspense, type ReactNode } from "react";
import { createBrowserRouter, Navigate, type RouteObject } from "react-router-dom";

import { homeRoute } from "./karm/homeRoute";
import { AppShell } from "./layout";
import { WithNews } from "./layout/WithNews";

const AgentPage = lazy(() => import("./karm/AgentPage").then((m) => ({ default: m.AgentPage })));
const ConnectionsPage = lazy(() =>
  import("./karm/ConnectionsPage").then((m) => ({ default: m.ConnectionsPage })),
);
const DevicesPage = lazy(() =>
  import("./karm/DevicesPage").then((m) => ({ default: m.DevicesPage })),
);
const OverviewPage = lazy(() =>
  import("./karm/OverviewPage").then((m) => ({ default: m.OverviewPage })),
);
const OrgChatPage = lazy(() =>
  import("./karm/chat/OrgChat").then((m) => ({ default: m.OrgChatPage })),
);
const MeetPage = lazy(() => import("./karm/meet/MeetPage").then((m) => ({ default: m.MeetPage })));
const PairPage = lazy(() => import("./karm/PairPage").then((m) => ({ default: m.PairPage })));
const ProjectsPage = lazy(() =>
  import("./karm/ProjectsPage").then((m) => ({ default: m.ProjectsPage })),
);
const ProjectPage = lazy(() =>
  import("./karm/ProjectPage").then((m) => ({ default: m.ProjectPage })),
);
const FilesPage = lazy(() => import("./karm/FilesPage").then((m) => ({ default: m.FilesPage })));
const ScheduledPage = lazy(() =>
  import("./karm/ScheduledPage").then((m) => ({ default: m.ScheduledPage })),
);
const SharedProjectPage = lazy(() =>
  import("./karm/SharedProjectPage").then((m) => ({ default: m.SharedProjectPage })),
);
const OrgProjectPage = lazy(() =>
  import("./karm/SharedProjectPage").then((m) => ({ default: m.OrgProjectPage })),
);
const SettingsPage = lazy(() =>
  import("./pages/SettingsPage").then((m) => ({ default: m.SettingsPage })),
);

function RouteFallback() {
  return (
    <Box
      sx={{
        maxWidth: "lg",
        mx: "auto",
        display: "flex",
        flexDirection: "column",
        gap: 2,
        px: 2,
        py: 3,
        width: "100%",
      }}
    >
      <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <Skeleton variant="rectangular" height={28} width={160} sx={{ borderRadius: 1 }} />
        <Skeleton variant="rectangular" height={36} width={100} sx={{ borderRadius: 1 }} />
      </Box>
      <Box sx={{ display: "flex", gap: 2, mt: 2 }}>
        <Skeleton variant="rectangular" height={160} sx={{ flex: 1, borderRadius: 2 }} />
        <Skeleton variant="rectangular" height={160} sx={{ flex: 1, borderRadius: 2 }} />
        <Skeleton
          variant="rectangular"
          height={160}
          sx={{ flex: 1, borderRadius: 2, display: { xs: "none", md: "block" } }}
        />
      </Box>
    </Box>
  );
}

function LazyRoute({ children }: { children: ReactNode }) {
  return <Suspense fallback={<RouteFallback />}>{children}</Suspense>;
}

const pages: RouteObject[] = [
  {
    path: "/pair",
    element: (
      <LazyRoute>
        <PairPage />
      </LazyRoute>
    ),
  },
  {
    path: "/",
    element: <AppShell />,
    children: [
      { index: true, element: <Navigate to={homeRoute()} replace /> },
      {
        path: "overview",
        element: (
          <LazyRoute>
            <OverviewPage />
          </LazyRoute>
        ),
      },
      {
        path: "agent",
        element: (
          <LazyRoute>
            <AgentPage />
          </LazyRoute>
        ),
      },
      {
        path: "projects",
        element: (
          <LazyRoute>
            <ProjectsPage />
          </LazyRoute>
        ),
      },
      {
        path: "projects/:id",
        element: (
          <LazyRoute>
            <ProjectPage />
          </LazyRoute>
        ),
      },
      {
        path: "projects/org/:org/:id",
        element: (
          <LazyRoute>
            <OrgProjectPage />
          </LazyRoute>
        ),
      },
      {
        path: "projects/shared/:id",
        element: (
          <LazyRoute>
            <SharedProjectPage />
          </LazyRoute>
        ),
      },
      {
        path: "projects/org/:org/chat/:id",
        element: (
          <LazyRoute>
            <OrgChatPage />
          </LazyRoute>
        ),
      },
      {
        path: "meet",
        element: (
          <LazyRoute>
            <MeetPage />
          </LazyRoute>
        ),
      },
      {
        path: "files",
        element: (
          <LazyRoute>
            <FilesPage />
          </LazyRoute>
        ),
      },
      {
        path: "scheduled",
        element: (
          <LazyRoute>
            <ScheduledPage />
          </LazyRoute>
        ),
      },
      {
        path: "connections",
        element: (
          <LazyRoute>
            <ConnectionsPage />
          </LazyRoute>
        ),
      },
      {
        path: "devices",
        element: (
          <LazyRoute>
            <DevicesPage />
          </LazyRoute>
        ),
      },
      // The standalone app screens (forms, calendar, kanban, drive, pages,
      // polls) are gone from Karm; people use the standalone apps for depth.
      // Keep their old links working by landing on projects.
      {
        path: "forms/*",
        element: <Navigate to="/projects" replace />,
      },
      {
        path: "calendar/*",
        element: <Navigate to="/projects" replace />,
      },
      {
        path: "kanban/*",
        element: <Navigate to="/projects" replace />,
      },
      {
        path: "drive/*",
        element: <Navigate to="/projects" replace />,
      },
      { path: "pages/*", element: <Navigate to="/projects" replace /> },
      { path: "polls/*", element: <Navigate to="/projects" replace /> },
      {
        path: "settings",
        element: (
          <LazyRoute>
            <SettingsPage />
          </LazyRoute>
        ),
      },
    ],
  },
];

/** Exported so tests can mount the same tree in a memory router. */
export const routes: RouteObject[] = [{ element: <WithNews />, children: pages }];

export const router = createBrowserRouter(routes);
