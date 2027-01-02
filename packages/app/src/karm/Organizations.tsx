/** Organizations: choosing one, making one, joining one, and its projects. People are in OrgPeople.tsx. */
import type { Invitation, Org } from "@formstr/concord";
import {
  Box,
  Button,
  ButtonBase,
  Checkbox,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  FormControlLabel,
  ListItemIcon,
  ListItemText,
  Menu,
  MenuItem,
  TextField,
  Typography,
} from "@mui/material";
import { Building2, Check, ChevronDown, ChevronRight, Lock, Plus, User, Users } from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router-dom";

import { letPaint, MIN_PASSWORD } from "../components/CreateAccount";
import { PasswordAgain } from "../components/PasswordAgain";
import { RecoveryKey } from "../components/RecoveryKey";
import { useAuthStore } from "../stores";

import { AccountName } from "./accounts";
import { AddComputer } from "./AddComputer";
import { useAgentStore } from "./agentStore";
import { OrgChats, Unread } from "./chat/OrgChat";
import { OrgPeople } from "./OrgPeople";
import {
  addProjectTo,
  chooseOrg,
  createOrg,
  newOrgKey,
  declineOrg,
  joinOrg,
  loadOrgs,
  mayManage,
  orgIdOf,
  PERSONAL,
  useOrgs,
  useOrgsStore,
} from "./orgs";
import { message, notSaved, Problem, SearchField } from "./projectParts";
import { matches } from "./projects";
import { teamRelays } from "./sharing";

/** Which organization you're looking at. Personal is there for everyone, and comes first. */
export function OrgSwitcher() {
  const { orgs, chosen, invitations, removedFrom, loading, loaded, problem } = useOrgs();
  const openAuthModal = useAuthStore((s) => s.openAuthModal);
  const pubkey = useAuthStore((s) => s.pubkey);
  const locked = useAuthStore((s) => s.locked);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [creating, setCreating] = useState(false);
  const current = orgs.find((o) => o.id === chosen);
  const name = chosen === PERSONAL ? "Personal" : (current?.name ?? "Organization");
  const close = () => setAnchor(null);

  const row = (id: string, label: string) => (
    <MenuItem
      key={id}
      selected={id === chosen}
      onClick={() => {
        chooseOrg(id);
        close();
      }}
    >
      <ListItemIcon>{id === PERSONAL ? <User size={16} /> : <Building2 size={16} />}</ListItemIcon>
      <ListItemText slotProps={{ primary: { noWrap: true } }}>{label}</ListItemText>
      {id === chosen && <Check size={15} style={{ marginLeft: 12 }} />}
    </MenuItem>
  );

  return (
    <>
      <ButtonBase
        aria-label={`Organization: ${name}`}
        aria-haspopup="menu"
        aria-expanded={!!anchor}
        onClick={(e) => setAnchor(e.currentTarget)}
        sx={{
          display: "flex",
          maxWidth: "100%",
          gap: 1,
          px: 1.25,
          py: 0.75,
          mb: 2,
          border: 1,
          borderColor: "divider",
          borderRadius: 2,
          fontFamily: "inherit",
          "&:hover": { bgcolor: "action.hover" },
        }}
      >
        {chosen === PERSONAL ? <User size={16} /> : <Building2 size={16} />}
        <Typography noWrap sx={{ fontSize: 14, fontWeight: 600 }}>
          {name}
        </Typography>
        <ChevronDown size={15} />
      </ButtonBase>
      <Menu
        anchorEl={anchor}
        open={!!anchor}
        onClose={close}
        slotProps={{ paper: { sx: { minWidth: 240, maxWidth: 340 } } }}
      >
        {row(PERSONAL, "Personal")}
        {orgs.map((o) => row(o.id, o.name))}
        {loading && !loaded && (
          <MenuItem disabled>
            <ListItemText>Looking for your organizations…</ListItemText>
          </MenuItem>
        )}
        {locked && !loaded && (
          <MenuItem
            onClick={() => {
              close();
              if (pubkey) void loadOrgs(pubkey);
            }}
          >
            <ListItemIcon>
              <Lock size={16} />
            </ListItemIcon>
            <ListItemText>Unlock to see your organizations</ListItemText>
          </MenuItem>
        )}
        <Divider />
        <MenuItem
          onClick={() => {
            close();
            if (pubkey) setCreating(true);
            else openAuthModal("login");
          }}
        >
          <ListItemIcon>
            <Plus size={16} />
          </ListItemIcon>
          <ListItemText>New organization</ListItemText>
        </MenuItem>
      </Menu>
      {removedFrom.map((gone, i) => (
        <Note key={`${gone}${i}`} onClose={() => dismissRemoval(i)}>
          You’re no longer in {gone}. Somebody there removed you.
        </Note>
      ))}
      {problem && !loaded && (
        <Typography role="status" sx={{ mb: 1.5, fontSize: 13, color: "text.secondary" }}>
          Your organizations can’t be reached right now. Trying again.
        </Typography>
      )}
      {invitations.map((i) => (
        <OrgInvitation key={orgIdOf(i)} invitation={i} />
      ))}
      {creating && <NewOrg onClose={() => setCreating(false)} />}
    </>
  );
}

const dismissRemoval = (index: number) =>
  useOrgsStore.setState((s) => ({ removedFrom: s.removedFrom.filter((_, i) => i !== index) }));

function Note({ children, onClose }: { children: React.ReactNode; onClose: () => void }) {
  return (
    <Box role="status" sx={{ ...card, display: "flex", alignItems: "center", gap: 1 }}>
      <Typography sx={{ flex: 1, fontSize: 14 }}>{children}</Typography>
      <Button size="small" color="inherit" onClick={onClose}>
        OK
      </Button>
    </Box>
  );
}
const card = { p: 1.5, mb: 1.5, border: 1, borderColor: "divider", borderRadius: 2 } as const;

function OrgInvitation({ invitation }: { invitation: Invitation }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <Box sx={{ ...card, display: "flex", flexWrap: "wrap", alignItems: "center", gap: 1 }}>
      <Building2 size={18} />
      <Box sx={{ flex: "1 1 200px", minWidth: 0 }}>
        <Typography sx={{ fontWeight: 600, overflowWrap: "anywhere" }}>
          {invitation.bundle.name}
        </Typography>
        <Typography sx={{ fontSize: 13, color: "text.secondary" }}>
          <AccountName account={{ pubkey: invitation.from }} /> invited you to this organization.
          Joining gives nobody access to your computer.
        </Typography>
        <Problem text={problem} />
      </Box>
      <Box sx={{ display: "flex", gap: 1, ml: "auto" }}>
        <Button color="inherit" disabled={busy} onClick={() => declineOrg(invitation)}>
          Decline
        </Button>
        <Button
          variant="contained"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            setProblem(null);
            joinOrg(invitation).catch((e) => {
              setProblem(message(e));
              setBusy(false);
            });
          }}
        >
          {busy ? "Joining…" : "Join"}
        </Button>
      </Box>
    </Box>
  );
}

const keyFile = (name: string, key: string): [string, string] => [
  "karm-organization-key.txt",
  `Organization key of ${name}\n\n${key}\n\nTogether with its passphrase, this key owns the organization. Keep them in different places.\nTo share it with another owner, send the key one way and the passphrase another way.\n`,
];

/** Its name and passphrase, then the key that owns it. Only once that's saved is it made. */
function NewOrg({ onClose }: { onClose: () => void }) {
  const [name, setName] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [key, setKey] = useState<ReturnType<typeof newOrgKey> | null>(null);
  const [saved, setSaved] = useState(false);
  const fits = new TextEncoder().encode(name.trim()).length <= 64;
  const good = !!name.trim() && fits && passphrase.length >= MIN_PASSWORD && passphrase === again;

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setProblem(null);
    try {
      await work();
    } catch (e) {
      setProblem(notSaved(e));
    } finally {
      setBusy(false);
    }
  };
  const makeKey = () =>
    run(async () => {
      // Locking the key keeps the page busy for a moment.
      await letPaint();
      setKey(newOrgKey(passphrase));
    });

  if (key)
    return (
      <Dialog open fullWidth maxWidth="xs">
        <DialogTitle sx={{ fontSize: 18 }}>Save the organization key</DialogTitle>
        <DialogContent sx={{ display: "flex", flexDirection: "column", gap: 1.5 }}>
          <Typography sx={{ fontSize: 14 }}>
            This key will own {name.trim()}: you need it to make others admins. It only opens with
            your passphrase.
          </Typography>
          <RecoveryKey value={key.locked} file={keyFile(name.trim(), key.locked)} />
          <Typography sx={{ fontSize: 14 }}>
            Karm doesn’t keep it, and can’t show it again. To share ownership, send the key one way
            and the passphrase another way.
          </Typography>
          <FormControlLabel
            control={<Checkbox checked={saved} onChange={(e) => setSaved(e.target.checked)} />}
            label="I’ve saved the key and the passphrase"
          />
          <Problem text={problem} />
        </DialogContent>
        <DialogActions>
          <Button color="inherit" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="contained"
            disabled={!saved || busy}
            onClick={() =>
              void run(async () => {
                await createOrg(name.trim(), key.secret);
                onClose();
              })
            }
          >
            {busy ? "Creating…" : "Create organization"}
          </Button>
        </DialogActions>
      </Dialog>
    );

  return (
    <Dialog open onClose={busy ? undefined : onClose} fullWidth maxWidth="xs">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (good) void makeKey();
        }}
      >
        <DialogTitle sx={{ fontSize: 18 }}>New organization</DialogTitle>
        <DialogContent sx={{ display: "grid", gap: 2, pt: "8px !important" }}>
          <TextField
            size="small"
            label="Name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            error={!fits}
            helperText={fits ? "Only its members can see it." : "That’s too long."}
            autoFocus
          />
          <Typography sx={{ fontSize: 14 }}>
            The organization gets a key of its own. Whoever has it is an owner. Choose a passphrase
            to lock it with.
          </Typography>
          <TextField
            size="small"
            type="password"
            label="Passphrase"
            value={passphrase}
            onChange={(e) => setPassphrase(e.target.value)}
            autoComplete="new-password"
            helperText={`At least ${MIN_PASSWORD} characters. It can’t be reset.`}
          />
          <PasswordAgain password={passphrase} value={again} onChange={setAgain} />
          <Problem text={problem} />
        </DialogContent>
        <DialogActions>
          <Button color="inherit" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="contained" disabled={!good || busy}>
            {busy ? "One moment…" : "Continue"}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

/** An organization's projects. */
export function OrgProjects({ org }: { org: Org | undefined }) {
  // It changes in place; this says when.
  useOrgsStore((s) => s.version);
  const behind = useOrgsStore((s) => (org ? s.behind[org.id] : undefined));
  const problem = useOrgsStore((s) => s.problem);
  const account = useOrgsStore((s) => s.account);
  const locked = useAuthStore((s) => s.locked);
  const pubkey = useAuthStore((s) => s.pubkey);
  const navigate = useNavigate();
  const local = useAgentStore((s) => s.projects);
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(false);
  const [people, setPeople] = useState(false);

  if (!org?.ready) {
    const why = behind ?? problem;
    return (
      <Box sx={{ textAlign: "center", py: 6 }}>
        {locked ? (
          <Button variant="contained" onClick={() => pubkey && void loadOrgs(pubkey)}>
            Unlock to see it
          </Button>
        ) : why ? (
          <>
            <Problem text={why} />
            <Button
              onClick={() => {
                teamRelays.wake();
                if (account) void loadOrgs(account);
              }}
            >
              Try again
            </Button>
          </>
        ) : (
          <CircularProgress size={24} aria-label="Opening the organization" />
        )}
      </Box>
    );
  }

  // On this computer it has its docs and conversations too.
  const pageOf = (id: string) => {
    const here = local?.find(
      (p) =>
        p.shared?.org === org.id &&
        !p.shared.removed &&
        p.account?.pubkey === account &&
        p.shared.coordinate.endsWith(`:${id}`),
    );
    return here ? `/projects/${here.id}` : `/projects/org/${org.id}/${id}`;
  };
  const projects = org.projects().sort((a, b) => a.name.localeCompare(b.name));
  const shown = projects.filter((p) => matches(query.trim(), p.name, goalOf(p)));
  const manages = mayManage(org);
  const count = org.members().filter((m) => !m.computerOf && m.pubkey !== org.membership().owner);
  const newButton = (
    <Button
      variant="contained"
      startIcon={<Plus size={16} />}
      onClick={() => setCreating(true)}
      sx={{ flexShrink: 0 }}
    >
      New project
    </Button>
  );

  return (
    <>
      <Box sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 1, mb: 2.5 }}>
        <Typography component="h1" variant="h5" sx={{ fontWeight: 600, flex: 1 }}>
          Projects
        </Typography>
        <Button
          color="inherit"
          startIcon={<Users size={16} />}
          onClick={() => setPeople(true)}
          sx={{ flexShrink: 0 }}
        >
          People ({count.length})
        </Button>
        {manages && projects.length > 0 && newButton}
      </Box>
      {behind && (
        <Typography role="status" sx={{ mb: 1.5, fontSize: 13, color: "warning.main" }}>
          This may be out of date. {behind}
        </Typography>
      )}
      <OrgChats org={org} />
      <AddComputer org={org} boxed />
      {projects.length > 1 && (
        <SearchField label="Find a project" value={query} onChange={setQuery} />
      )}
      {projects.length === 0 ? (
        <Box sx={{ textAlign: "center", py: 6 }}>
          <Typography sx={{ fontWeight: 600, mb: 0.5 }}>No projects in {org.name} yet</Typography>
          <Typography color="text.secondary" sx={{ mb: 2.5, maxWidth: 380, mx: "auto" }}>
            {manages
              ? "Everyone in the organization can see its projects and work on their cards."
              : "An admin of the organization can add one."}
          </Typography>
          {manages && newButton}
        </Box>
      ) : shown.length === 0 ? (
        <Typography role="status" color="text.secondary">
          No project matches.
        </Typography>
      ) : (
        <Box sx={{ borderTop: 1, borderColor: "divider" }}>
          {shown.map((p) => (
            <ButtonBase
              key={p.id}
              onClick={() => navigate(pageOf(p.id))}
              sx={{
                display: "flex",
                width: "100%",
                textAlign: "left",
                gap: 1,
                px: 1,
                py: 1.5,
                borderBottom: 1,
                borderColor: "divider",
                "&:hover": { bgcolor: "action.hover" },
              }}
            >
              <Box sx={{ flex: 1, minWidth: 0 }}>
                <Typography noWrap sx={{ fontWeight: 600 }}>
                  {p.name}
                </Typography>
                {goalOf(p) && (
                  <Typography noWrap sx={{ fontSize: 14, color: "text.secondary" }}>
                    {goalOf(p)}
                  </Typography>
                )}
              </Box>
              <Unread room={`32301:${org.membership().owner}:${p.id}`} />
              <ChevronRight size={16} />
            </ButtonBase>
          ))}
        </Box>
      )}
      {creating && (
        <NewOrgProject
          org={org}
          onClose={() => setCreating(false)}
          onMade={(id) => navigate(`/projects/org/${org.id}/${id}`)}
        />
      )}
      {people && <OrgPeople org={org} onClose={() => setPeople(false)} />}
    </>
  );
}

const goalOf = (p: { custom?: Record<string, unknown> }): string => {
  const goal = (p.custom?.["karm/project"] as { goal?: unknown } | undefined)?.goal;
  return typeof goal === "string" ? goal : "";
};

function NewOrgProject({
  org,
  onClose,
  onMade,
}: {
  org: Org;
  onClose: () => void;
  onMade: (id: string) => void;
}) {
  const [name, setName] = useState("");
  const [goal, setGoal] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const fits = new TextEncoder().encode(name.trim()).length <= 64;
  return (
    <Dialog open onClose={busy ? undefined : onClose} fullWidth maxWidth="xs">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setBusy(true);
          setProblem(null);
          addProjectTo(org, name.trim(), goal.trim()).then(
            (p) => onMade(p.id),
            (err) => {
              setProblem(notSaved(err));
              setBusy(false);
            },
          );
        }}
      >
        <DialogTitle sx={{ fontSize: 18 }}>New project in {org.name}</DialogTitle>
        <DialogContent sx={{ display: "grid", gap: 2, pt: "8px !important" }}>
          <TextField
            label="Name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            error={!fits}
            helperText={fits ? undefined : "That’s too long."}
            autoFocus
            required
          />
          <TextField
            label="What does done look like? (optional)"
            value={goal}
            onChange={(e) => setGoal(e.target.value)}
            slotProps={{ htmlInput: { maxLength: 2000 } }}
            multiline
            maxRows={4}
          />
          <Typography sx={{ fontSize: 13, color: "text.secondary" }}>
            Everyone in {org.name} can see it and work on its cards.
          </Typography>
          <Problem text={problem} />
        </DialogContent>
        <DialogActions>
          <Button color="inherit" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="contained" disabled={!name.trim() || !fits || busy}>
            {busy ? "Creating…" : "Create project"}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
