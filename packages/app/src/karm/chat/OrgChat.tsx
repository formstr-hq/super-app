import type { Org } from "@formstr/concord";
import { Button, ButtonBase, Typography } from "@mui/material";
import { ArrowLeft, ChevronRight, MessagesSquare } from "lucide-react";
import { useNavigate, useParams } from "react-router-dom";

import { KarmScreen } from "../KarmScreen";
import { useOrgsStore } from "../orgs";

import { useChatStore, type Chat } from "./chatStore";
import { ProjectChat } from "./ProjectChat";

/** How many messages of a chat are new, or nothing. */
export function Unread({ room }: { room?: string }) {
  const unread = useChatStore((s) => s.chats.find((c) => c.key === room)?.unread ?? 0);
  if (!unread) return null;
  return (
    <Typography sx={{ fontSize: 13, fontWeight: 600, flexShrink: 0 }}>
      {unread > 99 ? "99+" : unread} new {unread === 1 ? "message" : "messages"}
    </Typography>
  );
}

const titleOf = (chat: Chat | undefined, org: string) =>
  !chat || chat.name === org ? `Everyone in ${org}` : chat.name;

/** The chat for everyone in an organization. Other Concord apps can add more. */
export function OrgChats({ org }: { org: Org }) {
  const navigate = useNavigate();
  const chats = useChatStore((s) => s.chats);
  return chats
    .filter((c) => c.key.startsWith(`org:${org.id}:`))
    .map((chat) => (
      <ButtonBase
        key={chat.key}
        onClick={() => navigate(chat.path)}
        sx={{
          ...{ display: "flex", width: "100%", textAlign: "left", gap: 1, px: 1, py: 1.5, mb: 2 },
          ...{ borderTop: 1, borderBottom: 1, borderColor: "divider" },
          "&:hover": { bgcolor: "action.hover" },
        }}
      >
        <MessagesSquare size={16} />
        <Typography noWrap sx={{ flex: 1, minWidth: 0, fontWeight: 600 }}>
          {titleOf(chat, org.name)}
        </Typography>
        <Unread room={chat.key} />
        <ChevronRight size={16} />
      </ButtonBase>
    ));
}

export function OrgChatPage() {
  const { org = "", id = "" } = useParams();
  const key = `org:${org}:${id}`;
  const navigate = useNavigate();
  const name = useOrgsStore((s) => s.orgs.find((o) => o.id === org)?.name);
  const chat = useChatStore((s) => s.chats.find((c) => c.key === key));
  return (
    <KarmScreen>
      <Button
        size="small"
        color="inherit"
        startIcon={<ArrowLeft size={15} />}
        onClick={() => navigate("/projects")}
        sx={{ ml: -0.5, mb: 1 }}
      >
        {name ?? "Projects"}
      </Button>
      <Typography component="h1" variant="h5" sx={{ fontWeight: 600, mb: 2 }}>
        {name ? titleOf(chat, name) : "Chat"}
      </Typography>
      <ProjectChat room={key} />
    </KarmScreen>
  );
}
