import { describe, expect, it } from "vitest";

import { leaveAppImage } from "./appImage";

const A = "/tmp/.mount_Karm_0iJPlp";

describe("leaveAppImage", () => {
  it("takes out what the AppImage added, and keeps the rest", () => {
    const env = {
      APPDIR: A,
      APPIMAGE: "/home/me/Karm.AppImage",
      ARGV0: "/home/me/Karm.AppImage",
      OWD: "/home/me",
      GTK_THEME: "Adwaita:dark",
      LD_LIBRARY_PATH: `${A}/usr/lib/:${A}/lib64/:`,
      PYTHONHOME: `${A}/usr/`,
      PERLLIB: `${A}/usr/share/perl5/:/home/me/perl`,
      GTK_PATH: `${A}//usr/lib/gtk-3.0`,
      GTK_DATA_PREFIX: A,
      PATH: `${A}/usr/bin/:/home/me/.local/bin:/usr/bin`,
      XDG_DATA_DIRS: `${A}/usr/share:/usr/share`,
      KARM_CLAUDE_BIN: `${A}/usr/bin/karm-claude`,
      // Not the AppImage's: another folder that starts the same, and other values.
      OTHER: `${A}x/lib`,
      HOME: "/home/me",
      EMPTY: "",
    };
    leaveAppImage(env);
    expect(env).toEqual({
      PERLLIB: "/home/me/perl",
      PATH: "/home/me/.local/bin:/usr/bin",
      XDG_DATA_DIRS: "/usr/share",
      KARM_CLAUDE_BIN: `${A}/usr/bin/karm-claude`,
      OTHER: `${A}x/lib`,
      HOME: "/home/me",
      EMPTY: "",
    });
  });

  it("changes nothing outside an AppImage", () => {
    const env = { LD_LIBRARY_PATH: "/opt/lib:", GTK_THEME: "Mine" };
    leaveAppImage(env);
    expect(env).toEqual({ LD_LIBRARY_PATH: "/opt/lib:", GTK_THEME: "Mine" });
  });
});
