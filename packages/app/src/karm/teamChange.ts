import type { KanbanBoard } from "@formstr/kanban-team";

type Listener = (board: KanbanBoard, left: boolean) => void;
const listeners = new Set<Listener>();

/** Told at once when who's on a shared project is changed here, or you leave one. */
export const onTeamChange = (listener: Listener) => void listeners.add(listener);
export const teamChanged = (board: KanbanBoard, left = false) =>
  listeners.forEach((l) => l(board, left));
