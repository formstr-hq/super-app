/**
 * Asking somebody's bot for something, in a comment on a card. Who signed the
 * comment is what counts: the bot's own person, or its person is asked first.
 */
import type { BoardBot } from "@formstr/concord/board";
import { Button, Menu, MenuItem, Typography } from "@mui/material";
import { Bot, X } from "lucide-react";
import { useState } from "react";

import { useAccountName } from "./accounts";

/** "Your bot · laptop", or "Abhay’s bot · laptop". */
export function useBotName(bot: BoardBot | undefined, me?: string): string {
  const person = useAccountName(bot && { pubkey: bot.person });
  if (!bot) return "";
  return `${bot.person === me ? "Your" : `${person}’s`} bot${bot.name ? ` · ${bot.name}` : ""}`;
}
/** As others read it in the comment: "your" would be theirs. */
export function useBotTag(bot: BoardBot | undefined): string {
  const name = useBotName(bot);
  return bot ? `@${name}` : "";
}

function Choice({ bot, me, onClick }: { bot: BoardBot; me?: string; onClick: () => void }) {
  return (
    <MenuItem onClick={onClick} sx={{ fontSize: 14 }}>
      {useBotName(bot, me)}
    </MenuItem>
  );
}

export function TagBot({
  bots,
  chosen,
  me,
  onChoose,
}: {
  bots: BoardBot[];
  chosen?: BoardBot;
  me?: string;
  onChoose: (bot?: BoardBot) => void;
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const name = useBotName(chosen, me);
  const person = useAccountName(chosen && { pubkey: chosen.person });
  if (!bots.length) return null;
  return (
    <>
      <Button
        size="small"
        startIcon={chosen ? <X size={15} /> : <Bot size={15} />}
        aria-haspopup={chosen ? undefined : "menu"}
        aria-label={chosen ? `Don’t ask ${name}` : undefined}
        onClick={(e) => (chosen ? onChoose() : setAnchor(e.currentTarget))}
      >
        {chosen ? name : "Ask a bot"}
      </Button>
      <Menu open={!!anchor} anchorEl={anchor} onClose={() => setAnchor(null)}>
        {bots.map((b) => (
          <Choice
            key={b.pubkey}
            bot={b}
            me={me}
            onClick={() => {
              setAnchor(null);
              onChoose(b);
            }}
          />
        ))}
      </Menu>
      {chosen && (
        <Typography sx={{ flexBasis: "100%", fontSize: 13, color: "text.secondary" }}>
          {chosen.person === me
            ? "It starts by itself, if your computer is on."
            : `${person} is asked first. It starts once they allow it.`}
        </Typography>
      )}
    </>
  );
}
