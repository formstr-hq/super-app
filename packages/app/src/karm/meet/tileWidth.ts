/** Between pictures, in pixels. */
export const GAP = 12;
const RATIO = 16 / 10;

/** How wide each picture can be for all of them to fit, side by side or above each other. */
export function tileWidth(count: number, width: number, height: number): number {
  let best = 0;
  for (let columns = 1; columns <= count; columns++) {
    const rows = Math.ceil(count / columns);
    const across = (width - GAP * (columns - 1)) / columns;
    const down = ((height - GAP * (rows - 1)) / rows) * RATIO;
    best = Math.max(best, Math.min(across, down));
  }
  // Too small to see anyone: scroll instead.
  return Math.floor(Math.max(best, Math.min(width, 150)));
}
