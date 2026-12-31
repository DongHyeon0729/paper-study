// What a card says once it is opened.
import type { Card, SentenceCard, TermCard } from "../src/model.ts";
import { formula, h, rich, type Child } from "./dom.ts";

export const termName = (card: TermCard) => (card.symbol ? formula(card.en) : rich(card.en));

export function koreanName(card: TermCard) {
  if (card.ko === card.en || (card.symbol && card.ko === `$${card.en}$`)) return "";
  return rich(card.ko);
}

export const sentenceWhere = (card: SentenceCard) =>
  card.places.length ? `${card.section} (${card.places[0].page}쪽)` : card.section;

/** What an item is called away from its card. */
export const itemName = (card: Card): Child[] => card.type === "term"
  ? [h("strong", {}, termName(card)), " ", h("span", { class: "muted" }, koreanName(card))]
  : [h("strong", {}, sentenceWhere(card))];

/** The text of a name where no formula can be drawn, as in an aria-label. */
const plainName = (card: TermCard) => (card.ko || card.en).replaceAll("$", "");

/** Only what to learn and the way there. The card itself says the rest. */
const needList = (needs: TermCard[], visit: (term: TermCard) => void) =>
  h("section", { class: "needs" },
    h("h2", {}, "먼저 학습할 항목"),
    h("ul", {}, ...needs.map((term) => h("li", {},
      h("p", {}, ...itemName(term)),
      h("button", { class: "learn", "aria-label": `${plainName(term)} 학습하기`, onclick: () => visit(term) }, "학습하기")))));

/** Explanation, formulas, what to learn first, and then `original`, where the screen puts it under the explanation. */
export function cardExplanation(
  card: Card, needs: TermCard[], visit: (term: TermCard) => void, ...original: Child[]
): HTMLElement {
  return h("div", { class: "explanation" },
    h("p", {}, rich(card.explain)),
    card.type === "sentence" && card.math.length > 0 &&
      h("ul", { class: "math" }, ...card.math.map(({ tex, ko }) => h("li", {}, formula(tex), h("span", { class: "muted" }, rich(ko))))),
    needs.length > 0 && needList(needs, visit),
    ...original);
}
