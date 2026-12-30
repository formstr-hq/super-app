import { Box, MenuItem, Select, Switch } from "@mui/material";

import { isPhoneApp } from "../../karm/platform";
import { canTalk, useVoiceStore, VOICES } from "../../karm/voice/voiceStore";

import { Row } from "./Row";

/** Conversation mode on this device: offered or not, and with which voice. */
export function VoiceSettings() {
  const { enabled, voice, wakeWord, sounds, always } = useVoiceStore();
  const { setEnabled, setVoice, setWakeWord, setSounds, setAlways } = useVoiceStore();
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
          title="Wait for “Hey partner”"
          hint="Say it once, then just talk. After a pause, or a minute of quiet, others can talk without being heard until you say it again. “Partner, pause” and “Goodbye” work any time."
        >
          <Switch
            checked={wakeWord}
            onChange={(e) => setWakeWord(e.target.checked)}
            inputProps={{ "aria-label": "Wait for “Hey partner”" }}
          />
        </Row>
      )}
      {works && enabled && wakeWord && (
        <Row
          title="Always listen for “Hey partner”"
          hint={
            isPhoneApp()
              ? "No tap needed, also with the screen off, until you close Karm. The microphone stays on, with a notification, and it uses more battery."
              : "No tap needed while Karm is open. The microphone stays on. It talks to the conversation you had open last."
          }
        >
          <Switch
            checked={always}
            onChange={(e) => setAlways(e.target.checked)}
            inputProps={{ "aria-label": "Always listen for “Hey partner”" }}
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
