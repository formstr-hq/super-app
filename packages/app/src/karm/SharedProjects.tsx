import { signerManager } from "@formstr/core";
import type { KanbanBoard } from "@formstr/kanban-team";
import { Box, Button, ButtonBase, CircularProgress, Typography } from "@mui/material";
import { ChevronRight } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";

import { useAuthStore } from "../stores";

import { useChatStore } from "./chat/chatStore";
import { Unread } from "./chat/OrgChat";
import { movedTo, useOrgsStore } from "./orgs";
import { isDesktopApp } from "./platform";
import { message, Problem, SearchField } from "./projectParts";
import { matches } from "./projects";
import { cachedSdk, coordinateOf, mySharedProjects, teamRelays } from "./sharing";

/**
 * The shared projects of the signed-in account: what this device already has
 * until the relays have answered, then what they have. Runs only when asked,
 * and never opens the unlock dialog by itself.
 */
export function useSharedProjects() {
  const pubkey = useAuthStore((s) => s.pubkey);
  const locked = useAuthStore((s) => s.locked);
  const [all, setBoards] = useState<KanbanBoard[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [missed, setMissed] = useState(false);

  // Only the latest look counts: the account can be switched during one.
  const latest = useRef(0);
  const look = useCallback(async () => {
    const mine = ++latest.current;
    setBusy(true);
    setProblem(null);
    try {
      // What this device already has, until the relays have answered.
      void mySharedProjects(cachedSdk).then(
        ({ boards: known }) =>
          mine === latest.current && known.length > 0 && setBoards((shown) => shown ?? known),
        () => {},
      );
      const found = await mySharedProjects();
      if (mine !== latest.current) return;
      setBoards(found.boards);
      setMissed(found.missed);
    } catch (e) {
      if (mine === latest.current) setProblem(message(e));
    } finally {
      if (mine === latest.current) setBusy(false);
    }
  }, []);

  useEffect(() => {
    setBoards(null);
    setBusy(false);
    // The unlock dialog mustn't open by itself.
    if (pubkey && !locked && signerManager.getSignerIfAvailable()) void look();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a counter, not an element
    return () => void latest.current++;
  }, [pubkey, locked, look]);

  const orgs = useOrgsStore((s) => s.orgs);
  const version = useOrgsStore((s) => s.version);
  // One that moved into an organization is shown there.
  const { boards, old } = useMemo(() => {
    const moved = (b: KanbanBoard) => !!b.team && !!movedTo(orgs, coordinateOf(b), b.team.firstKey);
    return {
      boards: all && all.filter((b) => !moved(b)),
      // Only its owner can still do something about what's left of it.
      old: (all ?? []).filter((b) => b.pubkey === pubkey && moved(b)),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- organizations change in place
  }, [all, orgs, version, pubkey]);

  const canLook = !!(pubkey && !locked && signerManager.getSignerIfAvailable());
  const pending = canLook && boards === null && !problem;
  /** There may be more than `boards`. */
  const incomplete = busy || pending || !!problem || missed || locked;
  return { boards, old, busy, problem, missed, locked, look, pending, incomplete };
}

/** What's left on the relays of shared projects that moved: whoever wasn't invited along still has it. */
export function OldBoards({ boards }: { boards: KanbanBoard[] }) {
  const navigate = useNavigate();
  if (!boards.length) return null;
  return (
    <Box sx={{ mt: 4 }}>
      <Typography sx={{ fontSize: 13, color: "text.secondary" }}>
        Old boards of projects you moved. People you didn’t invite along still have them:
      </Typography>
      {boards.map((b) => (
        <Button
          key={b.id}
          size="small"
          color="inherit"
          onClick={() => navigate(`/projects/shared/${b.id}`)}
        >
          {b.title}
        </Button>
      ))}
    </Box>
  );
}

/** The list of shared projects, for a page that also shows other things. */
export function SharedProjectsList({
  state,
  unpaired = false,
  exclude,
  query = "",
}: {
  state: ReturnType<typeof useSharedProjects>;
  unpaired?: boolean;
  /** Boards already shown as local projects on this computer. */
  exclude?: ReadonlySet<string>;
  /** Only the ones matching this search. */
  query?: string;
}) {
  const { boards, busy, problem, missed, locked, look, pending } = state;
  const navigate = useNavigate();
  const shown =
    boards?.filter(
      (b) => !exclude?.has(coordinateOf(b)) && matches(query.trim(), b.title, b.description),
    ) ?? null;

  return (
    <>
      {shown && shown.length > 0 && (
        <Box sx={{ borderTop: 1, borderColor: "divider" }}>
          {shown.map((b) => (
            <ButtonBase
              key={`${b.pubkey}:${b.id}`}
              onClick={() => navigate(`/projects/shared/${b.id}`)}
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
                  {b.title}
                </Typography>
                {b.description && (
                  <Typography noWrap sx={{ fontSize: 14, color: "text.secondary" }}>
                    {b.description}
                  </Typography>
                )}
              </Box>
              <Unread room={coordinateOf(b)} />
              <ChevronRight size={16} />
            </ButtonBase>
          ))}
        </Box>
      )}
      {shown?.length === 0 && !(query.trim() && busy) && (
        <Typography color="text.secondary">
          {query.trim() ? "Nothing matches." : "No shared projects found for this account."}
        </Typography>
      )}
      {!shown && (busy || pending) && (
        <CircularProgress size={22} aria-label="Looking for shared projects" />
      )}
      {shown && busy && (
        <Typography role="status" sx={{ mt: 1, fontSize: 13, color: "text.secondary" }}>
          Checking for changes…
        </Typography>
      )}
      {missed && !busy && !problem && (
        <Typography role="status" sx={{ mt: 1, fontSize: 14, color: "text.secondary" }}>
          Some projects can’t be reached right now, so there may be more.
        </Typography>
      )}
      <Problem text={problem} />
      {!busy && !pending && (
        <Button
          size={locked ? "medium" : "small"}
          variant={locked ? "contained" : "text"}
          color={locked ? "primary" : "inherit"}
          sx={{ mt: 1 }}
          onClick={() => {
            teamRelays.wake();
            void look();
            if (!locked) void useChatStore.getState().look();
          }}
        >
          {locked ? "Unlock to see them" : "Look again"}
        </Button>
      )}
      {unpaired && (
        <Box sx={{ mt: 4 }}>
          <Typography color="text.secondary" sx={{ fontSize: 14, mb: 1.5 }}>
            Projects you haven’t shared are only on your computer. Connect to it to see those and
            use your agent.
          </Typography>
          <Button
            variant="outlined"
            onClick={() => navigate(isDesktopApp() ? "/devices" : "/pair")}
          >
            Connect to my computer
          </Button>
        </Box>
      )}
    </>
  );
}

/** The account's shared projects, for a device that can't reach a computer. */
export function SharedProjects({ unpaired = false }: { unpaired?: boolean }) {
  const state = useSharedProjects();
  const [query, setQuery] = useState("");
  return (
    <>
      <Typography component="h1" variant="h5" sx={{ fontWeight: 600, mb: 2.5 }}>
        Shared projects
      </Typography>
      {(state.boards?.length ?? 0) > 1 && (
        <SearchField label="Find a project" value={query} onChange={setQuery} />
      )}
      <SharedProjectsList state={state} unpaired={unpaired} query={query} />
    </>
  );
}
