import { Box, Link, Typography } from "@mui/material";

export function AboutSection() {
  return (
    <Box sx={{ maxWidth: 560 }}>
      <Typography variant="h6" sx={{ fontWeight: 600, mb: 1 }}>
        About
      </Typography>
      <Typography variant="body2" sx={{ color: "text.secondary", mb: 2 }}>
        Karm brings your projects, conversations and agents together on top of Formstr. Use the
        standalone Forms, Calendar, Kanban and Drive apps for deeper editing; your data lives on
        Nostr relays and (for files) Blossom servers, and your AI keys stay on this device.
      </Typography>
      <Typography variant="body2">
        <Link
          href="https://formstr.app"
          target="_blank"
          rel="noopener noreferrer"
          underline="hover"
        >
          formstr.app
        </Link>
      </Typography>
    </Box>
  );
}
