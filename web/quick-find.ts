// Finding a card by typing its letters, without a request to Claude.
import type { Card } from "../src/model.ts";
import { KIND_NAMES, kindOf, rankCards } from "./catalog.ts";
import { h, rich } from "./dom.ts";
import { koreanName, termName } from "./explanation.ts";

const SHOWN = 50;

export function quickFind(cards: Card[], pick: (card: Card) => void, initial = "") {
  const input = h("input", { type: "text", placeholder: "단어나 기호 입력", "aria-label": "단어나 기호 입력",
    autocomplete: "off", autocapitalize: "off", spellcheck: "false", enterkeyhint: "go" });
  input.value = initial;
  const status = h("p", { role: "status" });
  const list = h("ul", { class: "found" });
  const element = h("div", { class: "quick" },
    h("label", { class: "search" }, h("span", { class: "magnifier", "aria-hidden": "true" }), input),
    status, list);
  let find = rankCards(cards);

  const rows = () => [...list.querySelectorAll("button")];

  function row(card: Card): HTMLLIElement {
    const pages = card.places.map(({ page }) => `${page}쪽`).join(", ");
    const content = card.type === "term"
      ? [h("span", {}, h("strong", {}, termName(card)), " ", h("span", { class: "muted" }, koreanName(card)))]
      : [h("strong", {}, card.section), h("span", { class: "excerpted" }, rich(card.explain))];
    return h("li", {}, h("button", { "data-card": card.id, onclick: () => pick(card) },
      ...content,
      h("span", { class: "meta" }, h("span", {}, KIND_NAMES[kindOf(card)]), h("span", {}, pages))));
  }

  function draw(): void {
    const query = input.value.trim();
    const found = find(query);
    status.textContent = !query ? ""
      : !found.length ? "일치하는 항목이 없습니다."
      : found.length > SHOWN ? `${found.length}개 중 ${SHOWN}개 표시`
      : `${found.length}개`;
    list.replaceChildren(...found.slice(0, SHOWN).map(row));
  }

  input.addEventListener("input", () => {
    draw();
    list.scrollTop = 0;
  });
  element.addEventListener("keydown", (event) => {
    if (event.isComposing || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === "Enter" && event.target === input) {
      event.preventDefault();
      if (!event.repeat) rows()[0]?.click();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const order = [input, ...rows()];
      const next = order[order.indexOf(event.target as HTMLInputElement) + (event.key === "ArrowDown" ? 1 : -1)];
      event.preventDefault();
      next?.focus();
    }
  });
  draw();

  /** Draws the cards again after they changed. A focused row stays focused. */
  function update(next: Card[]): void {
    if (JSON.stringify(next) === JSON.stringify(cards)) return;
    cards = next;
    find = rankCards(cards);
    const focused = list.querySelector<HTMLElement>(":focus")?.dataset.card;
    const scrolled = list.scrollTop;
    draw();
    list.scrollTop = scrolled;
    if (focused) (rows().find((button) => button.dataset.card === focused) ?? input).focus({ preventScroll: true });
  }

  function focus(): void {
    input.focus();
    input.select();
  }

  return { element, update, focus, get query() { return input.value; } };
}
