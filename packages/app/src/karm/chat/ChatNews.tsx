import { Button } from "@mui/material";
import { useSnackbar } from "notistack";
import { useEffect } from "react";
import { useNavigate } from "react-router-dom";

import { useProfileName } from "../../lib/profileCache";
import { useAgentStore } from "../agentStore";
import { secretIn } from "../meet/room";

import { followAccount, onNews } from "./chatStore";
import { roomPath } from "./rooms";

/** Looks the name up: after a reload it may not be known yet. */
function News({ from, text }: { from: string; text: string }) {
  const name = useProfileName(from);
  return (
    <span>
      {name}
      {text}
    </span>
  );
}

/** Keeps the projects' chats running wherever you are in Karm, and shows what arrives. */
export function ChatNews() {
  const { enqueueSnackbar, closeSnackbar } = useSnackbar();
  const navigate = useNavigate();
  useEffect(() => followAccount(), []);
  useEffect(
    () =>
      onNews(({ chat, message }) => {
        const path = roomPath(chat.key, useAgentStore.getState().projects ?? []);
        if (window.location.pathname + window.location.search === path) return;
        const secret = secretIn(message.text);
        const text = secret
          ? ` started a call in ${chat.name}`
          : ` in ${chat.name}: ${message.text.slice(0, 80)}`;
        const key = enqueueSnackbar(<News from={message.from} text={text} />, {
          autoHideDuration: secret ? 30_000 : 6_000,
          action: (
            <Button
              size="small"
              color="inherit"
              onClick={() => {
                closeSnackbar(key);
                navigate(secret ? `/meet#${secret}` : path);
              }}
            >
              {secret ? "Join" : "Open"}
            </Button>
          ),
        });
      }),
    [enqueueSnackbar, closeSnackbar, navigate],
  );
  return null;
}
