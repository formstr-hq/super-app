import { Button } from "@mui/material";
import { useSnackbar } from "notistack";
import { useEffect } from "react";
import { useNavigate } from "react-router-dom";

import { useProfileName } from "../../lib/profileCache";
import { secretIn } from "../meet/room";

import { followAccount, onNewMessage, useChatStore } from "./chatStore";

/** Looks the name up: after a reload, or in a group, it may not be known yet. */
function News({ from, text }: { from: string; text: string }) {
  const name = useProfileName(from);
  return (
    <span>
      {name}
      {text}
    </span>
  );
}

/** Keeps chat running wherever you are in Karm, and shows what arrives. */
export function ChatNews() {
  const { enqueueSnackbar, closeSnackbar } = useSnackbar();
  const navigate = useNavigate();
  useEffect(() => followAccount(), []);
  useEffect(
    () =>
      onNewMessage((message, conversation) => {
        const here = new URLSearchParams(window.location.search).get("with");
        if (window.location.pathname === "/chat" && here === conversation) return;
        const secret = secretIn(message.text);
        const text = secret ? " started a call" : `: ${message.text.slice(0, 80)}`;
        const key = enqueueSnackbar(<News from={message.from} text={text} />, {
          autoHideDuration: secret ? 30_000 : 6_000,
          action: (
            <Button
              size="small"
              color="inherit"
              onClick={() => {
                closeSnackbar(key);
                useChatStore.getState().markRead(conversation);
                navigate(secret ? `/meet#${secret}` : `/chat?with=${conversation}`);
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
