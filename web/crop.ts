// Which part of a page a picture shows.
import type { Box } from "../src/extract.ts";

/** Enough for the letters that reach out of their box, and too little to show the next line. */
const MARGIN = 2;

/** Letters reach a little above their box. */
const REACH = 0.1;

/**
 * The stretch of a page with `lines` and every line of text that lies within `context` of them.
 * `cover` are the parts of other lines that reach into it. They leave the lines that are shown alone.
 */
export function wholeLines(text: Box[], lines: Box[], context: number): { top: number; bottom: number; cover: Box[] } {
  const from = Math.min(...lines.map(({ y }) => y)) - context;
  const to = Math.max(...lines.map(({ y, h }) => y + h)) + context;
  const shown = new Set([...lines, ...text.filter(({ y, h }) => y >= from && y + h <= to)]);
  const top = Math.min(...[...shown].map(({ y }) => y)) - MARGIN;
  const bottom = Math.max(...[...shown].map(({ y, h }) => y + h)) + MARGIN;

  const between = (line: Box): Box => {
    const middle = line.y + line.h / 2;
    const near = [...shown].filter(({ x, w }) => x < line.x + line.w && x + w > line.x);
    const above = near.filter(({ y, h }) => y + h / 2 <= middle);
    const below = near.filter(({ y, h }) => y + h / 2 > middle);
    const start = Math.max(line.y - REACH * line.h, ...above.map(({ y, h }) => y + h));
    const end = Math.min(line.y + line.h, ...below.map(({ y }) => y));
    return { ...line, y: start, h: end - start };
  };
  const cover = text.filter((line) => !shown.has(line)).map(between)
    .filter(({ y, h }) => h > 0 && y < bottom && y + h > top);
  return { top, bottom, cover };
}
