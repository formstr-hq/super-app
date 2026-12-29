/**
 * Who on a shared project a card is assigned to. It only says whose it is:
 * nothing starts on their computer, and they need no access to anyone's.
 */
import { Box, Button, ButtonBase, Checkbox, Menu, MenuItem, Typography } from "@mui/material";
import { UserPlus } from "lucide-react";
import { Fragment, useContext, useState } from "react";

import { AccountName, AccountsShown } from "./accounts";
import { useCardActivity, type ProjectCard } from "./boards";
import { columnName, ColumnsContext, isFinished, type Column } from "./columns";
import { ago } from "./ConversationList";
import { ActivityLabel } from "./ProjectBoard";
import { message, Problem, Section } from "./projectParts";

/** The people on a card, and choosing them if `loadPeople` is given. */
export function Assignees({
  card,
  me,
  loadPeople,
  busy,
  onAssign,
}: {
  card: ProjectCard;
  /** The account work here is done as. */
  me?: string;
  /** Everyone on the project. */
  loadPeople?: () => Promise<string[]>;
  busy: boolean;
  onAssign: (person: string, assigned: boolean) => void;
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [people, setPeople] = useState<string[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  // With the names recorded on the card, for people without a profile.
  const recorded = useContext(AccountsShown);
  const account = (pubkey: string) => ({
    pubkey,
    name: recorded.find((a) => a.pubkey === pubkey && a.name)?.name,
  });
  const assigned = card.assignees ?? [];
  if (!assigned.length && !loadPeople) return null;

  const all = [...new Set([...(people ?? []), ...assigned])];
  const choices = [...all.filter((p) => p === me), ...all.filter((p) => p !== me)];
  const open = async (at: HTMLElement) => {
    setAnchor(at);
    setProblem(null);
    try {
      setPeople(await loadPeople!());
    } catch (e) {
      setProblem(message(e));
    }
  };
  return (
    <Box sx={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 1, mt: 1 }}>
      <Typography sx={{ fontSize: 14 }}>
        {assigned.length ? "Assigned to " : "Not assigned to anyone"}
        {assigned.map((p, i) => (
          <Fragment key={p}>
            {i > 0 && ", "}
            <AccountName account={account(p)} />
            {p === me && " (you)"}
          </Fragment>
        ))}
      </Typography>
      {loadPeople && (
        <Button
          size="small"
          startIcon={<UserPlus size={15} />}
          aria-haspopup="menu"
          onClick={(e) => void open(e.currentTarget)}
        >
          {assigned.length ? "Change people" : "Assign"}
        </Button>
      )}
      <Menu open={!!anchor} anchorEl={anchor} onClose={() => setAnchor(null)}>
        <AccountsShown.Provider value={choices.map(account)}>
          {choices.map((p) => {
            const on = assigned.includes(p);
            return (
              <MenuItem
                key={p}
                role="menuitemcheckbox"
                aria-checked={on}
                disabled={busy}
                onClick={() => onAssign(p, !on)}
                sx={{ fontSize: 14, py: 0.25, pl: 0.5 }}
              >
                <Checkbox size="small" checked={on} tabIndex={-1} aria-hidden disableRipple />
                <span>
                  <AccountName account={account(p)} />
                  {p === me && " (you)"}
                  {people && !people.includes(p) && " · no longer on the project"}
                </span>
              </MenuItem>
            );
          })}
        </AccountsShown.Provider>
        {!people && !problem && (
          <MenuItem disabled sx={{ fontSize: 14 }}>
            Looking up who’s on the project…
          </MenuItem>
        )}
        {problem && (
          <Box component="li" role="none" sx={{ px: 2, maxWidth: 320 }}>
            <Problem text={problem} />
          </Box>
        )}
      </Menu>
    </Box>
  );
}

/** A card in a list outside the board: its title, and where it is or what it needs. */
export function CardRow({ card, onOpen }: { card: ProjectCard; onOpen: () => void }) {
  const activity = useCardActivity()(card);
  const columns = useContext(ColumnsContext);
  return (
    <ButtonBase
      onClick={onOpen}
      sx={{
        display: "flex",
        width: "100%",
        textAlign: "left",
        gap: 1.5,
        py: 1.25,
        borderTop: 1,
        borderColor: "divider",
      }}
    >
      <Typography sx={{ flex: 1, minWidth: 0, fontSize: 15, overflowWrap: "anywhere" }}>
        {card.title}
      </Typography>
      {activity ? (
        <ActivityLabel activity={activity} />
      ) : (
        <Typography sx={{ flexShrink: 0, fontSize: 13, color: "text.secondary" }}>
          in {columnName(columns, card.column)} · {ago(card.updatedAt)}
        </Typography>
      )}
    </ButtonBase>
  );
}

const FIRST = ["doing", "review"];
const place = (c: ProjectCard) => FIRST.indexOf(c.column) + 1 || FIRST.length + 1;

/** What someone still has to do, started work first. */
export const assignedTo = (
  cards: ProjectCard[],
  person: string | undefined,
  columns: Column[],
): ProjectCard[] =>
  person
    ? cards
        .filter((c) => !isFinished(columns, c.column) && c.assignees?.includes(person))
        .sort((a, b) => place(a) - place(b))
    : [];

/** Your cards, if you have any. */
export function AssignedToYou({
  cards,
  me,
  onOpen,
}: {
  cards: ProjectCard[];
  me?: string;
  onOpen: (cardId: string) => void;
}) {
  const mine = assignedTo(cards, me, useContext(ColumnsContext));
  if (!mine.length) return null;
  return (
    <Section title="Assigned to you">
      {mine.map((c) => (
        <CardRow key={c.id} card={c} onOpen={() => onOpen(c.id)} />
      ))}
    </Section>
  );
}
