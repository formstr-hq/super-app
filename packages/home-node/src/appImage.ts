import { posix } from "node:path";

/** Set by the AppImage about itself, or (the theme) replaced by it whatever it was. */
const ITS_OWN = ["APPDIR", "APPIMAGE", "ARGV0", "OWD", "GTK_THEME"];

/**
 * On Linux the desktop app is an AppImage, which points its programs to the
 * libraries it carries (LD_LIBRARY_PATH, PYTHONHOME, PATH and a dozen more).
 * Agents and the commands they run are the computer's own and break with those:
 * git can't use https, and Python doesn't start. So take them out, keeping what
 * was there before. Call once at startup, before looking for agents.
 */
export function leaveAppImage(env: NodeJS.ProcessEnv = process.env): void {
  if (!env.APPDIR || !posix.isAbsolute(env.APPDIR)) return;
  const dir = posix.join(env.APPDIR, "/");
  const inside = (path: string) => posix.join(path, "/").startsWith(dir);
  for (const [name, value] of Object.entries(env)) {
    // Ours: where the Claude Code that comes with the app is.
    if (!value || name.startsWith("KARM_")) continue;
    const paths = value.split(":");
    if (!paths.some(inside)) continue;
    // An empty entry would mean the current folder. It's the AppImage's too.
    const rest = paths.filter((p) => p && !inside(p));
    if (rest.length) env[name] = rest.join(":");
    else delete env[name];
  }
  for (const name of ITS_OWN) delete env[name];
}
