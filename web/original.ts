// The original page as an SVG in PDF points: the rendered page image, a wash
// over everything except the card's lines, and a tint on those lines.
import type { PaperView, Place } from "../src/model.ts";
import type { Box } from "../src/extract.ts";
import { wholeLines } from "./crop.ts";
import { h, onClickWhere } from "./dom.ts";
import { closeButton } from "./header.ts";

/** How far above and below the card's lines an excerpt shows other lines, in points. */
const CONTEXT = 30;
const SIDE = 10;

type Span = { left: number; right: number };

/** Horizontal extent of the text column(s) that a place is in. */
export function columnOf(paper: PaperView, place: Place): Span {
  const boxes = paper.cards.flatMap((card) => card.places.flatMap((p) => p.boxes));
  const middle = paper.pages[place.page - 1].w / 2;
  const straddles = (box: Box) => box.x < middle - 5 && box.x + box.w > middle + 5;
  // In a two-column paper almost nothing crosses the middle of the page.
  const twoColumns = boxes.filter(straddles).length < boxes.length * 0.08;
  const sameSide = (box: Box) =>
    !twoColumns || place.boxes.some((own) => own.x + own.w / 2 < middle === box.x + box.w / 2 < middle);
  const column = boxes.filter(sameSide);
  return {
    left: Math.min(...column.map((box) => box.x)) - SIDE,
    right: Math.max(...column.map((box) => box.x + box.w)) + SIDE,
  };
}

// Fragments of one line become one rectangle, so no slivers stay washed out.
function lines(boxes: Box[]): Box[] {
  const merged: Box[] = [];
  for (const box of [...boxes].sort((a, b) => a.y - b.y || a.x - b.x)) {
    const line = merged.find((other) => {
      const overlap = Math.min(other.y + other.h, box.y + box.h) - Math.max(other.y, box.y);
      const gap = Math.max(other.x, box.x) - Math.min(other.x + other.w, box.x + box.w);
      return overlap > Math.min(other.h, box.h) / 2 && gap < 14;
    });
    if (!line) {
      merged.push({ ...box });
      continue;
    }
    const right = Math.max(line.x + line.w, box.x + box.w);
    const bottom = Math.max(line.y + line.h, box.y + box.h);
    line.x = Math.min(line.x, box.x);
    line.y = Math.min(line.y, box.y);
    line.w = right - line.x;
    line.h = bottom - line.y;
  }
  return merged.map((box) => ({ x: box.x - 1.5, y: box.y - 1.5, w: box.w + 3, h: box.h + 3 }));
}

const SVG = "http://www.w3.org/2000/svg";
let masks = 0;

function node(tag: string, attributes: Record<string, string | number>, ...children: Element[]): SVGElement {
  const element = document.createElementNS(SVG, tag);
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, String(value));
  element.append(...children);
  return element;
}

const rect = (box: Box, attributes: Record<string, string | number>) =>
  node("rect", { x: box.x, y: box.y, width: box.w, height: box.h, ...attributes });

export function original(paper: PaperView, place: Place, view: "crop" | "page", context = CONTEXT): SVGElement {
  const size = paper.pages[place.page - 1];
  const page: Box = { x: 0, y: 0, w: size.w, h: size.h };
  const marked = lines(place.boxes);
  let frame = page;
  let covered: Box[] = [];
  if (view === "crop") {
    const { left, right } = columnOf(paper, place);
    const text = size.text.filter((box) => box.x < right && box.x + box.w > left);
    const { top, bottom, cover } = wholeLines(text, place.boxes, context);
    frame = { x: left, y: top, w: right - left, h: bottom - top };
    covered = cover.map((box) => ({ ...box, x: box.x - 0.3, w: box.w + 0.6 }));
  }
  const id = `wash-${++masks}`;
  return node(
    "svg",
    { class: `original ${view}`, viewBox: `${frame.x} ${frame.y} ${frame.w} ${frame.h}`, role: "img", "aria-label": `원문 ${place.page}쪽` },
    node("image", { href: `/api/papers/${encodeURIComponent(paper.id)}/pages/${place.page}.png`, width: size.w, height: size.h }),
    node("mask", { id }, rect(page, { fill: "white" }), ...marked.map((box) => rect(box, { fill: "black" }))),
    rect(page, { class: "wash", mask: `url(#${id})` }),
    ...covered.map((box) => rect(box, { class: "cover" })),
    node("g", { class: "mark" }, ...marked.map((box) => rect(box, { rx: 1.5 }))),
  );
}

export function pageViewer() {
  const pages = h("div", { class: "pages" });
  const zoom = h("button", { type: "button" }, "확대");
  const dialog = h("dialog", { class: "fullpage", "aria-label": "원문" },
    h("form", { method: "dialog" },
      h("strong", {}, "원문"),
      zoom,
      closeButton()),
    h("div", { class: "viewport", tabindex: -1, autofocus: true }, pages));

  // The dialog fills the window, so a click on the margin around the pages counts as a click outside.
  onClickWhere(dialog.querySelector(".viewport")!, (target) => !target.closest(".original"), () => dialog.close());

  let start = 0;
  function center(): void {
    pages.children[start]?.querySelector(".mark > rect")?.scrollIntoView({ block: "center", inline: "center" });
  }
  zoom.addEventListener("click", () => {
    zoom.textContent = pages.classList.toggle("enlarged") ? "화면 맞춤" : "확대";
    center();
  });

  function show(paper: PaperView, places: Place[], index = 0): void {
    start = index;
    pages.replaceChildren(...places.map((place) => original(paper, place, "page")));
    dialog.showModal();
    center();
  }

  /** Crops of the places. A click on one opens its page. */
  const excerpts = (paper: PaperView, places: Place[]) => places.map((place, index) => h("button", {
    class: "excerpt",
    title: "원문 보기",
    "aria-label": `원문 ${place.page}쪽 전체 보기`,
    onclick: () => show(paper, places, index),
  }, original(paper, place, "crop")));

  return { dialog, show, excerpts };
}
