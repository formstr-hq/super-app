import type { Member, Org } from "@formstr/concord";
import {
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  TextField,
  Typography,
} from "@mui/material";
import { Fragment, useState, type ReactNode } from "react";

import { letPaint } from "../components/CreateAccount";
import { formatNpub, npubToHex } from "../lib/npub";

import { AccountName, AccountsShown } from "./accounts";
import { AddComputer } from "./AddComputer";
import {
  inviteTo,
  leaveOrg,
  letBotBack,
  makeAdmin,
  mayManage,
  removeBot,
  removeMember,
  roleIn,
  useOrgsStore,
  type OrgRole,
} from "./orgs";
import { notSaved, Problem } from "./projectParts";

const ROLE: Record<OrgRole, string> = { owner: "Owner", admin: "Admin", member: "Member" };
const ORDER: OrgRole[] = ["owner", "admin", "member"];

/** Who's in an organization: see, invite, make admin, remove, leave. */
export function OrgPeople({ org, onClose }: { org: Org; onClose: () => void }) {
  // It changes in place; this says when.
  useOrgsStore((s) => s.version);
  const me = useOrgsStore((s) => s.account);
  const [doing, setDoing] = useState<{ what: "remove" | "admin"; pubkey: string } | null>(null);
  const [removingBot, setRemovingBot] = useState<Member | null>(null);
  const [who, setWho] = useState("");
  const [invited, setInvited] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const run = async (work: () => Promise<unknown>, then?: () => void) => {
    setBusy(true);
    setProblem(null);
    try {
      await work();
      then?.();
    } catch (e) {
      setProblem(notSaved(e));
    } finally {
      setBusy(false);
    }
  };

  const members = org.members();
  // They're in the list now, so there's nothing left to say.
  if (invited && members.some((m) => m.pubkey === invited)) setInvited(null);
  const owner = org.membership().owner;
  // The organization's own key isn't a person. It's shown as a line of its own.
  const people = members
    .filter((m) => !m.computerOf && m.pubkey !== owner)
    .map((m) => ({
      pubkey: m.pubkey,
      ...roleIn(org, m.pubkey),
      computers: members
        .filter((c) => c.computerOf === m.pubkey && !c.bot)
        .map((c) => c.computerName),
      bots: members.filter((c) => c.computerOf === m.pubkey && c.bot),
    }))
    .sort((a, b) => ORDER.indexOf(a.role) - ORDER.indexOf(b.role));
  const manages = mayManage(org);
  const allRemovedBots = org.removedBots();
  const removedBots = manages ? allRemovedBots : [];
  const invitee = npubToHex(who);
  const already = !!invitee && members.some((m) => m.pubkey === invitee);
  const removed = !!invitee && org.roster.banned.has(invitee);
  const refused = removed && !manages;
  const back = () => {
    setDoing(null);
    setRemovingBot(null);
    setProblem(null);
  };

  if (removingBot) {
    const mine = removingBot.computerOf === me;
    return (
      <Dialog open onClose={busy ? undefined : back} fullWidth maxWidth="xs">
        <DialogTitle sx={{ fontSize: 18 }}>
          Remove{" "}
          {mine ? (
            "your bot"
          ) : (
            <>
              the bot of <AccountName account={{ pubkey: removingBot.computerOf! }} />
            </>
          )}
          ?
        </DialogTitle>
        <DialogContent>
          <Typography>
            {mine
              ? "It stops what it’s doing here. What it wrote stays, and you can add it again. It can read new things until an admin opens Karm, which then changes the organization’s keys."
              : "It stops, and can’t read or change anything new. What it wrote stays. They can’t add it again until an admin lets it back in."}
          </Typography>
          <Problem text={problem} />
        </DialogContent>
        <DialogActions>
          <Button color="inherit" disabled={busy} onClick={back}>
            Cancel
          </Button>
          <Button
            color="error"
            disabled={busy}
            onClick={() => void run(() => removeBot(org, removingBot), back)}
          >
            {busy ? "Removing…" : "Remove"}
          </Button>
        </DialogActions>
      </Dialog>
    );
  }

  if (doing?.what === "admin")
    return <MakeAdmin org={org} person={doing.pubkey} onClose={() => setDoing(null)} />;
  if (doing) {
    const leaving = doing.pubkey === me;
    return (
      <Dialog open onClose={busy ? undefined : back} fullWidth maxWidth="xs">
        <DialogTitle sx={{ fontSize: 18 }}>
          {leaving ? (
            `Leave ${org.name}?`
          ) : (
            <>
              Remove <AccountName account={{ pubkey: doing.pubkey }} /> from {org.name}?
            </>
          )}
        </DialogTitle>
        <DialogContent>
          <Typography>
            {leaving
              ? "You need a new invitation to come back. Your cards and comments stay."
              : "They and their computers can’t read or change anything new, in any of its projects. They keep what they’ve already seen. Their cards and comments stay."}
          </Typography>
          <Problem text={problem} />
        </DialogContent>
        <DialogActions>
          <Button color="inherit" disabled={busy} onClick={back}>
            Cancel
          </Button>
          <Button
            color="error"
            disabled={busy}
            onClick={() =>
              void run(
                () => (leaving ? leaveOrg(org) : removeMember(org, doing.pubkey)),
                leaving ? onClose : back,
              )
            }
          >
            {busy ? (leaving ? "Leaving…" : "Removing…") : leaving ? "Leave" : "Remove"}
          </Button>
        </DialogActions>
      </Dialog>
    );
  }

  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="sm">
      <DialogTitle sx={{ fontSize: 18 }}>People in {org.name}</DialogTitle>
      <DialogContent>
        <AccountsShown.Provider value={people.map((p) => ({ pubkey: p.pubkey }))}>
          {people.map((p) => (
            <Fragment key={p.pubkey}>
              <Box
                sx={{
                  display: "flex",
                  alignItems: "center",
                  gap: 1,
                  py: 1,
                  borderBottom: 1,
                  borderColor: "divider",
                }}
              >
                <Box sx={{ flex: 1, minWidth: 0 }}>
                  <Typography noWrap sx={{ fontWeight: 600 }}>
                    <AccountName account={{ pubkey: p.pubkey }} />
                    {p.pubkey === me && " (you)"}
                  </Typography>
                  <Typography noWrap sx={{ fontSize: 13, color: "text.secondary" }}>
                    {[ROLE[p.role], ...p.others, ...p.computers].join(" · ")}
                  </Typography>
                </Box>
                {/* Changing admins needs the organization's key; taking the role away isn't built. */}
                {manages && p.role === "member" && p.pubkey !== me && (
                  <Button
                    size="small"
                    color="inherit"
                    disabled={busy}
                    onClick={() => setDoing({ what: "admin", pubkey: p.pubkey })}
                  >
                    Make admin
                  </Button>
                )}
                {p.role === "member" && !p.others.length && (p.pubkey === me || manages) && (
                  <Button
                    size="small"
                    color="inherit"
                    disabled={busy}
                    onClick={() => setDoing({ what: "remove", pubkey: p.pubkey })}
                  >
                    {p.pubkey === me ? "Leave" : "Remove"}
                  </Button>
                )}
              </Box>
              {p.bots.map((b) => (
                <BotRow key={b.pubkey} bot={b} me={me}>
                  {(p.pubkey === me || manages) && (
                    <Button
                      size="small"
                      color="inherit"
                      disabled={busy}
                      onClick={() => setRemovingBot(b)}
                    >
                      Remove
                    </Button>
                  )}
                </BotRow>
              ))}
            </Fragment>
          ))}
          {removedBots.map((b) => (
            <BotRow key={b.pubkey} bot={b} me={me} removed>
              <Button
                size="small"
                color="inherit"
                disabled={busy}
                onClick={() => void run(() => letBotBack(org, b))}
              >
                Let back in
              </Button>
            </BotRow>
          ))}
        </AccountsShown.Provider>
        <AddComputer org={org} />
        <Box
          component="form"
          sx={{ display: "flex", flexWrap: "wrap", alignItems: "flex-start", gap: 1, mt: 2 }}
          onSubmit={(e) => {
            e.preventDefault();
            if (invitee && !already && !refused)
              void run(
                () => inviteTo(org, invitee),
                () => {
                  setInvited(invitee);
                  setWho("");
                },
              );
          }}
        >
          <TextField
            size="small"
            label="Invite by npub"
            placeholder="npub1…"
            value={who}
            onChange={(e) => {
              setWho(e.target.value);
              setInvited(null);
            }}
            error={!!who.trim() && (!invitee || already || refused)}
            helperText={
              !who.trim()
                ? "They see the invitation under Projects in Karm."
                : already
                  ? "They’re already in this organization."
                  : refused
                    ? "They were removed. An admin can let them back in."
                    : removed
                      ? "They were removed before. Inviting them lets them back in."
                      : invitee
                        ? formatNpub(invitee)
                        : "That isn’t an npub."
            }
            sx={{ flex: "1 1 220px" }}
          />
          <Button
            type="submit"
            variant="contained"
            disabled={!invitee || already || refused || busy}
          >
            {busy ? "Inviting…" : "Invite"}
          </Button>
        </Box>
        {invited && (
          <Typography role="status" sx={{ mt: 1, fontSize: 14 }}>
            Invited <AccountName account={{ pubkey: invited }} />. They’re listed here once they
            join.
          </Typography>
        )}
        <Typography sx={{ mt: 1.5, fontSize: 13, color: "text.secondary" }}>
          Everyone can see all projects, work on their cards and invite people. Admins can also add
          projects and remove members. Whoever has the organization key is an owner, and can make
          others admins. Bots can do what members can, except finish or delete cards, and only for
          their own person unless that person allows a request.
        </Typography>
        <Problem text={problem} />
      </DialogContent>
      <DialogActions>
        <Button color="inherit" onClick={onClose}>
          Close
        </Button>
      </DialogActions>
    </Dialog>
  );
}

/** Somebody's bot, and on which computer. Only people in the organization can know this. */
function BotRow({
  bot,
  me,
  removed,
  children,
}: {
  bot: Member;
  me: string | null;
  removed?: boolean;
  children?: ReactNode;
}) {
  return (
    <Box
      sx={{
        display: "flex",
        alignItems: "center",
        gap: 1,
        py: 0.75,
        pl: 2.5,
        borderBottom: 1,
        borderColor: "divider",
      }}
    >
      <Box sx={{ flex: 1, minWidth: 0 }}>
        <Typography noWrap sx={{ fontSize: 14.5 }}>
          {bot.computerOf === me ? (
            "Your bot"
          ) : (
            <>
              Bot of <AccountName account={{ pubkey: bot.computerOf! }} />
            </>
          )}
        </Typography>
        <Typography noWrap sx={{ fontSize: 13, color: "text.secondary" }}>
          {["Bot", bot.computerName, removed && "removed by an admin"].filter(Boolean).join(" · ")}
        </Typography>
      </Box>
      {children}
    </Box>
  );
}

/** Asks for the organization's key each time: it's used for this and then forgotten. */
function MakeAdmin({ org, person, onClose }: { org: Org; person: string; onClose: () => void }) {
  const [key, setKey] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const looksRight = /^\s*ncryptsec1/i.test(key);
  return (
    <Dialog open onClose={busy ? undefined : onClose} fullWidth maxWidth="xs">
      <form
        autoComplete="off"
        onSubmit={(e) => {
          e.preventDefault();
          setBusy(true);
          setProblem(null);
          // Opening the key keeps the page busy for a moment.
          void letPaint()
            .then(() => makeAdmin(org, person, key, passphrase))
            .then(onClose, (err) => {
              setProblem(notSaved(err));
              setBusy(false);
            });
        }}
      >
        <DialogTitle sx={{ fontSize: 18 }}>
          Make <AccountName account={{ pubkey: person }} /> an admin?
        </DialogTitle>
        <DialogContent sx={{ display: "grid", gap: 2 }}>
          <Typography sx={{ fontSize: 14 }}>
            They can add projects, and remove anyone who isn’t an admin. It can’t be taken back yet.
            Only an owner can do this, so it needs the organization key.
          </Typography>
          <TextField
            size="small"
            label="Organization key"
            placeholder="ncryptsec1…"
            value={key}
            onChange={(e) => setKey(e.target.value)}
            error={!!key.trim() && !looksRight}
            helperText={
              key.trim() && !looksRight ? "It starts with ncryptsec1." : "Karm doesn’t keep it."
            }
            autoFocus
          />
          <TextField
            size="small"
            type="password"
            label="Its passphrase"
            value={passphrase}
            onChange={(e) => setPassphrase(e.target.value)}
            autoComplete="off"
          />
          <Problem text={problem} />
        </DialogContent>
        <DialogActions>
          <Button color="inherit" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="contained" disabled={!looksRight || !passphrase || busy}>
            {busy ? "Working…" : "Make admin"}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
