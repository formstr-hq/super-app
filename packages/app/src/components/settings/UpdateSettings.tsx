import { Button, Switch } from "@mui/material";

import { useUpdatesStore } from "../../karm/updates";

import { Row } from "./Row";

/** Only in the desktop and phone apps: the web version is always the latest. */
export function UpdateSettings() {
  const { info, auto, setAuto, state, version, error, checkedAt, check, apply } = useUpdatesStore();
  if (!info) return null;
  if (!info.supported)
    return (
      <Row title={`Karm ${info.version}`} hint="This is a test build. It doesn’t update itself." />
    );

  const status =
    state === "checking"
      ? "Looking for a new version…"
      : state === "downloading"
        ? `Downloading ${version}…`
        : state === "applying"
          ? `Installing ${version}…`
          : error
            ? `That didn’t work: ${error}`
            : state === "ready"
              ? `${version} is available`
              : checkedAt
                ? "You have the latest version"
                : "Not checked yet";
  return (
    <>
      <Row
        title="Update automatically"
        hint={
          info.asksFirst
            ? "Look for new versions. Your system asks you before one is installed."
            : "Download new versions and switch to them when you’re not using Karm"
        }
      >
        <Switch
          checked={auto}
          onChange={(_, on) => setAuto(on)}
          slotProps={{ input: { "aria-label": "Update automatically" } }}
        />
      </Row>
      <Row title={`Karm ${info.version}`} hint={status}>
        {state === "ready" ? (
          <Button size="small" onClick={() => void apply()}>
            Update now
          </Button>
        ) : (
          <Button size="small" disabled={state !== "idle"} onClick={() => void check()}>
            Check now
          </Button>
        )}
      </Row>
    </>
  );
}
