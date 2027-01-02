# Karm: project context

_Read this first. It is the hand-off from the design and planning sessions (22 Dec 2026) and is meant
to be the "Context" page of the **Build Karm** project once Karm can hold pages. Keep it current:
when a decision changes, edit it here._

---

## 1. What Karm is

One app for serious work: **docs, sheets, boards, files and conversations, shared by you, your team
and your agents.** You describe the work in a sentence; your agent sets up the project, keeps it
current, and you review and decide. Built on the existing Formstr apps (Pages, Sheets, Kanban,
Calendar, Forms, Drive, Mail), which stay as the deep editors behind "Open in…".

**Name:** Karm (कर्म, "work, action"). It was called "Karma" during design; the founder renamed it
on 22 Dec so it reads as work rather than cosmic payback.

Design, prototype and pitch: `formstr/marketing/karma-people/` (`CONCEPT.md`, `prototype/index.html`,
`pitch/`), still under the old name. A different concept by another AI is in
`formstr/marketing/karma/`.
Don't mix them up and don't edit that folder.

### Product direction from the founder (Abhay). Treat these as requirements.

- Capture **all work**: solo, team and company. Not a social app; not retail.
- **Serious office work**, not a flashy pitch, but **welcoming for newcomers**.
- **The board is not the centre.** A project has docs, sheets, a board, files and its own
  conversation. Keep the social layer (project conversations, DMs, team channels, personal groups),
  just not as the sole purpose.
- **Office apps are the UI for artifacts made by agents and people.** Agents do most of the work:
  write research for me to read, draft budgets for me to review, move cards to track progress.
  I can edit anything but shouldn't need to.
- **Teammates and their agents** get the same boards, docs, sheets and access, in one share.
  My agent and theirs talk to each other in the open.
- **Don't replace the standalone apps**, at least initially. "Open in Pages/Sheets/Kanban" for depth.
- Big companies: same app, more policy (see `formstr/ENTERPRISE-FLOW.md`: invisible keys, managed
  recovery, admins can remove access but can't read keys).
- **Build Karm using Karm.** The founder wants to talk to the agent (Claude Code) from inside the
  app, and to ship a **desktop app** that includes everything the home node needs, released on
  GitHub.

## 2. Architecture decisions so far

- **Repo:** `formstr-hq/super-app`. Karm is the evolution of `packages/app`. Reuse its CI/deploy.
- **Agent protocol: ACP (Agent Client Protocol), unchanged.** We do not invent a Nostr ACP.
  Nostr is only a transport. Any ACP agent works: Claude Code via
  `@zed-industries/claude-agent-acp` (renamed from `claude-code-acp`), opencode (`opencode acp`),
  Gemini (`gemini --experimental-acp`).
- **Transport:** `packages/transport` (`@formstr/nostr-transport`). A reliable, encrypted, two-way
  byte stream between two npubs over relays: ephemeral kind 20050 (NIP-44), optional kind 21059
  gift wrap. It knows nothing about ACP. Details in `packages/transport/DESIGN.md`.
- **Home node:** `packages/home-node`. A daemon on the user's machine. It holds its own key,
  allowlists device npubs, runs **one ACP agent shared by all devices** (`hub.ts`, since 23 Dec;
  before that, one agent per connection), and has an admin page on localhost. It keeps code, credentials and the model on the machine.
- **Relay reliability:** public relays drop ephemeral events and rate-limit (on 22 Dec: damus 503,
  `relay.formstr.app` 429). Plan: **embed a tiny relay in the home node** (WebSocket; only kinds
  20050/21059; only the node and allowlisted devices; no storage; optional NIP-42). The app lists it
  first (`ws://localhost:<port>`) with `relay.formstr.app` as fallback. No transport changes.
- **Desktop app:** **Tauri 2** (Formstr already ships Pages with Tauri, see
  `nostr-docs/src-tauri`) with the home node as a **sidecar built with `bun build --compile`**.
  Verified 22 Dec: the Claude ACP adapter runs under bun (answered in 4.7s). The desktop app
  connects to its own home node on localhost, so no relay or HTTPS problems locally.
- **Files on disk (desktop mode):** mirror each project to a folder (e.g.
  `~/Karm/<project>/`): pages as `.md`, sheets as `.csv`, the board as markdown, plus
  `CONTEXT.md`. Any agent or editor can read the project without Formstr tools. Opt-in per project,
  because these are plaintext copies of encrypted data.
- **Agent acting on Karm objects:** pass the Formstr MCP server (`@formstr/mcp`, published from
  `common-packages`) in ACP `session/new` `mcpServers`, signing with the **agent's own key**
  (the project is shared with the agent's npub). Tools for this already exist in
  `common-packages/packages/agent/src/tools/{pages,sheets,kanban}.ts` (create/update pages,
  sheet cells/rows, kanban boards/cards, move/claim cards, share).
- **Approvals:** ACP `session/request_permission` becomes an approval card in the app. Claude's
  permission modes (`default`, `acceptEdits`, `plan`, `dontAsk`, `bypassPermissions`) map to
  Karm's "what may your agent do" settings.

## 3. State on 22 Dec 2026

Worktree `formstr/super-app-karm`, branch **`feat/karm`**, **draft PR
[#48](https://github.com/formstr-hq/super-app/pull/48)**. The founder merges it once the desktop
app ships the home node and a phone can connect to it. On the branch: the September ACP prototype
(`feat/acp-nostr-home-node`) merged onto main (with `packages/mcp` left deleted, as on main);
Claude Code as a home-node harness (`@zed-industries/claude-agent-acp`); a typed e2e script
(`E2E_RELAYS`, `E2E_DEBUG=1`); nostr-tools aligned on `^2.24.3` (signer 0.3.x needs it); CI and
Vercel build fixes; this file.

Verified:
| Check | Result |
|---|---|
| Transport unit tests | 19/19 |
| App ACP client tests | 2/2 |
| Claude Code over ACP, direct stdio (node and bun) | ✅ ~4.7s |
| App-equivalent client → Nostr → home node → Claude Code, **local relay** | ✅ 2/2; handshake 0.1s, session ~4s, prompt ~2.5s |
| Same over public relays | ❌ relays refused (503 / 429) |

Gotchas:

- Run the home node as the **tsup bundle**: `pnpm --filter @formstr/home-node build`, then
  `node dist/index.js <config.json>`. tsx fails because `@formstr/core` exports only the `import`
  condition.
- The config needs a non-empty `whitelist`. The e2e adds its own key via the admin API
  (`POST /api/whitelist`).
- Browser transport identity is a device-local key (`formstr:transport-nsec` in localStorage),
  **not** the login key; one event is signed per frame, so a NIP-07/46 signer would prompt
  endlessly. Whitelist the transport npub shown in Settings → Home node.
- HTTPS pages can't open `ws://` except to localhost; LAN/Yggdrasil needs `wss://`.
- `pkill -f <pattern>` from an agent shell can match the shell itself; kill by PID.

E2E recipe:

```sh
pnpm --filter @formstr/home-node build
PATH="$PWD/packages/home-node/node_modules/.bin:$PATH" node packages/home-node/dist/index.js /path/to/config.json &
cd packages/home-node && E2E_DEBUG=1 E2E_RELAYS=ws://127.0.0.1:7777 pnpm exec tsx e2e.mts <home-npub> 2
```

### Desktop and Android builds (added 22 Dec, late)

- **Desktop:** `packages/app/src-tauri` (Tauri 2, identifier `com.formstr.karm`). On launch it
  starts the bundled home node (`karm-home-node` sidecar) with its config at
  `<app data dir>/home-node.json`, and stops it on quit. `pnpm tauri dev` / `pnpm tauri build` from
  `packages/app`; `beforeBuildCommand` builds core, the web app and the sidecar.
- **Sidecar:** `pnpm --filter @formstr/home-node build:sidecar` (tsup, then
  `scripts/build-sidecar.mjs` → `bun build --compile` for the target in `TAURI_ENV_TARGET_TRIPLE`,
  named `binaries/karm-home-node-<rust triple>`; ~83 MB). Verified: runs and creates its config.
- **Home node first run:** a missing config is created (fresh key, default relays, empty
  allowlist, mode 600); an empty allowlist and "no agent installed" are no longer fatal.
- **Android:** Capacitor 9 in `packages/app` (`capacitor.config.ts`, `android/`).
- **CI:** `.github/workflows/build-apps.yml` builds Linux (deb/rpm/AppImage), Windows (msi/nsis),
  macOS Apple Silicon and Intel (dmg; Intel cross-compiled) and an Android debug APK. Triggers:
  push to main (everything, then a **GitHub pre-release** `karm-v<version>-build.<run>` with all
  files, only if every platform built); manual runs for any branch with a platforms choice; PR
  labels `build-apps` / `build-desktop` / `build-android` (the founder prefers label-triggered PR
  builds). macOS is signed ad hoc (no Apple account), Windows unsigned. Android needs Node 24 (Capacitor 9 CLI). All five builds verified on PR #48.
- **Vercel** builds with only `pnpm run build` in `packages/app`; core and the transport are built
  through TypeScript project references (`tsc -b`). Keep new workspace packages the app imports in
  those references. The repo is also connected to a second Vercel project in Abhay's personal
  account, reporting under the same status name.

Follow-ups:

- Bundle the **Claude ACP adapter** with the app. The sidecar only finds agents on PATH today
  (opencode was found, `claude-agent-acp` wasn't). Option: ship the adapter's JS and run it with the
  sidecar itself (`BUN_BE_BUN=1`).
- **Signing:** macOS notarisation (Apple developer account), Windows code signing, Android release
  keystore, then GitHub Releases on tag.
- Admin port 4577 is fixed; a second home node on the same machine will fail to start.

- **Linux AppImage:** it points programs to the libraries it carries (`LD_LIBRARY_PATH`, `PYTHONHOME`, `PATH`…), which
  broke `git` over https and Python for agents. The home node takes those out when it starts (`appImage.ts`).

### Phone + pairing (branch `feat/karm-phone`, 23 Dec)

Design first: `marketing/karma-people/prototype/phone.html` (pairing handoff, desktop + phone side
by side; phone app screens). The founder approved it before the build.

Built and verified:

- **Admin API locked down** (it used to accept any web page's POST): token on every `/api/*`
  call (generated on first run; the desktop app passes its own via `HOME_NODE_ADMIN_TOKEN`), Host
  check, JSON-only POSTs, CORS only for Karm's windows and localhost.
- **Home node's own relay** (`relay.ts`, port 4578, all interfaces): only tunnel kinds + pair
  requests, signature-checked, paired devices only, nothing stored.
- **Pairing** (`transport/src/pairing.ts` + `home-node/src/pairing.ts`): one-time 10-minute
  `karm://pair?n=&s=&r=` link (the QR code), encrypted request/result on kind 20052, three
  distinct pictures from the secret and both keys, confirmed on the computer. Admin routes
  `/api/pair/start|status|confirm`. Devices have names.
- **Claude Code ships with the desktop app**: the adapter compiled into `karm-claude` (it embeds
  Claude Code's CLI) and run via a `bun` shim that is the binary itself (`BUN_BE_BUN=1`); the home
  node extends PATH with the usual install dirs. Only a Claude login is needed.
- **App screens** (`packages/app/src/karm/`): `/pair` (phone), `/devices` (desktop), `/agent`
  (ACP chat: streamed replies, tool lines, Allow once / Always here / Deny cards, context meter +
  Start fresh, Stop). Phone app opens on `/agent` (or `/pair`), desktop on `/agent`.
- **Android**: camera permission, `karm://pair` deep links, ws:// to the LAN relay.
- **Local tests** (run before every push): `pnpm --filter @formstr/home-node test:local`
  (add `DESKTOP=1` for the compiled sidecars with a near-empty PATH), plus the browser flows in
  phone-size Chrome (pair → agent → permission → file written on the computer).

Robustness (found by running the real desktop app, 23 Dec): a refused relay connection crashed the
bundled node; now network errors are ignored, the desktop app restarts the node if it exits, agents
run in their own process group and die with the node (leftovers from a hard kill are stopped on the
next start), the node exits when the app goes away (`KARM_DESKTOP`), and the agent screen reconnects
by itself and offers "Send again" for a message lost in a drop. nos.lol is out of the defaults.
The work folder is set on the computer (Devices → Change, `POST /api/cwd`); sessions ask for ".".

Android verified 23 Dec on an emulator (Pixel 9 Pro, Android 15) with the CI-built APK: welcome →
`karm://pair` link → computer sees the device and its pictures → Connected → agent ready → message →
permission card → Allow once → file written on the computer. Not yet tested: scanning a real QR code
with a phone camera (the emulator can't show one). CI debug APKs are signed with a throwaway key per
runner, so an update won't install over the previous build until the `ANDROID_DEBUG_KEYSTORE_BASE64`
secret is set (key generated at `~/.config/karm/karm-debug.keystore` on the founder's machine).

Agent context (founder: "make it easy to manage, it might get out of hand"): one agent session
per conversation; the context meter suggests Start fresh at 60%; later, a "what the agent knows"
view of the pinned pages it starts from, and one session per project.

Wording (founder, 24 Dec): any device can connect, not only phones, so the screens say "device". On a computer,
`/pair` starts with pasting the link instead of the camera. Agents are shown with their computer ("Claude Code on
studio-pc"). The app still remembers one computer at a time (`homeNodeLink.ts`): pairing with another replaces it, and
the desktop app always goes back to its own.

Away from home: verified 23 Dec through `relay.formstr.app` only (pair 3.5s, tunnel 4.7s, Claude
answers ~18s; `NODE_RELAYS=… E2E_PHONE_RELAYS=… test:local`). It had rate-limited us on 22 Dec.
Known gaps: no in-app Claude sign-in yet
(uses Claude Code's existing login); unsigned builds; fixed ports 4577/4578.

### Conversations and handoff (branch `feat/karm-sessions`, 23 Dec)

The founder's bar after testing #49: **"I should be able to do more from Karm than in a regular
Claude Code session, not less, without the user feeling bogged down."** Also: make the connection
**transparent for experts** (LAN or relay, which relay) while staying simple for newcomers.

- **Shared agent (`packages/home-node/src/hub.ts`)**: one agent process for all devices; request
  ids rewritten per device; each device views one conversation; updates go to every device viewing
  it; prompts are echoed to the others as `user_message_chunk` (with `_meta.karm.from`); permission
  questions go to all viewers, first answer wins (`_karm/permission_resolved` to the rest), and wait
  for whoever opens the conversation if nobody is looking; `session/list` answers carry
  `_meta.karm` (busy, devices, waiting) and `_karm/live` notifications keep devices current; `.` as
  a folder = the work folder now; conversations nobody views are closed in the agent after 15 min
  (each costs a process). If the agent dies, devices are disconnected and reconnect. Tests:
  `pnpm --filter @formstr/home-node test` (fake agent).
- **App**: conversation list grouped by folder (`ConversationList.tsx`: includes Claude Code
  sessions started in a terminal; search; "+ new in this folder"; live labels), reopen the last
  conversation per device after reconnect (`karm:session` in localStorage; the agent replays
  history), model and mode pickers from ACP `configOptions` (`OptionPicker.tsx`, plain words for
  Claude's modes), slash-command hints from `available_commands_update`, markdown replies
  (`react-markdown`, no raw HTML), typing indicator, the agent's thinking folded under "Thought",
  cost next to the context meter.
- **Connection details** (`connectionStats.ts`, `ConnectionDetails.tsx`): the transport runtime
  records per relay whether it's connected, how fast it accepts sends, failures, and which relay
  delivered each message first (`RelayLinks` hooks). The status chip says "· direct" or
  "· via relay.formstr.app"; tap for every route and "Copy details" (JSON for bug reports).
- **Phone browser works without the app**: the QR is now a web link
  (`https://super-app-app.vercel.app/pair?n=…`, `VITE_KARM_WEB_URL`), which the app's scanner also
  reads; https pages drop `ws://` LAN relays they can't open (`usableRelays`) and go through the
  public ones.
- **Devices**: real Android model names (`navigator.userAgentData`; the user agent says "K" now,
  which made phones show as "Linux computer"); one "This computer" entry (an older desktop key is
  replaced); Rename; removing a device forgets its name.
- **Models come from your own Claude Code** when it's installed (`CLAUDE_CODE_EXECUTABLE` →
  `claude` on PATH; `KARM_CLAUDE=included` forces the bundled one). The bundled copy is only as new
  as `@zed-industries/claude-agent-acp`'s pinned agent SDK (0.2.83, March 2026: models up to
  Opus 4.6); the installed one updates itself (23 Dec: Opus 5.6, Fable 5.2, Sonnet 5.6,
  Haiku 5.5) and starts sessions faster (0.7s vs ~6s). Pinning SDK 0.3.x breaks the sidecar build
  (no `claude-agent-sdk/embed`; the CLI is now a per-platform native binary). Follow-up: bundle that
  native binary as its own sidecar so new installs without Claude Code get current models too.
- **Every installed agent, side by side** (hub runs several; each conversation belongs to one):
  "New conversation" asks which agent when there's more than one; the list merges every agent's
  conversations (labelled); each agent's own choices show as pickers (opencode: 100+ models with
  search, effort, build/plan); agents that send older ACP `models`/`modes` are handled too. Known
  agents (`harnesses.ts`): Claude Code, Codex (`codex-acp`), opencode, Gemini CLI, Goose, Qwen Code,
  Kimi, Auggie; those with a `probe` must mention ACP in `--help` (the founder's Goose 1.1.3
  predates it and is skipped). An agent that stops only ends its own conversations
  (`_karm/session_ended`; the app reopens once, restarting it); one that keeps dying right after
  starting is left alone for 5 min.
- **Your own agents and defaults**: `agents` in the home node config adds any ACP program (or
  replaces how a found one starts; same `id`), `defaultAgent` picks the default (also Devices →
  Agents → Make default, `POST /api/default-agent`), and `agentDefaults` holds per-agent choices
  applied to every new conversation via `session/set_config_option` before the device sees it. The
  app keeps them current: the model you last pick for an agent becomes its default (modes never
  carry over). The old dashboard `model` counts as opencode's model. Verified 23 Dec: opencode
  conversation opens on the founder's default (`ollama-cloud/deepseek-v4.1-flash:1214`) and
  answers in ~3 s.
- **Deleting conversations** (list → bin icon → confirm): `_karm/delete_session` to the hub, which
  refuses while the agent is working, tells every device viewing it ("This conversation was
  deleted"; they start a new one), closes it, then uses ACP `session/delete` when the agent has it
  (opencode) or moves Claude Code's transcript to `<app data>/deleted-conversations/<folder>/`
  (recoverable by moving it back to `~/.claude/projects/<folder>/`). Verified 23 Dec in the dev app
  (Claude and opencode; gone after reload).
- **Conversation tabs** (27 Dec): the Conversations screen has a closable tab strip under the header
  for open/ongoing conversations; the chat icon still opens the full list. Tabs are named from the
  conversation title (falling back to the first message / "New conversation"), keep their unsent
  drafts, focus an existing tab when reopened from the list, and closing only closes the view (the
  conversation stays in the list and keeps running; the last remaining tab has no close button).
  Stored per computer in `karm:tabs:<nodeNpub>` (migrates `karm:session`); switching computers swaps
  tab sets. The hub still lets a device view one conversation at a time: switching tabs calls
  `session/load` and replays, while background conversations keep working on the hub (`_karm/live`
  gives the working state; `session/list` updates titles). The hub broadcasts `_karm/turn_done` when
  a session's busy count reaches zero (and `_karm/session_ended` to every device, even those viewing
  another tab). The app uses that to mark background tabs with a blue "Response ready" dot (cleared
  when selected) and play a small synthesised Web Audio pop (`replySound.ts`). Follow-ups: true
  multi-subscription streaming for hidden tabs, detecting replies while Karm was closed from
  `updatedAt`, and an amber "needs you" tab marker.
- **Icon** (founder's choice, 23 Dec: "F5" in `marketing/karma-people/prototype/icons-2.html`): a K
  whose arms close on the left into the loop of क, with the form\* asterisk in red at the crossing.
  Master: `packages/app/src-tauri/app-icon.svg`; every size (desktop, Android adaptive, themed and
  splash, web) comes from `marketing/karma-people/assets/build-karm-icons.mjs` plus `tauri icon`.
- **Typing indicator** shows for as long as the agent is busy, also under text it has written
  (Claude Code goes quiet after a line while it thinks; opencode streams its thinking). The hub counts
  overlapping messages, because Claude's adapter ends the first one when it picks up the second.
- **Testing from inside Karm**: the founder now talks to the agent through Karm's dev build, so don't
  restart it without asking. Run a second home node with its own config and ports, and unset
  `KARM_DESKTOP` and `HOME_NODE_ADMIN_TOKEN`, which agents inherit (with the first set, it exits).
- **Gotcha, 23 Dec:** opencode's `session/new` hung forever on the founder's machine because all
  128 inotify instances were in use (it waits on a config-folder watcher). Not a Karm bug; fix is
  `sysctl fs.inotify.max_user_instances=1024`. The app now shows "Starting opencode…" and explains
  after 15 s. Karm's opencode default is `ollama-cloud/deepseek-v4.1-flash:1214` (founder's choice;
  their own opencode config defaults to a local 27B Qwen and is untouched).
- **Dev loop on the founder's machine**: `tauri dev` crashes (inotify instances exhausted, 121/128
  used by other apps). Instead: `CHOKIDAR_USEPOLLING=1 pnpm dev` in `packages/app`, sidecar build,
  then `cargo run` in `src-tauri`. The admin token of a running desktop node is in its process
  environment (`HOME_NODE_ADMIN_TOKEN`), not the config file.

Verified 23 Dec: hub unit tests (10), app tests, `test:local` with real Claude through the hub, and
in the real dev desktop app plus a phone-size browser: pair → laptop starts a conversation → phone
opens it from the list mid-turn (sees "Working…", typing indicator) → phone sends → laptop shows
"from Pixel 7 (browser)" and the answer live; model/mode pickers; details say "direct".
Note: Claude Code answers a message sent mid-turn in the same turn, so two prompts can get one
combined answer.

### Projects (branch `feat/karm-projects`, 23 Dec)

Founder's direction: **conversations and projects are separate.** A conversation starts on a whim; a
project is deliberate and user-defined. Karm never detects, suggests or fills projects. Design:
`marketing/karma-people/prototype/projects.html` (approved).

- **Store** (`home-node/src/projects.ts`): `projects.json` next to the home node config: name (the
  only required field), goal, status ("Where it stands"), folder, context file, kept conversations.
  Hub methods `_karm/projects/{list,save,delete,keep,unkeep,context,save_context}`; every change is
  sent to all devices as `_karm/projects`. They never reach an agent.
- **Context file** must be inside the project's folder (real path checked, so no symlinks out);
  saving is refused if the file changed since it was opened.
- **App**: Projects page and project page (`/projects`, `/projects/:id`), "Add to project" on a
  conversation (list and header), phone tabs Conversations | Projects. The "Agent" tab is now called
  Conversations.
- **"Work on this with an agent"** starts a conversation in the project's folder; the first message
  carries a hidden `<karm-project>` block (goal, status, which file to read first), filtered from the
  chat by `isBookkeeping`. The conversation is not added to the project unless someone adds it.
- An older home node just hides projects and says it needs updating.
- **Building Karm from Karm**: the stand-in `bun` (the `karm-claude` binary with `BUN_BE_BUN`) used to be
  first on every agent's PATH, so `build:sidecar` run through Karm compiled a binary that crashed at
  once. It's now added only for the bundled Claude Code. Always run a new sidecar once before restarting.

- **App-like pages must scroll inside themselves** (`AppShell` gives them the window's height). When it
  didn't, long conversations opened at the top and the header and Allow buttons scrolled away.

### Board and docs in projects (branch `feat/karm-board`, into #51, 23 Dec)

Founder: a project that's only a container isn't useful; it needs a board and docs. Design:
`marketing/karma-people/prototype/project-elements.html` (approved). **Sharing with teammates is a later
step**, so everything stays on the computer: no Formstr sign-in, no keys, works offline. Tabs on a
project: Overview | Board | Docs; the browser and phone see them through the home node.

- **Board** (`home-node/src/boards.ts`): one file per project, `boards/<project id>.json` beside
  `projects.json`. Columns To do / Doing / Review / Done. Cards have details, links (docs in the folder
  or web addresses, Formstr Pages included) and comments. Hub methods `_karm/board/*`; a change is
  announced as `_karm/board {projectId, cards: counts}` and whoever shows that board fetches it again.
- **Agents on cards** (`cardWork.ts`): "Give to an agent" makes the hub start a conversation in the
  project's folder with the card as its first message, with no device viewing it. The card is in Doing
  while the agent works and goes to Review when its turn ends, finished or with a question. "Ask for
  changes" goes to the same conversation, reopened if needed. **Only the person moves a card to
  Done.** Permission questions wait ("needs your OK" on the card) for whoever opens the conversation.
- **Reviews by another agent**: "Ask for a review" on a card in Doing or Review starts a new conversation
  (any agent on the computer) with the card, its comments and your instructions, such as "test it
  yourself" or "record a video". The card stays in Review ("being reviewed"); nothing else can start on
  it meanwhile, and the reviewer can't move or edit it. Its comments go along with the next "Ask for changes",
  or by themselves with "Send review to …". Recordings are saved on the computer, named in the comment,
  found by the home node, uploaded to Formstr Drive and streamed inline on every connected device (see "Review recordings" below).
- **Columns of your own** (`columns.ts` in the home node and the app, branch `feat/karm-columns`, 29 Dec):
  the four above are fixed ids the work depends on (give, review, accept), always there and in that
  order. People add others among them; only a column's place has a meaning: after Done = finished
  ("Wontfix"), so agents can't move cards there. On a shared board the columns are the board's own
  (owner and admins change them, signed in the app) and computers take them over. Cards in a column
  that's gone are read as To do. Karm versions before this show such cards as To do, or not at all.
- **Organizations: people sign for their agents** (1 Jan 2027). Computers are never members: they have no organization
  keys and not the person's. The app reads the board and hands over plain cards (`_karm/share/bring`,
  `app/src/karm/orgSync.ts`); the computer answers with what agents want to change (`home-node/src/orgCards.ts`). The app
  checks it (`orgRequests.ts`: only cards and comments), asks (`AskPanel.tsx`), and signs as the person. A yes is for
  exactly what was shown. Giving a card to an agent also allows changing where it stands. What the person changes
  themselves is signed in the app, so whatever the computer asks for is an agent's. `_karm/org/sync` is the computer
  asking a connected app to do this now; an organization's card only starts when that works. Admins' apps take out
  computers that were members before. Ordinary shared projects still give each computer a key of its own.
- **Bots in organizations** (1 Jan 2027, branch `feat/karm-org-bots`). A person can let their computer in as their bot,
  with a key of its own (`home-node/src/botsHere.ts`), shown as "Abhay's bot · laptop" to members only. It reads and
  writes cards itself, also with the app closed, and needs no yes per change. No Done, no deleting (the founder may
  open that up later). The entry above is what happens without a bot.
  - **Who it listens to** (`home-node/src/botRequests.ts`): only comments that mention it, signed by the writer's own key.
    Its person's start at once. Anyone else's wait for the person: "Allow once", "Allow for this card" or no
    (`BotAskPanel.tsx`). Nobody can be trusted for good. Assigning a card to a bot doesn't start it, because anyone's
    later edit looks the same as the assignment.
  - Each comment counts once. An edited one asks again, a deleted one is cancelled, unanswered ones end after 7 days,
    and the person's own ask first when older than a day. If the saved requests can't be read, nothing starts.
  - Work for somebody else runs without the person's Drive and MCP connections, in a conversation the person's own
    requests never go on in (`home-node/src/forOthers.ts`; if that can't be read, every earlier conversation counts as one). It may move the card of whoever asked or of the bot's person, nobody else's; a card that's
    nobody's becomes the asker's. The agent still works for the bot's person: only what they allowed is its task.
    That the card may be the asker's ends with the work: going on in that conversation later, or after a restart, is the
    person's own, and then the agent can't move the asker's card.
  - A project with changes that still wait for the person's yes stays with the app until they're answered, or the bot
    would send them unasked.
  - **Adding the computer** (`app/src/karm/AddComputer.tsx`, `letComputerIn`): Organization → People and the
    organization's projects page have "Add your computer to this organization". It adds the home node in use at
    that moment (`_karm/share/org-bot`, `_karm/share/org-bot-start`) even before the computer has a project there;
    its local projects in the organization switch to the bot when no changes wait. Another computer is added by
    switching to it first.
  - Cards only. Project chats come after PR #100.
- **Fewer signer requests** (1 Jan 2027, branch `fix/karm-org-signer-requests`). What the signer decrypted is
  remembered in memory for as long as that signer is in use (`once` in `app/src/karm/sharing.ts`). Removing somebody
  from an organization no longer signs their cards and comments again: projects list who was in them and until when
  (`concord/README.md`). Before that, an admin's app sends copies of what they signed, so saving a card again later
  doesn't take it off the board; only Karm with those copies built in reads them. What the signer refuses isn't asked
  again by itself for an hour; after a connection problem it's five minutes. Shared projects outside an organization,
  and moving one into an organization, still sign other people's work again.
- **Board tools** (`boardTools.ts`): an MCP server at `/mcp` on the admin port, passed in ACP
  `mcpServers` to conversations about a project. Each conversation has its own token, which opens one
  project's board and nothing else. No deleting, no Done. Permission questions for exactly these
  tools are answered by the hub. Agents without HTTP MCP still work on cards; Karm moves the card.
- **Conversations added to a project** ("Add to project") can use its board too, at once and until they're taken out
  (`boardFor`, looked up on every call). Agents read their tools only when they start, so every conversation has the
  board tools; without a project they answer that it has to be added to one.
- **Docs** (`docs.ts`): the markdown files in the project's folder, never outside it (real paths
  checked, symlinks skipped); saving is refused if the file changed meanwhile. A folderless project
  gets `~/Karm/<name>` with its first doc.
- **Not committed by mistake** (founder's request): in a git repository, new docs and agents' notes go
  in `.karm/`, which contains a `.gitignore` of `*`, so git skips it without touching the project's own
  `.gitignore`. Move a doc out of there to commit it.
- With no computer connected, the browser offers the desktop download next to "Connect".
- An older home node shows the project without board and docs and says why.
- Verified with real Claude Code and two browsers: give a card, permission answered on the phone, file
  written and linked, Review, changes asked and made, accepted.
- **Not built yet:** reviewing an agent's doc changes line by line (keep/undo), sheets, publishing a
  board as Formstr Kanban and docs as Pages (SDK `CardLink`s join cards to cards, not to docs, so doc
  links need `attachments` or a new field), one-click `AGENTS.md`, a "Needs you" tab.

### Optional sign-in (23 Dec)

Founder: sign-in is offered, never required. Karm's screens reuse `LoginDialog`
and `authStore`: Devices (computer) and Connect (phone) show the active account
menu, or a plain "Sign in". Conversations and projects keep working signed out
or locked; nothing starts a passphrase prompt until an operation actually needs
to sign. On Android the app includes `nostr-signer-capacitor-plugin` and passes
it to `@formstr/signer` on that platform only, so the login dialog can list
installed NIP-55 signer apps (Amber, …) and resume them silently from the cached
pubkey. Sign-out clears the account; secure-store custody, recovery files and
device sync remain the later architecture steps.

### Creating an account (branch `feat/karm-create-account`, 25 Dec)

- **Recovery key** = the nsec. It works alone, on any device. The **password** only locks the copy on this device
  (NIP-49), and can be replaced by signing in with the recovery key again.
- Sign-up is name (optional, public kind 0) and password, then the key, then typing its last 6 characters. The
  account is only stored after that check, so nobody ends up with an account they can't get back into.
- **Signing out** deletes this device's copy, so it says the recovery key is needed and offers to show it. The
  account menu shows it too, always behind the password.
- Nostr words appear only under "I already use Nostr". Older `ncryptsec` backups still work.
- **Known limits**: there's no way to change your name in Karm yet. "Save as a file" is only in the browser; the
  desktop and phone apps have Copy.

### Which signers are offered (branch `feat/karm-signer-methods`, 25 Dec)

- `packages/app/src/auth/signInMethods.ts` decides. **Android app**: installed NIP-55 signers (Amber, …) on the first
  screen, no browser extension. **Desktop app**: neither can work there. **Browser on a computer**: the extension.
  **Browser on a phone**: signer apps through the clipboard (Android), and an extension only if one is found.
- Remote signers (NIP-46) work everywhere. QR pairing uses the same three relays as Nail.

### Waiting for signer approval (2 Jan 2027)

- While a browser extension, remote signer (NIP-46) or signer app (NIP-55) is waiting for the person to approve a
  signing, encryption or decryption request, a persistent fixed bar at the top of the app says so and where to
  approve it (`SignerApprovalNotice.tsx`, `auth/signerApproval.ts`). It is mounted at the root next to
  `AuthDialogs` in a portal, survives scrolling, shows on `/pair`, and sits above dialogs and side drawers, while
  reserving its height in the page, dialogs and drawers so it never covers header controls, a phone card's
  Close/Delete buttons, or a drawer's top controls. The sticky header only adds that offset on window-scrolling
  pages (Devices, Settings); full-bleed pages scroll inside their own shell below the bar.
- It waits a second before showing, so quick auto-approved requests don't flash or shift the page. After 15 seconds
  it offers Hide (a newer request shows it again); only for remote signers does it also say the signer may be
  offline. It stays visible to screen readers and the Hide button is reachable by keyboard while a dialog is open.
  It also covers external sign-in prompts (extension, signer app, bunker link). Local keys show nothing.

### Updates (branch `feat/karm-updates`, 23 Dec)

Founder: the app finds, downloads and installs updates by itself; on by default, can be turned off
(Settings → General → Update automatically).

- **Who decides, who does**: `packages/app/src/karm/updates.ts` decides when (at launch, then every 4
  hours); `src-tauri/src/updates.rs` and Android's `KarmUpdaterPlugin.java` do the work. On the web there's
  nothing to update.
- **Desktop** restarts by itself only after 5 minutes without input in Karm, with nothing half-typed, and no agent
  working or waiting for an answer (`busy` in the home node's `/api/status`; if the node can't say, it waits).
  Otherwise a line at the top offers "Restart now". AppImage and macOS files are replaced as soon as they're
  downloaded, so quitting also finishes the update. `.deb`, `.rpm` and `.msi` ask for a password, so those only
  install when the person presses Update.
- **Turned off**, nothing is checked, downloaded or replaced by itself. "Check now" only looks; Update installs.
- **Android** installs 5 s after you leave the app. The first update asks (allow installs from Karm, confirm);
  after that Android 12+ doesn't. Google Play Protect may still ask about a build it hasn't seen.
- **Versions**: CI sets `major.minor.<run number>` (0.1.17), Android's version code is the run number. Release
  tags are `karm-v0.1.17`.
- **Feed**: small JSON files on the fixed release `karm-updates`, one per platform and installer
  (`scripts/update-feed.mjs`), so a platform that didn't build keeps its last version. A release now goes out with
  whatever built: it used to need every platform, and GitHub often had no macOS runner.
- **Only published builds update** (`KARM_UPDATES`, main only). `tauri dev` and branch builds never replace
  themselves.
- **Keys**: desktop updates are signed (`TAURI_SIGNING_PRIVATE_KEY`, from `~/.config/karm/karm-updater.key`;
  public half in `tauri.conf.json`); Android needs `ANDROID_DEBUG_KEYSTORE_BASE64`. Without these secrets builds
  still work but don't update. **Back both files up**: if one is lost, everyone has to reinstall by hand.
- Builds from before this can't update: install once more by hand. On Android, uninstall first (and pair again),
  because old APKs were signed with throwaway keys.

### Relay connections that recover (branch `feat/karm-relay-links`, 24 Dec)

Step 1 of the connection plan: the computer used to stop listening on a relay after one dropped connection.

- **`RelayLinks`** (`transport/src/relayLinks.ts`, rules in `transport/DESIGN.md` §11) replaces `NostrRuntime`
  for the transport, in the home node and the app. Core's `NostrRuntime` is unchanged.
- **Sleep and network changes**: `home-node/src/wake.ts` notices both and checks every relay at once.
- **Devices** says "Listening on …" only for relays that brought back the computer's own test message
  (`relayStatus` in `/api/status`), and says so when a wrong clock is the reason.
- **Default relays**: relay.formstr.app, relay.primal.net, relay.nostr.net. Configs that still had exactly
  an earlier default list are moved; edited ones aren't. Phones keep the relays from when they were
  paired (they share relay.formstr.app) until step 3.
- Pairing recovers from a lost answer: each resend is a new event.

### The phone reconnects at once (branch `feat/karm-instant-reconnect`, 24 Dec)

Step 2 of the connection plan. Android stops a background app's sockets, so the promise is fast recovery on
opening Karm, not a permanent connection. Session rules are in `transport/DESIGN.md` §6.

- **When to try** (`app/src/karm/comeback.ts`, `watchConnection` in `agentStore.ts`): opening Karm or a network change
  checks the connection and retries at once. Otherwise after 1, 2, 4, 8, then every 15 s, and never while Karm is out
  of sight. Gaps under 2 minutes keep the session, so nothing reloads.
- **Outbox** (`app/src/karm/outbox.ts`, localStorage): a message stays there until the computer confirms it, and shows
  "Waiting to send" meanwhile. It's sent with an id (`_meta.karm.messageId`); the hub gives each id to the agent once
  and answers `_karm/accepted`. Ids are kept in `accepted-messages.json` beside the config, so a restart doesn't
  forget them; never the text.
- **Asks before sending** a message older than 10 minutes, or one whose conversation is gone.
- **An older home node** has no ids (`_meta.karm.messageIds` missing from `initialize`): a message that may have arrived
  gets "Send again", as before.
- **What's wrong** (`app/src/karm/trouble.ts`): device offline, no relay, wrong clock, or the computer isn't answering.
  A removed device can't be told apart from a computer that's off, so the text says both.
- **Edits** to cards and docs stay in their box when saving fails. Saving a doc again with the same text succeeds even
  if the first try did arrive.
- **Tests**: `app/test/` runs the app's store against a real relay, transport and hub with a pretend agent.
- **Known limit**: with the relays fine but the computer suddenly gone, an open conversation takes up to 45 s to say so.

### Shared boards when relays are in trouble (branch `fix/karm-shared-boards`, 26 Dec)

A shared board opened with no cards: `relay.formstr.app` answered 429, the SDK took that for "nothing there",
and without the list of who's on the board every card signed by a computer looks like a stranger's.

- **`SharedRelays`** (`core/src/runtime`) does the networking for shared boards, in the app and the home node: one
  connection per relay, and a relay that refuses or stays silent is never taken for an empty one. It's skipped until it
  answers again.
- **Who's on a board** (kind 2307) is kept on `relay.formstr.app` and `relay.primal.net`, for new and existing boards:
  both are always read, and a change is saved once one has it. Every read gives each relay what it's missing. The
  other relays get copies too, read only while one of those two doesn't answer.
- `relay.formstr.app` drops messages when more than about 40 come at once, and only says "rate-limited". The connection
  stays, what wasn't answered is sent again, and the others are read meanwhile.
- `relay.formstr.app` and `relay.nostr.net` give kind 1059 only to its author, signed in (NIP-42). Chats sign in with
  their own keys (`signInAs`). Once signed in, others' events are left out without a word, so those aren't asked for.
  Members can't sign in for an organization's own details: those only come from `relay.primal.net`.
- `relay.formstr.app` refuses anything signed over an hour ago, so it can't be given older changes it missed. The other
  relays take them.
- The board itself names one relay (the SDK has room for one). Only that one can say there's nobody on the board.
- **Cached** in the account's local relay (`lib/localRelay/cache.ts`), so a board shows at once. That copy is never
  written from: its key may be one that people who were removed still have.
- **Saved** means one relay has it. The rest are sent on the side.
- **Details** (`RelayCopies`, on a shared project's page with or without a computer) asks every relay what it really has
  of the board, without the cache, and can send each one what it's missing (`SharedRelays.compare` and `resend`).
- **Relays** (`SHARED_BOARD_RELAYS`, in core): Formstr's, Primal's and relay.nostr.net. Not the Kanban SDK's list, which has
  relay.damus.io and nos.lol. The home node gives relays that are new to a board what was on it, once (`fill`).
- **Progress**: while a computer sends five changes or more, `shared.progress` counts them, at most once a second. Cards
  go before comments.

### Chat and Meet (branch `feat/karm-meet-chat`, 31 Dec)

- **Chat** (`karm/chat/`): every shared project has a group chat, on its Chat tab, and every organization has one for
  everyone in it. Nobody makes groups. New messages show in Overview, the project list and a toast.
  - **Whoever has the project's keys has its chat** (`rooms.ts`): nobody is added or invited to it. Computers aren't in it.
  - Messages are Concord's (`messages.ts`), with `packages/concord` for the format and the keys. In an **organization** a
    project is a Concord channel already, so its chat is that channel's messages, and other Concord apps can read them. The
    chat for everyone is its "general" channel.
  - A project shared **without an organization** has no Concord community. Its messages have the same format, under keys
    made from the board's own ("karm/chat"), so only Karm finds them.
  - **Someone taken off** can't read what's written after the keys were renewed. What they wrote before stays. Someone who
    joins an organization after that doesn't see it, as their app can't tell when it was written.
  - Whoever renews a shared board's keys here says so at an address made from the old one (`sayRenewed`), so the others look
    at once. If a computer does it, they notice within 5 minutes.
  - A project that **moved** into an organization starts a new chat. Whoever was on it before also sees the old messages
    there, as long as the old board exists.
  - 30 messages of each chat are read at the start, more when it's opened. They're only kept in memory. What you've read is
    kept per device.
  - No files yet, and editing in other apps isn't shown.
- **News from chats** (`chat/ChatNews.tsx`): through the same system notifications as the agent's `notify_user` tool
  (`karm/notifications.ts`), not through that tool: it's for agents, and needs a paired computer that is on.
  - A call rings in Karm for 30 seconds, with Join and Decline (`Ringing.tsx`), and as a notification when nobody is looking.
  - Settings turn off messages and calls separately; the bell in a chat mutes it. Kept per device (`alerts.ts`).
  - **Android while Karm is closed**: `KarmChatWorker` asks the relays about every 15 minutes, Android's minimum, as Formstr's
    mail, polls and calendar do. It has the chats' addresses, not their keys, so it says how many messages, not what they say.
    After someone is taken off the addresses change, and it says to open Karm.
  - "Stay connected in the background" is the existing foreground service: messages at once, and calls ring. On by itself only
    with a paired computer. Ringing a phone without it would need a push server.
  - Android's web view **freezes a page a minute after it's out of sight**, so that service alone wasn't enough, for agents'
    updates either. While it runs, the plugin tells the web view it's still showing (`handleOnStop`), and `realVisibility.ts`
    gives the page the truth.
  - Android tucks a call's banner away after about 5 seconds. It goes on ringing, with Join and Decline in the shade.
- **Meet** (`karm/meet/`): Formstr Meet's own protocol, so a Karm call and nostr-meet.vercel.app are the same room. The link
  shared is the standalone app's, which works without Karm. The call lives in `meetStore`, not the page, so it goes on
  while you use the rest of Karm (`CallBar`).
  - Signalling goes over relays; sound and picture directly between people. There's no TURN server, so some strict
    networks can't connect. Not taken over from the standalone app: captions, recording and reactions.
  - **Android 17** keeps an app from everyone on the same Wi-Fi until it's allowed (`ACCESS_LOCAL_NETWORK`), so joining asks.
  - Where the web view can't make calls (usually Linux's), the page offers the same meeting in a browser.
- **`keepListening`** instead of the pool's `enableReconnect`, which after a drop asks only for events dated after the last
  one, and so misses some.

## 4. Plan

1. **Talk to Claude from the app.** Embedded relay in the home node; the app's AI panel uses
   Claude Code via ACP; permission requests become approval cards. Commit the merge first.
2. **Desktop app.** Tauri 2 shell around `packages/app` + home-node sidecar (bun-compiled):
   first-run setup (detect/install agents, sign in to Claude, pick a folder, pair a phone by QR
   with the node's npub), autostart, files-on-disk mirror. GitHub Releases on tag (Linux
   AppImage/deb, macOS dmg, Windows msi). macOS notarisation needs an Apple developer account.
3. **Karm shell.** Inbox, My work, Agents, Projects, Conversations; project = docs + sheets +
   board + files + conversation, one share; "Open in…" the standalone apps.
4. **Build Karm in Karm.** A "Build Karm" project: this file as its Context page, the board
   seeded from the prototype, the agent moving cards and writing docs through the Formstr MCP
   tools under its own key.
5. **Agents in full.** Standing permissions, signed versions with author and approver,
   agent-to-agent access requests, multiple projects.

## 5. Open questions

- Which inline editing lives in Karm vs. "Open in…" for v1?
- Default agent host for newcomers: Formstr-hosted (easy) or home node (private)?
- Rate-limit policy for kinds 20050/21059 on `relay.formstr.app`.
- Name: Karm. Needs a trademark check before release.

### Pages tools for agents (branch `feat/karm-pages-tools`, 24 Dec)

A project can keep its docs on **Formstr Pages** (Edit project → "Where docs are kept"; `docs: "pages"` in
`projects.json`, unset = this computer). Its conversations then get `@formstr/mcp` as the MCP server
`karm-pages`: new, reopened, and started from a card or for a review.

- **No Node or npx:** the MCP is compiled into the home node's own binary, run as
  `karm-home-node pages-mcp <key file>` (`home-node/src/pagesTools.ts`). Its native keychain library is left
  out; only stored accounts need it.
- **Agent key** (`agentKey.ts`): `agent-key.json` beside the config, mode 600, made on first use. Never the
  account's key or the node's. An unreadable file is an error, not a reason to make a new key: that one
  couldn't update earlier pages.
- **The key goes by file path, not in the server's env:** Claude Code puts its MCP config on a command line,
  which `ps` shows to everyone on the computer.
- **`BUN_BE_BUN=0` in the server's env matters:** the included Claude Code passes on `BUN_BE_BUN=1`, which
  would turn our binary into plain Bun.
- **Not named `formstr`:** someone may have that server themselves, signed in to their own account.
- **Permissions:** `publish_page` and `read_page` go unasked in Claude Code. opencode allows all tools unless
  set to ask; then it asks about a piece of code, which Karm doesn't answer for the person.
- **Vendored build:** `home-node/vendor/` holds the MCP until npm has a version with `publish_page`.
- **Test:** `build:sidecar`, then `tsx e2e-pages.mts <agent id> [model]` in `packages/home-node`. It gives a
  real agent a card, publishes a small page to public relays and opens the link under another key.

### Several computers, found on sign-in (branch `feat/karm-multi-home-node`, 26 Dec)

- **Account directory** (`app/src/karm/homeNodeDirectory.ts`): each computer is a NIP-78 event (kind 30078,
  `d=karm:home-node:<random opaque slot>` — never its npub in the clear), self-encrypted with NIP-44 and
  signed by the account, kept on the main relays. It holds the node's npub, relays, name, work folder and
  agents. `homeNodeSync.ts` reads it when a signed-in account is unlocked, merges what it finds, publishes
  this desktop's own node when it changes, and connects. Relays still see the account's pubkey and update
  timing, and how many records the account has.
- **No QR for a signed-in device that has access** (`transport/src/pairing.ts`, `home-node/src/pairing.ts`,
  `app/src/karm/nodeAccess.ts`): the account signs a short-lived kind 27235 grant bound to the node and the
  device's transport key (`u=/api/device-access`, `action=add-device`); the device sends it encrypted to the
  node on kind 20052. The node allows the device when the signing account is in `owner`; no one at the computer
  confirms. Devices without an account on the computer still pair with the QR code. The grant is refused if
  the node has no owner accounts.
- **Signing in on this desktop adds its account** to the computer's own node automatically (signed request +
  local confirm, `desktopNode.ts: ensureOwnNodeHasAccount`), since the person is already at the computer.
  Removing the account under Devices remembers the removal (`ownerRemoval.ts`), so reopening Karm doesn't add
  it back; adding it by hand clears that mark. The Devices copy now says accounts on the list can connect
  their own devices without a QR code.
- **Several home nodes** (`settingsStore.ts`, `homeNodeLink.ts`): a list of computers with one active.
  Connection details lists them (Use / Forget); New conversation lists agents from all known computers
  ("Claude Code on steam-deck", "opencode on drogon"); switching remembers each computer's open conversation.
  The desktop app still starts and whitelists its own bundled node, but doesn't take over if another computer
  is selected. If the picked computer is asleep, switching falls back to the previous one (and New
  conversation tries another known computer, using its own work folder). A folder from the conversation on
  screen is only passed to the same computer, never to another one.
- **Forget and sign-out**: `homeNodeLink.ts` remembers forgotten computers so the account directory doesn't
  bring them back on reopen; forgetting the active one keeps the other computer's saved conversation
  (`disconnect({ keepSession: true })` before switching). Signing out disconnects the home-node device
  (`karm/signOut.ts`).
- **Publishing the directory**: `homeNodeDirectory.ts` publishes through `SharedRelays`, so `publishNodeRecord`
  only reports success when a relay really accepted it; failures retry online/every 15 s, and the published
  marker is keyed by account + node npub so a second account on the same desktop publishes too. Duplicate
  records for one computer keep the newest (`mergeAccountNodes`), and QR-pairing a known computer reuses its
  saved directory slot instead of adding another record.
- **Shared boards work on any connected computer** (`SharedProjectPage.tsx`, `sharing.ts`): viewing a shared
  board no longer creates anything on the computer. Giving a card or asking for a review on a connected
  computer links one local project to that board (`projects/link_shared`, atomic on the home node so two
  devices get one project), adds the computer to the board as the signed-in member (members can add their
  own computer, not only admins), and opens the local project. Agents, docs and AI Review then work from any
  computer, and TeamBoards keeps the local and shared boards in step. `addComputerToBoard` uses the SDK's
  runtime so the sharing tests replace it as intended, and the branch includes main's share-progress/relay
  changes (#70).

### Giving a card to an agent: computer, agent and model (branch `feat/karm-assign-card`, 27 Dec)

- **Dialog** (`AssignDialog.tsx`): which computer, agent and model. Agents only say which models they have when a
  conversation starts, so the home node remembers them (`agentModels.ts`, `agent-models.json`, `_karm/agents`). A model
  picked for a card doesn't become the agent's default, and a run never goes on with a different model.
- **Teammates' computers:** the app asks each computer on the shared board with an event signed by the person's account
  and encrypted to the computer's key on that project (`transport/src/runRequests.ts`, ephemeral kind 20053). It holds a
  project, card, agent and model, expires after 2 minutes and works once. The folder and tools are the computer's own.
- **Who may** (`home-node/src/runAccess.ts`, `run-access.json`): nobody, until allowed under Devices on the computer.
  Separate from the computer's accounts; an account there, or the project's owner, needs allowing too, also for your own
  second computer. `allow` is only in the admin API and only from the computer itself. Others get no answer at all.
- **Checks** (`teamRuns.ts`): allowed, signed, addressed to this computer, current, not used before, and on the project
  right now according to the relays. Checked again once the agent has started.
- **Withdrawing** cancels that person's runs. An agent that hasn't stopped after 5 seconds is closed, which also ends
  other conversations it had open.
- **On the card:** work is recorded as the computer's account; a note says who gave it to whose agent. The agent takes
  the words of whoever asked as its task and gets everyone else's quoted. Its questions go to the computer's owner.
- Agents no longer get `HOME_NODE_ADMIN_TOKEN` in their environment. There's no sandbox: an agent runs as you.

### Scheduled tasks (branch `feat/karm-scheduled-tasks`, 28 Dec)

- **Their own section, "Scheduled"** (`ScheduledPage.tsx`, `TaskDialog.tsx`), next to Conversations and Projects. The
  founder decided against doing this from the board: tasks aren't cards, and a run puts nothing on a board.
- **A task** has a name, instructions, times (hourly, daily, weekdays, weekly or cron), an agent and model, and maybe a
  project, whose folder and tools it then gets. It can be turned off, or started now.
- **Computer and agent** are chosen per task. Each computer keeps and runs its own tasks; the page connects to every
  known computer while it's open (`scheduled.ts: useTaskComputers`) and shows them together, without switching the device
  over. Changing a task's computer moves it. Opening a run elsewhere switches this device to that computer.
- **Each run is an ordinary conversation** the home node starts (`home-node/src/scheduled.ts`). The last 20 are listed
  with how they went. An agent that asks for permission waits, and the run says "Needs you"; the
  task doesn't run again until it's answered. Quitting Karm marks a run stopped, not failed. An agent that starts only
  after the 60 s limit has its empty conversation removed.
- **What it may do without asking** (`taskAccess.ts`) is chosen per task, and is nothing by default. "Change files in its
  folder" allows edits really inside the folder, but not hidden files (`.git/hooks`, `.bashrc`), since those run commands
  later; commands still ask. "Anything" allows everything. The hub answers the agent's questions, once each and only
  while that run works, so it's the same for every agent and doesn't carry over to a conversation continued by hand.
- **When** (`runDue`, checked every 20 s): Karm has to be running, and times are the computer's own; the page names its zone if its
  clock differs from the device's. Times missed while
  it was closed or asleep are made up for once. A time is skipped while the last run still works. At least 5 min apart.
- **Kept on the computer** in `scheduled.json`. Devices use `_karm/scheduled/{list,save,delete,run}` and hear
  `_karm/scheduled`, which says only what changed (`taskNews.ts`); the list is sent when asked for. Agents have no tool
  for it.

### Assigning cards to people (branch `feat/karm-card-members`, 29 Dec)

- **On a shared project a card can be assigned to one or more people** (`assignees.tsx`), on a computer or without one.
  It only says whose it is: nothing starts, and nobody gets access to a computer. Giving it to an agent is separate.
- **Kept as the SDK's own `assignees`** (`p` tags, encrypted with the rest of the card), so Kanban's format is unchanged and
  computers with an older Karm keep them. `sharedCards.ts` compares them like any other field. State saved before this
  has none, which counts as "nobody", so an update doesn't undo what others assigned meanwhile.
- **Requests say who to add or take off** (`_karm/board/assign`), not the whole list, so two people assigning at once
  on one computer don't undo each other. Between computers the last change to the list wins.
- **Only people on the project can be put on a card**; the home node checks too, asking the relays about someone it
  doesn't know yet. Anyone can be taken off, also after they left.
- **"Assigned to you"** is on the project's overview, and above the board on a device without a computer. "You" is the
  project's account on the computer, or the signed-in account without one. Done cards aren't listed.
- **"Check for changes"** on the board asks the relays now and listens anew. The home node also does so every minute.
- Agents see who a card is assigned to (`list_cards`, `get_card`) and can't change it.

### Formstr Drive for agents (branch `feat/karm-login-for-agents`, 29 Dec)

Agents can list, open and upload files in the person's encrypted Drive: `list_drive_files`, `download_drive_file` and
`upload_drive_file` in the `karm` MCP server, in every conversation of an agent that can use MCP over HTTP.

- **Karm asks, not the agent** (`home-node/src/driveTools.ts`). Nothing is listed, opened or sent before a yes, also in a
  scheduled task that may do "Anything". The question shows the real path, links followed. "Always here" is for one
  conversation and one kind of thing, and only covers ordinary files in its folder (as in `taskAccess.ts`) and the
  person's own server; anything else is asked about each time.
- **The login is the Karm app's**, on the device that said yes (`app/src/karm/driveLogin.ts`). The home node has no account
  key, so it asks that device: `_karm/drive/account` (shows sign-in or unlock if needed), `key` (opens the Drive Key
  event, after checking that's what it is) and `authorize` (one upload or fetch, written by the app). The app refuses for
  conversations not allowed there, so Karm has to be open on that device.
- **Not in the bundled `@formstr/mcp`:** the agent starts that process, so it could take the Drive Key from it. Here the
  Drive Key is in the home node's memory while one request runs, and in the app's while the account is unlocked.
- **Waiting:** an answer can take minutes, so the call is answered as a stream with a sign of life every 10 s. If the
  agent gives up anyway, the question stays for 10 minutes and its next identical call gets the answer.
- **Left out:** renaming, moving and deleting. Pages still use the agents' own key and can't reach the person's pages.
- **Limits:** 100 MB a file. What keeps an agent out is that Karm holds the login; a program the person signed in
  themselves (`npx @formstr/mcp login`) doesn't go through this.

### Review recordings (branch `feat/karm-review-videos`, 29 Dec)

- **Review videos, screenshots and sounds play inline from Formstr Drive.** The home node finds media files named in
  card comments that are inside the project's folder (absolute, `~/…`, `.karm/…`, relative, markdown links,
  backticked paths, spaces allowed) and labels them as media on `_karm/board/get`. Each recording has a **Save to
  Drive** button; once saved, it streams inline in the card dialog on every connected device.
- **No recording bytes cross the relays.** Saving asks the connected app for its Drive login (`_karm/drive/*`,
  one-time grant) and the home node uploads the encrypted recording straight from the computer to the chosen
  Blossom server over HTTPS using `@formstr/drive-sdk` (`home-node/src/driveFiles.ts`). Only the small Drive file
  metadata (`id`, `blobHash`, `chunkSize`, `servers`, key) is kept on the comment (`_karm/board/media/attach`).
- **Streaming is copied from formstr-drive.** `app/public/sw.js` plus `app/src/karm/mediaStream.ts` answer the
  media element's Range requests by decrypting just the requested slices with `@formstr/drive-sdk`; seeking a
  large video never downloads the whole file. Browsers without a service worker fall back to decrypting the file
  into a blob URL. The recording also appears on drive.formstr.app in a `/Karm/<project> [id]/<card> [id]`
  folder.
- **Blossom server choice** uses the Blossom picker (defaults, relay-discovered, custom server), remembered
  across uploads. Files go in a recognisable per-card folder (`/Karm/<project> [id]/<card> [id]`), and the
  dialog lets you rename the file in Drive if the name is already taken.
- **Works with the computer off and for everyone on a shared board.** Drive copies live on
  `card.recordings` (not on the comment) and travel as `karm-media` card tags with the file's key, path, kind,
  mime and size. Both the app's shared-board reader (`sharedBoard.ts`) and other members' home nodes
  (`sharedCards.ts`) read them back, so the player appears even without the computer. Local files match saved
  copies by path and mtime/size, so same-named files and re-recorded files don't show the wrong copy, and a
  Drive copy stays when its local file is deleted.
- **Idle service workers recover.** If Chrome stops the idle media service worker, a player error re-registers
  the same session id on the page after a short pause and reloads it at the same time/play state. The retry
  count resets only once playback has moved past the failed position, so a later failure falls back to a
  whole-file blob (briefly retrying a short network drop) instead of looping; if that still fails, the player
  shows **Try again** and resumes at the same position. A failed Range probe isn't cached, so a transient
  failure retries on the next open.
- **Safe paths.** Symlinks leading outside the project folder and files outside it are ignored/rejected; uploads
  are capped at 100 MB. Older home nodes still show the comment text as before.

### Connections: MCP servers for every agent (branch `feat/karm-connections`, 29 Dec)

- **Add an MCP server once, under Connections** (`ConnectionsPage.tsx`, `ConnectionDialog.tsx`), and every agent on that
  computer has it. `pastedConnection.ts` reads what its README says: a command, a web address, `claude mcp add …`, or
  JSON for Claude, VS Code or opencode. Karm then starts it once and shows its tools, or why it didn't work.
- **Karm holds it** (`home-node/src/connections.ts`, `connections.json`, mode 600). An agent only gets
  `karm-home-node connection <file> <id>`, which reads the rest there and passes messages on (`connectionPipe.ts`). So
  web servers also work in agents without MCP over HTTP, and tokens aren't on a command line (Claude Code puts its MCP
  settings on one). Devices are told which values are set, never what they are.
- **Ending one** stops the server and all it started (`npx` runs the real one two steps down). Agents kill the launcher
  about 400 ms after asking it to stop, so on a signal it doesn't wait for the server.
- **Trying one** uses only what's sure to be there in every agent (`surroundings`), and never the home node's admin token.
- **Keys in a command or web address** are shown on every device, unlike those under "Keys and settings". The dialog says so.
- **Not a sandbox:** a connection's program runs as the person, and so do agents, which could read the file.
- **Where:** in every conversation, or only those about chosen projects. Applies to new and reopened conversations.
- **Not for teammates' runs:** a conversation started for someone else never gets them, also when it's reopened.
- **Asking first** is up to the agent: Claude Code asks before using a tool, opencode doesn't unless set to.
- **Left out:** servers that need a sign-in page (OAuth), and connections shared between computers.
- **Test:** `build:sidecar`, then `tsx e2e-connections.mts <agent id> [model]` in `packages/home-node`.

### Conversation mode (branch `feat/karm-conversation-mode`, 30 Dec)

Talk with the agent and hear a short reply. The founder's terms: it can be turned off, and **everything ships in the
app, so nobody downloads anything**, even if that means only English.

- **One device does it all** (`app/src/karm/voice/`): Silero VAD hears you, Moonshine base writes it down, Kitten TTS 2
  speaks, in a worker with ONNX Runtime (WASM, one thread: app webviews can't have more). Sound never leaves the device.
  Chosen over the phone's own speech services, which differ per phone, may need a language download or send sound away.
- **The files** (about 110 MB, `public/voice`, not in git) come from `scripts/voice-files.mjs`, which runs before every build
  with fixed versions and checksums. All MIT or Apache-2.0; Kitten's own dictionary is used instead of espeak (GPL). In a
  browser they do have to be loaded, once, when you start.
- **The agent writes what's said** (`spokenReply.ts`): a hidden `<karm-voice>` block goes with each spoken message and asks for
  a summary between `<spoken>` tags, for hearing and not reading. Only that is read aloud, sentence by sentence as it
  arrives. Without it, the start of the answer is read.
- **Turns** (`voiceStore.ts`): what you say is written down in every short pause; 1.6 s of quiet sends it. Tap to interrupt or add something.
- **"Hey partner"** (`wakeWord.ts`, on by default, Settings → General) opens the conversation, like a tap; then you just talk.
  It closes on a pause or after a minute of quiet when it's your turn, with a falling sound. Closed, or while the agent works,
  others' talk is dropped and not shown. The agent is also told to ignore what clearly wasn't for it. Saying the name before
  every sentence was tried and disliked. It's matched in Moonshine's text, without a separate wake word model: "Karm" came out
  differently every time, "Jarvis" came out as "job is" for the founder, "partner" is right nearly every time, also in noise.
- **Interrupted**: "Partner, pause" in the middle of a sentence keeps what you'd said (`kept`), says so, and waits; "Hey partner, go
  on" adds the rest, "send it" sends it as it is, "forget it" drops it. With "Hey partner" on, only "stop listening" turns the
  microphone off. While you're being recorded it beeps: twice at the start, then softly every 6 seconds.
- **Interrupting by voice** (`interruption.ts`): while a reply is read out, words are written down early and it stops only for
  someone who's clearly talking: "Hey partner", "wait", or two real words it isn't saying itself. "Hmm", "yes" and its own echo
  don't count. If it wasn't for Karm, it reads on from the sentence it was at, and then only its name stops it. Permission
  questions and Karm's own short announcements can't be interrupted by voice.
- **Ending it in your own words**: the hidden block lets the agent end or pause the talking with `<conversation-end/>` or
  `<conversation-pause/>` at the very end of its reply. A tag and not a Karm tool, so it works with every agent, in conversations
  already open, and only on the device you're talking to. A few fixed phrases ("goodbye", "stop", "how's it going", "say that
  again") are handled by Karm itself, so they also work while the agent is busy or can't be reached.
- **Away from the screen** (`meanwhile.ts`, "Sounds while it works" in Settings): quiet typing, made in code, and a few words
  after 20 seconds, then ever less often; a sound when your message is sent and when it's your turn. The agent is asked for a
  sentence of real news during long work. Typing stops when the computer can't be reached, and after 10 seconds Karm says so.
- **Always listening** (`AlwaysListening.tsx`, off by default, Settings → General): no tap first, on any page. Between conversations
  it's on standby (`onStandby`): the models stay loaded, the message box is back, nothing on the screen is read out, and an ear in
  the header shows it. "Hey partner" talks to the conversation that was open last. After "stop listening" it stays off until a tap.
  In a browser it starts at the first click. Every device with it on answers, so two in one room both do.
- **With the screen off** (Android): `KarmListeningService`, a microphone foreground service with "Turn off" in its notification. It can
  only start while Karm is on the screen, and ends when Karm is swiped away. Tried on an emulator (Android 15), locked and in
  forced Doze. Battery use on a real phone isn't measured yet. iPhone: not built.
- **Quicker to its name**: while it only waits for "Hey partner", it also looks after 0.6 and 1 s of speech instead of only at the pause
  (`Eager` in `hearing.ts`), and its own few words while working don't make it deaf to its name anymore.
- **Typing while you talk**: the message box stays under the voice bar; the reply to what you type is read out too. Not while paused.
- **Permission by voice**: the question is read out and only a plain yes counts (within 15 seconds, or after "Hey partner"), for once. What can't be read out faithfully
  (long commands, pipes and other signs) has to be answered on the screen.
- **The microphone is let go** on pause, on End, when another conversation or page opens, and after 5 quiet minutes
  (30 while it waits for "Hey partner"; never with always listening on).
- **Linux**: WebKitGTK needs `enable-media-stream` (`lib.rs`) and GStreamer's plugins (in the AppImage, required by deb and rpm).
- **Phones** use the smaller voice (`pico`), which is twice as fast. The screen is kept on while talking.
- **Test**: `speech.test.ts` has the real models say sentences and listens to them.
- **Not built**: other languages.

### Standalone app screens removed (29 Dec)

- **Forms, Calendar, Kanban and Drive stand-ins are gone from Karm.** Their pages, components, stores,
  fill page and app-only helpers were deleted; people use the standalone Formstr apps for deep editing.
  Karm keeps Conversations, Projects, Scheduled, Connections, Devices and Settings. Old `/forms`, `/calendar`,
  `/kanban`, `/drive`, `/pages` and `/polls` links redirect to `/projects`.
- **Karm keeps only what it uses**: the shared board pieces (`BoardView`, assignees), the Drive/Blossom
  playback streaming for card recordings, and the services in `@formstr/agent` that it uses for them. The Blossom server preference moved to
  `app/src/karm/blossomServers.ts`.
- **Local relay warm-up** now keeps only the profile and deletion scopes; module routes, palette entries,
  full-bleed layout entries, header/sidebar tabs and the Forms layout/busy-time settings were removed.

### Writing messages (31 Dec)

- **Enter starts a new line** in a conversation; it never sends (founder's request). The button sends, or
  Ctrl+Enter (⌘+Enter on a Mac): `lib/sendKey.ts`.

### AI panel removed (31 Dec)

- **The star in the header and its chat panel are gone**, with their engine (`app/src/ai/` except `acp/`), and the settings
  "AI & Models" and "Saved prompts" that only it used. Agents are talked to under Conversations.
- **Settings → Home node** stays: it's the way to connect to a computer by hand.

### Files on your computer (branch `feat/karm-home-files`, 31 Dec)

- **"Files"** (`FilesPage.tsx`, `homeFiles.ts` in the app and the home node): look through a computer's files from your
  other devices and download one. Read only, one file at a time.
- **How a file travels:** names go through the tunnel, files never do, since each of its frames is also sent over the public
  relays. The computer makes a file ready under a random address, encrypted with a new key that goes through the tunnel.
  1. **Directly**, over HTTP from the home node's own port (`/files/<id>` on 4578). Any size, stays on your network.
  2. **By way of Blossom** if the device can't reach that. Asked about each time. Up to 100 MB, signed with a key made for that
     copy, and deleted when the device has it, or after about an hour (`file-copies.json` remembers them over a restart).
- **Not now: Tor, I2P, Yggdrasil or FIPS.** Any of them is just one more address in `addresses()` for the same download, so
  "Connection 4" can add Tor without changing this. None of them is needed at home or for files under 100 MB.
- **A web page on https** can't open the direct address, so it always goes by way of a server.
- **An address works once.** A second time, a file changed in between would be encrypted with the same key and nonces.
- **Looking without downloading** (`FileViewer.tsx`, `viewFile.ts`, branch `feat/karm-view-media`, 2 Jan): photos, videos and
  sounds open in Karm. The file is fetched in pieces of 1 MB (`/files/<id>/<n>`), only those that are played, in any order.
  Each piece sent has its own key, from a new salt, so it can be sent again safely. Ends on closing, or after an hour unused.
- **Playing in the desktop app** (`src-tauri/src/playing.rs`): there are no service workers on `tauri://`, and WebKitGTK's player
  only reads from http. So the app gives the player an address on 127.0.0.1 with a random id, and asks the window for each
  part. Gone when closed. WebKitGTK would read the whole file at once, so an answer stops 16 MB or 20 s ahead of what's
  played, whichever is more. `followPlayer` says where it's playing, and the place in the file is guessed from that; when the
  player runs out at the limit (not for lack of network), the guess is corrected and it gets 20 s more at the rate measured.
  WebKitGTK may also wait for the whole file to begin or go on, so `followPlayer` wakes it. Recordings on cards play this way too. `pnpm tauri dev` takes the same path as the built app.
- **Looking from afar** (branch `feat/karm-media-blossom`, 2 Jan): the same pieces by way of a Blossom server, any size of file.
  The app asks for up to 4 at a time and stays up to 6 ahead while playing; the computer signs one upload authorization with
  all their hashes, by a key made for that viewing. Each piece is deleted once it's fetched, all on closing, or within about
  an hour. Karm asks each time, unless "Don't ask again" is ticked for that computer (undone on the Files page).
  The desktop player then gets 1 MB at a time instead of 4 (`atOnce`), so it starts sooner. A file that changed stops, as it
  does directly.
- **In conversations** (`MessageMedia.tsx`, branch `feat/karm-media-in-chat`, 2 Jan): photos, videos and sounds an agent's message
  names are looked up on the computer (`_karm/files/find`, from the conversation's folder) when the message is on the screen.
  Those up to 2 MB are shown right there; bigger ones open with a tap. By way of a server only by itself after "Don't ask
  again". A project's `.karm` counts as shown for this, since agents keep screenshots there; `/tmp` doesn't.
- **Servers** (tried 2 Jan): nostr.download works, also with one signature for several pieces. blossom.primal.net refused
  encrypted files (415) and blossom.oxtr.dev keys it doesn't know (401), so downloads from afar fail there too.
- **Who:** paired devices only, like everything in the hub. Agents have no tool for it, and teammates allowed to run agents
  don't get it.
- **What's shown:** the home folder, work folder and projects' folders, without hidden files, usual names of keys and
  password files, macOS's `Library`, Windows' `AppData` and Karm's own data. Links are followed before checking. This
  prevents accidents; it isn't a wall, because a paired device can have an agent read anything.
- **Saving:** browsers do it themselves. The desktop (`saving.rs`) and Android (`KarmFilesPlugin.java`) apps write to
  Downloads piece by piece, and never over an existing file.

### Overview and finding projects (branch `feat/karm-overview`, 31 Dec)

- **Overview** (`/overview`, the first tab) gathers what needs you across projects: invitations, agents waiting for an
  answer, new replies, cards to review, cards assigned to you, sharing problems and scheduled tasks whose last run
  failed. What's being worked on is at the end. Each thing is listed once and opens where you deal with it.
- It only fetches boards that can have something for you: shared ones and ones with cards in Review (`useBoards`). If
  one can't be fetched, or invitations couldn't be checked (a locked account), it says so, and never "Nothing needs you".
- **New replies** are of any conversation on the computer, also from while Karm was closed (from the last 50 notifications the
  home node keeps). Tabs keep their own `unread`; other conversations are in `replied.ts`. It's per device: what you read
  on another one still shows, hence "Mark all as read".
- It covers the connected computer only. Karm still opens on Conversations.
- **Search** is on Projects (name, goal, status, folder; also shared ones) once there are two or more, and the search
  at the top (⌘K) finds projects by name.
- **The search at the top also finds** conversations by title, cards (title, description, links, comments) and what was said
  in Claude Code conversations. The computer looks (`_karm/search`, `home-node/src/search.ts`) and answers with at most 20
  of each and the words around them. Messages come from Claude Code's transcripts, kept in memory once read (387 MB took
  0.9 s, then 5 ms); tool steps and thinking aren't searched. **Not yet:** messages of other agents (only their titles),
  docs, and cards of shared projects that aren't on the computer.
