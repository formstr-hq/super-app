import { Box, MenuItem, Select, Switch } from "@mui/material";

import { canTalk, useVoiceStore, VOICES } from "../../karm/voice/voiceStore";

import { Row } from "./Row";

/** Conversation mode on this device: offered or not, and with which voice. */
export function VoiceSettings() {
  const { enabled, voice, wakeWord, sounds, setEnabled, setVoice, setWakeWord, setSounds } =
    useVoiceStore();
  const works = canTalk();
  return (
    <>
      <Row
        title="Conversation mode"
        hint={
          works
            ? "Talk with your agent and hear a short reply. In English. What you say is written down on this device; the sound never leaves it."
            : "This device doesn't let Karm use a microphone."
        }
      >
        <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
          {works && enabled && (
            <Select
              size="small"
              value={voice}
              onChange={(e) => setVoice(e.target.value)}
              inputProps={{ "aria-label": "Voice" }}
            >
              {VOICES.map((v) => (
                <MenuItem key={v.id} value={v.id}>
                  {v.name}
                </MenuItem>
              ))}
            </Select>
          )}
          <Switch
            checked={works && enabled}
            disabled={!works}
            onChange={(e) => setEnabled(e.target.checked)}
            inputProps={{ "aria-label": "Conversation mode" }}
          />
        </Box>
      </Row>
      {works && enabled && (
        <Row
          title="Wait for “Hey Karm”"
          hint="Say “Hey Karm” before what you want, so talking to others isn't sent to your agent. Interrupted? Say “Karm, pause”, then “Hey Karm, go on”. “Hey Karm, goodbye” ends the conversation."
        >
          <Switch
            checked={wakeWord}
            onChange={(e) => setWakeWord(e.target.checked)}
            inputProps={{ "aria-label": "Wait for “Hey Karm”" }}
          />
        </Row>
      )}
      {works && enabled && (
        <Row
          title="Sounds while it works"
          hint="Beeps while you're being recorded, typing and a few words while it works, and a sound when it's your turn."
        >
          <Switch
            checked={sounds}
            onChange={(e) => setSounds(e.target.checked)}
            inputProps={{ "aria-label": "Sounds while it works" }}
          />
        </Row>
      )}
    </>
  );
}
