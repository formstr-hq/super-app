import { signerManager } from "@formstr/core";
import type { KanbanBoard } from "@formstr/kanban-team";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useAuthStore } from "../stores";

import { withCardMoved, type CardWrites } from "./boards";
import type { Column } from "./columns";
import { message, notSaved } from "./projectParts";
import {
  fetchShared,
  readCards,
  sharedWrites,
  withChange,
  type Change,
  type SharedBoard,
} from "./sharedBoard";
import {
  cachedSdk,
  changeColumns,
  findSharedProject,
  NotOnProjectError,
  openSharedProject,
  teamRelays,
  teamSdk,
} from "./sharing";

/** Where a board comes from: shared by itself, or in an organization. */
export type BoardSource = (id: string) => {
  open(): Promise<KanbanBoard>;
  /** What this device already has, at once. */
  cached?(): Promise<SharedBoard>;
  watch(board: KanbanBoard, onChange: () => void): { unsub(): void };
  /** Changes when there's someone or something else to listen to. */
  watchedBy(board: KanbanBoard): unknown;
  changeColumns(known: KanbanBoard, wanted: Column[], before: Column[]): Promise<KanbanBoard>;
};

const sharedBoards: BoardSource = (id) => {
  let saved: ReturnType<typeof findSharedProject> | undefined;
  return {
    async open() {
      try {
        saved ??= findSharedProject(id);
        return await openSharedProject(await saved);
      } catch (e) {
        saved = undefined;
        throw e;
      }
    },
    async cached() {
      const board = await openSharedProject(await findSharedProject(id, cachedSdk), cachedSdk);
      return fetchShared(board, cachedSdk);
    },
    watch: (board, onChange) => teamSdk.watchTeam(board, onChange),
    watchedBy: (board) => board.team!.lastChange,
    changeColumns,
  };
};

const SOON_MS = 400;
const RETRY_MS = 15_000;

/**
 * A shared project's board without a computer: at once as this device last saw
 * it, then as it is on the relays, read again whenever something on it changes.
 */
export function useSharedProject(id: string, boards: BoardSource = sharedBoards) {
  const source = useMemo(() => boards(id), [boards, id]);
  const pubkey = useAuthStore((s) => s.pubkey);
  const locked = useAuthStore((s) => s.locked);
  const [opened, setOpened] = useState<SharedBoard | null>(null);
  /** What's shown is what the relays have, not only this device's copy. */
  const [current, setCurrent] = useState(false);
  const [saving, setSaving] = useState(0);
  const [problem, setProblem] = useState<string | null>(null);
  /** The card whose move is being saved. */
  const [moving, setMoving] = useState<string | null>(null);
  const [failedMove, setFailedMove] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  const again = useCallback(() => {
    teamRelays.wake();
    setTries((n) => n + 1);
  }, []);

  const [checking, setChecking] = useState(false);
  const [checkedAt, setCheckedAt] = useState<Date | null>(null);

  /** The board from the relays, for writing. */
  const live = useRef<SharedBoard | null>(null);
  const reload = useRef<() => Promise<void>>(async () => {});
  const loading = useRef<Promise<void> | null>(null);
  /** Listen for changes anew, in case that had quietly stopped. */
  const rewatch = useRef(false);
  /** Someone asked whether anything changed. */
  const check = useCallback(async () => {
    teamRelays.wake();
    rewatch.current = true;
    setChecking(true);
    try {
      await reload.current();
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    live.current = null;
    setOpened(null);
    setCurrent(false);
    setProblem(null);
    setFailedMove(null);
    setCheckedAt(null);
  }, [source, pubkey]);

  useEffect(() => {
    if (!pubkey) return;
    // The unlock dialog only opens when asked for.
    if (tries === 0 && (locked || !signerManager.getSignerIfAvailable())) return;
    let over = false;
    let watch: { unsub(): void } | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const soon = (ms = SOON_MS) => {
      clearTimeout(timer);
      timer = setTimeout(() => void load(), ms);
    };
    let watched: unknown;
    let latest = 0;
    const read = async () => {
      const mine = ++latest;
      const stale = () => over || mine !== latest;
      try {
        const board = await source.open();
        if (stale()) return;
        // Who to listen to, and under which keys, comes from the board.
        // Only when that changes: a new watch repeats the last minute, which would load again.
        if (!watch || rewatch.current || source.watchedBy(board) !== watched) {
          rewatch.current = false;
          watch?.unsub();
          watch = source.watch(board, () => soon());
          watched = source.watchedBy(board);
        }
        const next = await fetchShared(board);
        if (stale()) return;
        live.current = next;
        setOpened(next);
        setCurrent(true);
        setCheckedAt(new Date());
        setProblem(null);
      } catch (e) {
        if (stale()) return;
        setProblem(message(e));
        setCurrent(false);
        if (e instanceof NotOnProjectError) {
          live.current = null;
          setOpened(null);
        } else soon(RETRY_MS);
      }
    };
    const load = () => {
      const now = read().finally(() => {
        if (loading.current === now) loading.current = null;
      });
      return (loading.current = now);
    };
    reload.current = load;
    void load();

    // What this device already has, until the relays have answered.
    void (async () => {
      const copy = await source.cached?.();
      // An empty copy may only mean its cards never got here.
      if (!over && copy && copy.cards.length > 0) setOpened((shown) => shown ?? copy);
    })().catch(() => {
      /* never opened here before */
    });

    // Phones drop connections in the background, and miss what happened meanwhile.
    const back = () => {
      if (document.visibilityState !== "visible") return;
      teamRelays.wake();
      soon();
    };
    document.addEventListener("visibilitychange", back);
    window.addEventListener("online", back);
    return () => {
      over = true;
      clearTimeout(timer);
      watch?.unsub();
      document.removeEventListener("visibilitychange", back);
      window.removeEventListener("online", back);
    };
  }, [source, pubkey, locked, tries]);

  const writes = useMemo(() => {
    if (!pubkey) return null;
    const get = async () => {
      if (!live.current) await (loading.current ?? reload.current());
      if (!live.current)
        throw new Error("Not saved. The shared board can’t be reached right now. Try again.");
      return live.current;
    };
    const changed = (change: Change) => {
      if (!live.current) return;
      live.current = withChange(live.current, change);
      setOpened(live.current);
      // In case someone else changed something too. Nobody has to wait for it.
      void reload.current();
    };
    const all = sharedWrites(get, pubkey, changed);
    const counted =
      <A extends unknown[], R>(write: (...args: A) => Promise<R>) =>
      async (...args: A): Promise<R> => {
        setSaving((n) => n + 1);
        try {
          return await write(...args);
        } finally {
          setSaving((n) => n - 1);
        }
      };
    return {
      away: true,
      addCard: counted(all.addCard),
      updateCard: counted(all.updateCard),
      commentOnCard: counted(all.commentOnCard),
      linkToCard: counted(all.linkToCard),
      unlinkFromCard: counted(all.unlinkFromCard),
      deleteCard: counted(all.deleteCard),
      assignCard: counted(all.assignCard),
      move: counted(all.move),
      setColumns: counted(async (columns: Column[], before: Column[]) => {
        const next = await source.changeColumns((await get()).board, columns, before);
        if (!live.current) return;
        const { raw, comments } = live.current;
        live.current = { board: next, raw, comments, cards: readCards(next, raw, comments) };
        setOpened(live.current);
        void reload.current();
      }),
    } satisfies CardWrites & { move: unknown; setColumns: unknown };
  }, [pubkey, source]);

  /** Shown moved at once, and put back if it couldn't be saved. */
  const move = async (cardId: string, column: string, index?: number) => {
    if (!writes || !opened) return;
    setFailedMove(null);
    setMoving(cardId);
    setOpened({ ...opened, cards: withCardMoved(opened.cards, cardId, column, index) });
    try {
      await writes.move(cardId, column, index);
    } catch (e) {
      setOpened(live.current ?? opened);
      setFailedMove(notSaved(e));
      throw e;
    } finally {
      setMoving((now) => (now === cardId ? null : now));
    }
  };

  return {
    opened,
    writes,
    move,
    problem,
    failedMove,
    moving,
    current,
    saving: saving > 0,
    again,
    check,
    checking,
    checkedAt,
    pubkey,
    locked,
  };
}
