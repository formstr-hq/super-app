import { Box, Skeleton } from "@mui/material";
import { lazy, Suspense, type ReactNode } from "react";
import { createBrowserRouter, Navigate, type RouteObject } from "react-router-dom";

import { homeRoute } from "./karm/homeRoute";
import { AppShell } from "./layout";
import { FillPage } from "./pages/FillPage";

const FormsPage = lazy(() => import("./pages/FormsPage").then((m) => ({ default: m.FormsPage })));
const CalendarPage = lazy(() =>
  import("./pages/CalendarPage").then((m) => ({ default: m.CalendarPage })),
);
const KanbanPage = lazy(() =>
  import("./pages/KanbanPage").then((m) => ({ default: m.KanbanPage })),
);
const AgentPage = lazy(() => import("./karm/AgentPage").then((m) => ({ default: m.AgentPage })));
const DevicesPage = lazy(() =>
  import("./karm/DevicesPage").then((m) => ({ default: m.DevicesPage })),
);
const PairPage = lazy(() => import("./karm/PairPage").then((m) => ({ default: m.PairPage })));
const ProjectsPage = lazy(() =>
  import("./karm/ProjectsPage").then((m) => ({ default: m.ProjectsPage })),
);
const ProjectPage = lazy(() =>
  import("./karm/ProjectPage").then((m) => ({ default: m.ProjectPage })),
);
const ScheduledPage = lazy(() =>
  import("./karm/ScheduledPage").then((m) => ({ default: m.ScheduledPage })),
);
const SharedProjectPage = lazy(() =>
  import("./karm/SharedProjectPage").then((m) => ({ default: m.SharedProjectPage })),
);
const DrivePage = lazy(() => import("./pages/DrivePage").then((m) => ({ default: m.DrivePage })));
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

/** Exported so tests can mount the same tree in a memory router. */
export const routes: RouteObject[] = [
  { path: "/forms/fill/:naddr", element: <FillPage /> },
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
        path: "projects/shared/:id",
        element: (
          <LazyRoute>
            <SharedProjectPage />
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
        path: "devices",
        element: (
          <LazyRoute>
            <DevicesPage />
          </LazyRoute>
        ),
      },
      {
        path: "forms/*",
        element: (
          <LazyRoute>
            <FormsPage />
          </LazyRoute>
        ),
      },
      {
        path: "calendar/*",
        element: (
          <LazyRoute>
            <CalendarPage />
          </LazyRoute>
        ),
      },
      {
        path: "kanban/*",
        element: (
          <LazyRoute>
            <KanbanPage />
          </LazyRoute>
        ),
      },
      {
        path: "drive/*",
        element: (
          <LazyRoute>
            <DrivePage />
          </LazyRoute>
        ),
      },
      // Pages and Polls moved out of this app and live on in the MCP server
      // only. Redirect rather than 404 — both routes were shipped, so links to
      // them exist in the wild.
      { path: "pages/*", element: <Navigate to="/forms" replace /> },
      { path: "polls/*", element: <Navigate to="/forms" replace /> },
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

export const router = createBrowserRouter(routes);
