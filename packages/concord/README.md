# @formstr/concord (prototype)

Organizations as [Concord](https://concordprotocol.org) communities, written from the spec at commit `fd5756a`
(21 Dec 2026). The app uses it (`app/src/karm/orgs.ts`), and so do computers, for agents
(`home-node/src/orgsHere.ts`).

- `derive.ts` keys and addresses, checked against the spec's test values
- `stream.ts` wrapping and opening events
- `roster.ts` who may do what
- `list.ts` the organizations an account is in, on all its devices
- `board.ts` a project's board: Karm's cards on top
- `org.ts` creating, inviting, joining, roles, projects, removing people

**Computers are members of their own.** Anyone in the organization can invite their own computer, and it's sent new
keys like everybody else. It counts as somebody's only when both say so, and it leaves or is removed with them. The
person's word is a rumor of ours in the guestbook (kind 78), and the list of members carries it in a tag of ours
(`karm-computers`); other Concord apps skip both.

**Agents work for one person, who answers for them.** Karm assigns a card that's nobody's to that person before their
agent starts on it. An agent can work on somebody else's card, but can't move it (`home-node/src/cardWork.ts`). That's Karm's rule, not Concord's: anyone's
changed app could ignore it, under their own name. It goes for boards shared without an organization too.

**Renewing the keys** can stop anywhere and be done again. Who was sent the new keys is who's a member, so a missing
list of members never removes anyone. When two admins do it at once, everyone moves to the lower key and whoever lost
does their removal again on top of it, the next time their app looks. Pass `save` to `Org.open` and keep what it
gives you: that's what lets a stopped removal go on after a restart.

**People who were removed or left** keep their work on the board, and nobody signs it again. Renewing the keys already
changes every project, to add the earlier key; the same change says who had that key and wasn't sent the new one, when,
and which keys came next (`karm/former`). What they signed up to then counts, nothing later does, and they aren't on
the project any more. `readBoard` reads a board that way. They still have the earlier keys, so they can write something
with an earlier date, under their own name. Karm versions before this don't show their work.

Relays keep only the newest version of a card, so if their app saved one again later, the one that counts would be
gone. `keepWork` in `board.ts` has an organization first send copies of everything they signed (kind 2308, ours),
encrypted to the board and each under a key of its own. That takes no signatures, and nobody can replace or delete a
copy. One card or comment of more than about 45 KB isn't copied.

**Once they're let back in**, what they saved while they were out still doesn't count: they only had the earlier keys
then. What they write from then on does. To change a card, use what `withoutLate` gives, or a late version could come
along. Something they deleted while they were out is gone once they're back: a deletion doesn't say which keys they had.

**Bots** are computers with a clear role (1 Jan 2027). A member brings their own in (`inviteBot`), one key per person
per computer. It counts only when both say so: the bot's join (`karm-bot:` label) and a note from its person in the
guestbook. Both are encrypted for the organization, so nobody outside learns that the bot exists or whose it is.
It can't be given a role, invite anyone or bring in bots. This package refuses that, also for a bot that's out but still has the keys; like Karm's other rules, a
changed app with the bot's own key could still send invitations. It goes with its person, and
its person can withdraw it; either way it loses access once an admin's app renews the keys. A bot an admin removed
only comes back, also under another key, when an admin lets it.

Karm versions before bots take them for plain members and drop the note when they renew the keys. So bots and their
people say it again under the new keys, and a bot whose person is gone says it left, which older versions act on too.

**Cards** are under keys made from the project's channel key. Concord hands older channel keys to people who join
later, so they can read older cards too.

## Left out

It refuses these rather than doing them halfway:

- taking a role away, and removing someone who has one (needs Concord's Tenure, which keeps what they decided)
- private projects, and renewing keys while there are any

Missing without a refusal:

- when two admins renew the keys at once, what others write under the losing keys before they notice can't be read
  afterwards. Somebody removed by the losing admin can read until that admin's app looks again
- the account's list is kept on Karm's relays only, not the account's own, so other Concord apps may not find it
- somebody removed who was on the losing side sees nothing new, but isn't told
- after somebody leaves, an admin's app has to call `shutOutLeavers`; until then they can read. The app
  does it a few seconds after an admin has it open, and waits an hour before trying again if the signer
  refuses, or five minutes if something else went wrong
- a project only remembers the last 128 people who were in it, and as many earlier keys
- a computer stays a member after its last project here is taken off it, until its person leaves or is removed
- invite links, dissolving
- deleted roles and channels aren't treated as final forever, only by their newest edition

`applesauce-concord` isn't used: its newest version (Aug 2026) is from before the separate key for admins and the
current roles. Armada's code is AGPL: it may check ours, but nothing is copied from it.
