// Which part of a page a picture shows.
import type { Box } from "../src/extract.ts";

/** Enough for the letters that reach out of their box, and too little to show the next line. */
const MARGIN = 2;

/** Letters reach a little above their box. */
const REACH = 0.1;

const middle = ({ y, h }: Box) => y + h / 2;
const holds = (box: Box, y: number) => y > box.y && y < box.y + box.h;
const sameLine = (a: Box, b: Box) => holds(a, middle(b)) && holds(b, middle(a));

/** The lines that the parts of a text form, such as words, a formula and its exponents. The widest part comes first. */
function linesOf(text: Box[]): Box[][] {
  const found: Box[][] = [];
  for (const part of [...text].sort((a, b) => b.w - a.w)) {
    const distance = ([main]: Box[]) => Math.abs(middle(main) - middle(part));
    const [line] = found.filter(([main]) => holds(main, middle(part))).sort((a, b) => distance(a) - distance(b));
    if (line) line.push(part);
    else found.push([part]);
  }
  return found;
}

/**
 * The stretch of a page with `marked` and every line of text that lies within `context` of it.
 * `cover` are the parts of other lines that reach into it. They leave the lines that are shown alone.
 */
export function wholeLines(text: Box[], marked: Box[], context: number): { top: number; bottom: number; cover: Box[] } {
  const from = Math.min(...marked.map(({ y }) => y)) - context;
  const to = Math.max(...marked.map(({ y, h }) => y + h)) + context;
  const near = linesOf(text).filter(([main]) =>
    (main.y >= from && main.y + main.h <= to) || marked.some((box) => sameLine(main, box)));
  const shown = new Set([...marked, ...near.flat()]);
  const top = Math.min(...[...shown].map(({ y }) => y)) - MARGIN;
  const bottom = Math.max(...[...shown].map(({ y, h }) => y + h)) + MARGIN;

  /** What a shown line leaves of another line, in pieces because a tall formula leaves less than the words next to it. */
  const rest = (line: Box): Box[] => {
    const y = line.y - REACH * line.h;
    const end = line.y + line.h;
    const inTheWay = [...shown].filter((box) => box.y < end && box.y + box.h > y);
    const edges = [line.x, line.x + line.w, ...inTheWay.flatMap(({ x, w }) => [x, x + w])]
      .filter((x) => x >= line.x && x <= line.x + line.w).sort((a, b) => a - b);
    return edges.slice(1).map((right, i) => {
      const x = edges[i];
      const beside = inTheWay.filter((box) => box.x < right && box.x + box.w > x);
      const above = beside.filter((box) => middle(box) <= middle(line)).map((box) => box.y + box.h);
      const below = beside.filter((box) => middle(box) > middle(line)).map((box) => box.y);
      const start = Math.max(y, ...above);
      return { x, y: start, w: right - x, h: Math.min(end, ...below) - start };
    });
  };
  const cover = text.filter((line) => !shown.has(line)).flatMap(rest)
    .filter(({ y, w, h }) => w > 0 && h > 0 && y < bottom && y + h > top);
  return { top, bottom, cover };
}
