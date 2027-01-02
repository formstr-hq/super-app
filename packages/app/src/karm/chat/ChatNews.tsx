import { Button } from "@mui/material";
import { useSnackbar } from "notistack";
import { useEffect } from "react";
import { useNavigate } from "react-router-dom";

import { profileNameSoon, useProfileName } from "../../lib/profileCache";
import { useAgentStore } from "../agentStore";
import { looking } from "../looking";
import { useMeetStore } from "../meet/meetStore";
import { calledSecret } from "../meet/room";
import {
  readNotificationsEnabled,
  showSystemNotification,
  watchChatsWhileClosed,
} from "../notifications";
import { isPhoneApp } from "../platform";

import { useAlerts } from "./alerts";
import { followAccount, onNews, useChatStore, type News as ChatNewsItem } from "./chatStore";
import { Ringing, useRinging } from "./Ringing";
import { roomPath } from "./rooms";

/** An older one was a call you missed. */
const RINGS_FOR_S = 45;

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

const pathOf = (chat: { key: string; path: string }) =>
  roomPath(chat, useAgentStore.getState().projects ?? []);

/** Outside Karm, where the person is looking instead. */
async function tellSystem({ chat, message }: ChatNewsItem, secret: string | null, rings: boolean) {
  const name = await profileNameSoon(message.from);
  await showSystemNotification({
    // One for each chat, so that a busy one doesn't fill the screen.
    id: rings ? message.id : chat.key,
    title: rings ? `${name} is calling` : chat.name,
    body: rings
      ? chat.name
      : secret
        ? `${name} started a call`
        : `${name}: ${message.text.slice(0, 200)}`,
    path: secret ? `/meet#${secret}` : pathOf(chat),
    chat: chat.key,
    ring: rings,
  });
}

/** What a phone looks for by itself while Karm is closed. */
function useWatchWhileClosed(): void {
  const me = useChatStore((s) => s.me);
  const chats = useChatStore((s) => s.chats);
  const addresses = useChatStore((s) => s.addresses);
  const { messages, calls, muted } = useAlerts();
  useEffect(() => {
    // Locked, or still opening: what the phone knows stays as it is.
    if (!me) return;
    const timer = setTimeout(() => {
      const heard = addresses().filter((a) => !muted.includes(a.key));
      void watchChatsWhileClosed(
        messages ? heard.map((a) => ({ ...a, path: pathOf(a) })) : [],
        heard.length > 0 && (messages || calls),
      );
    }, 1_000);
    return () => clearTimeout(timer);
  }, [me, chats, addresses, messages, calls, muted]);
}

/** Keeps the projects' chats running wherever you are in Karm, and tells about what arrives. */
export function ChatNews() {
  const { enqueueSnackbar, closeSnackbar } = useSnackbar();
  const navigate = useNavigate();
  useEffect(() => followAccount(), []);
  useWatchWhileClosed();
  useEffect(
    () =>
      onNews((news) => {
        const { chat, message } = news;
        const { messages, calls, muted } = useAlerts.getState();
        if (!readNotificationsEnabled() || muted.includes(chat.key)) return;
        const secret = calledSecret(message.text);
        if (secret ? !calls : !messages) return;
        const free = useMeetStore.getState().stage === "none" && !useRinging.getState().call;
        const rings = !!secret && free && Date.now() - message.at < RINGS_FOR_S * 1000;
        // A call also while Karm has the focus: it may be on another screen. A phone would ring twice.
        if (!looking() || (rings && !isPhoneApp())) void tellSystem(news, secret, rings);
        if (rings) {
          const { id, from } = message;
          useRinging.setState({ call: { id, secret, from, chat: chat.name } });
          return;
        }
        const path = pathOf(chat);
        if (window.location.pathname + window.location.search === path) return;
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
  return <Ringing />;
}
