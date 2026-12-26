import { signerManager } from "@formstr/core";
import { Box, Button, CircularProgress, Typography } from "@mui/material";
import { ArrowLeft } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";

import { useAuthStore } from "../stores";

import { CardWritesContext, withCardMoved, type ColumnId } from "./boards";
import { KarmAccount } from "./KarmAccount";
import { KarmScreen } from "./KarmScreen";
import { ProjectBoard } from "./ProjectBoard";
import { ProjectCardDialog } from "./ProjectCardDialog";
import { message, Problem } from "./projectParts";
import { fetchShared, sharedWrites, type SharedBoard } from "./sharedBoard";
import { mySharedProject, teamSdk } from "./sharing";

const SOON_MS = 400;

/** The board as it is on the relays, read again whenever something on it changes. */
function useSharedProject(id: string) {
  const pubkey = useAuthStore((s) => s.pubkey);
  const locked = useAuthStore((s) => s.locked);
  const [opened, setOpened] = useState<SharedBoard | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  const again = useCallback(() => setTries((n) => n + 1), []);
  const reload = useRef<() => Promise<void>>(async () => {});

  useEffect(() => setOpened(null), [id, pubkey]);
  useEffect(() => {
    if (!pubkey) return;
    // The unlock dialog only opens when asked for.
    if (tries === 0 && (locked || !signerManager.getSignerIfAvailable())) return;
    let current = true;
    let watch: { unsub(): void } | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const soon = () => {
      clearTimeout(timer);
      timer = setTimeout(() => void load(), SOON_MS);
    };
    let watched = 0;
    let latest = 0;
    const load = async () => {
      const mine = ++latest;
      const stale = () => !current || mine !== latest;
      try {
        const board = await mySharedProject(id);
        if (stale()) return;
        // Who to listen to, and under which keys, comes from the board.
        // Only when that changes: a new watch repeats the last minute, which would load again.
        if (!watch || board.team!.lastChange !== watched) {
          watch?.unsub();
          watch = teamSdk.watchTeam(board, soon);
          watched = board.team!.lastChange;
        }
        const next = await fetchShared(board);
        if (stale()) return;
        setOpened(next);
        setProblem(null);
      } catch (e) {
        if (!stale()) setProblem(message(e));
      }
    };
    reload.current = load;
    void load();
    // Phones drop connections in the background, and miss what happened meanwhile.
    const back = () => document.visibilityState === "visible" && soon();
    document.addEventListener("visibilitychange", back);
    return () => {
      current = false;
      clearTimeout(timer);
      watch?.unsub();
      document.removeEventListener("visibilitychange", back);
    };
  }, [id, pubkey, locked, tries]);

  const writes = useMemo(
    () => opened && pubkey && sharedWrites(opened, pubkey, () => reload.current()),
    [opened, pubkey],
  );
  const move = async (cardId: string, column: ColumnId, index?: number) => {
    if (!writes || !opened) return;
    setOpened({ ...opened, cards: withCardMoved(opened.cards, cardId, column, index) });
    try {
      await writes.move(cardId, column, index);
    } catch (e) {
      setOpened(opened);
      setProblem(message(e));
    }
  };

  return { opened, writes, move, problem, again, pubkey, locked };
}

/** A shared project on a device that isn't connected to a computer: its board. */
export function SharedProjectPage() {
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const { opened, writes, move, problem, again, pubkey, locked } = useSharedProject(id);
  const card = opened?.cards.find((c) => c.id === params.get("card"));

  return (
    <KarmScreen wide>
      <Box sx={{ display: "flex", justifyContent: "space-between", mb: 1 }}>
        <Button
          size="small"
          color="inherit"
          startIcon={<ArrowLeft size={15} />}
          onClick={() => navigate("/projects")}
          sx={{ ml: -0.5 }}
        >
          Projects
        </Button>
        {!pubkey && <KarmAccount />}
      </Box>
      {!pubkey && <Typography color="text.secondary">Sign in to see this project.</Typography>}
      {opened && writes && (
        <CardWritesContext.Provider value={writes}>
          <Typography
            component="h1"
            variant="h5"
            sx={{ fontWeight: 600, overflowWrap: "anywhere" }}
          >
            {opened.board.title}
          </Typography>
          {opened.board.description && (
            <Typography sx={{ mt: 0.5, whiteSpace: "pre-wrap" }}>
              {opened.board.description}
            </Typography>
          )}
          <Typography role="note" sx={{ my: 1, fontSize: 14, color: "text.secondary" }}>
            Agents, docs and conversations are on your computer. Connect to it to use them.
          </Typography>
          <ProjectBoard
            projectId={id}
            cards={opened.cards}
            onMove={(cardId, column, index) => void move(cardId, column, index)}
            onOpen={(cardId) => setParams({ card: cardId })}
          />
          {card && (
            <ProjectCardDialog
              key={card.id}
              project={{ id }}
              card={card}
              onMove={(column) => move(card.id, column)}
              onOpenDoc={() => {}}
              onClose={() => setParams({})}
            />
          )}
        </CardWritesContext.Provider>
      )}
      <Problem text={problem} />
      {pubkey && !opened && !problem && !locked && (
        <CircularProgress size={22} aria-label="Opening the board" />
      )}
      {pubkey && (problem || (locked && !opened)) && (
        <Button size="small" sx={{ mt: 1 }} onClick={again}>
          {locked ? "Unlock to see it" : "Try again"}
        </Button>
      )}
    </KarmScreen>
  );
}
