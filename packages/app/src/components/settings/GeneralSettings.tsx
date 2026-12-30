import { Box, ToggleButton, ToggleButtonGroup, Typography } from "@mui/material";
import { Moon, Sun } from "lucide-react";

import { useSettingsStore } from "../../stores/settingsStore";

import { NotificationSettings } from "./NotificationSettings";
import { Row } from "./Row";
import { UpdateSettings } from "./UpdateSettings";
import { VoiceSettings } from "./VoiceSettings";

export function GeneralSettings() {
  const { themeMode, toggleTheme } = useSettingsStore();

  return (
    <Box>
      <Typography variant="h6" sx={{ fontWeight: 600, mb: 1 }}>
        General
      </Typography>
      <Box sx={{ maxWidth: 560 }}>
        <Row title="Theme" hint="Light or dark appearance">
          <ToggleButtonGroup
            size="small"
            exclusive
            value={themeMode}
            onChange={(_, v) => {
              if (v && v !== themeMode) toggleTheme();
            }}
          >
            <ToggleButton value="light" sx={{ textTransform: "none", gap: 0.75 }}>
              <Sun size={15} /> Light
            </ToggleButton>
            <ToggleButton value="dark" sx={{ textTransform: "none", gap: 0.75 }}>
              <Moon size={15} /> Dark
            </ToggleButton>
          </ToggleButtonGroup>
        </Row>

        <VoiceSettings />

        <NotificationSettings />

        <UpdateSettings />
      </Box>
    </Box>
  );
}
