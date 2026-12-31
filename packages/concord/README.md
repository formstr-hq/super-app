# @formstr/concord (prototype)

Organizations as [Concord](https://concordprotocol.org) communities, written from the spec at commit `fd5756a`
(21 Dec 2026). Not used by the app yet. `home-node/src/orgBoard.ts` puts Karm's cards on top.

- `derive.ts` keys and addresses, checked against the spec's test values
- `stream.ts` wrapping and opening events
- `roster.ts` who may do what
- `org.ts` creating, inviting, joining, roles, projects, removing people

**Computers are members of their own.** Anyone in the organization can invite their own computer, and it's sent new
keys like everybody else. Whose it is comes from the invitation it answered, which is its own word: good enough for
showing it and for removing it with its person, not for giving it rights.

**Cards** are under keys made from the project's channel key. Concord hands older channel keys to people who join
later, so they can read older cards too.

## Left out

It refuses these rather than doing them halfway:

- taking a role away, and removing someone who has one (needs Concord's Tenure, which keeps what they decided)
- private projects, and renewing keys while there are any

Missing without a refusal:

- carrying on if the app stops halfway through renewing keys
- invite links, the account's own list of organizations, live updates, dissolving
- deleted roles and channels aren't treated as final forever, only by their newest edition

`applesauce-concord` isn't used: its newest version (Aug 2026) is from before the separate key for admins and the
current roles. Armada's code is AGPL: it may check ours, but nothing is copied from it.
