import { MenuItem, TextField } from "@mui/material";
import { useEffect } from "react";

import { useBlossomServers } from "./blossomServers";

/** Which Blossom server a file goes by way of. */
export function ServerChoice({
  server,
  onChange,
}: {
  server: string;
  onChange: (server: string) => void;
}) {
  const servers = useBlossomServers((s) => s.servers);
  const loadServers = useBlossomServers((s) => s.loadServers);
  useEffect(() => {
    void loadServers();
  }, [loadServers]);
  const urls = [...new Set([server, ...servers.map((s) => s.url)])].filter((u) =>
    u.startsWith("https://"),
  );
  return (
    <TextField
      select
      fullWidth
      size="small"
      label="Server"
      value={server}
      onChange={(e) => onChange(e.target.value)}
    >
      {urls.map((url) => (
        <MenuItem key={url} value={url}>
          {url.replace("https://", "")}
        </MenuItem>
      ))}
    </TextField>
  );
}
