/**
 * Routes that should render edge-to-edge, filling the main content area instead
 * of sitting inside the centered `maxWidth` container.
 */
const FULL_BLEED_PREFIXES = [
  "/overview",
  "/agent",
  "/projects",
  "/chat",
  "/meet",
  "/scheduled",
  "/files",
  "/connections",
];

export function isFullBleedRoute(pathname: string): boolean {
  return FULL_BLEED_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}
