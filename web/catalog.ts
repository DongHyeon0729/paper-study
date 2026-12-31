import type { Card, LibraryEntry } from "../src/model.ts";

const rank = { active: 1, none: 2, complete: 3, removed: 4 };
export type Group = keyof typeof rank;
export type Order = "next" | "title" | "code";

export type Kind = "word" | "symbol" | "sentence";
export const KIND_NAMES: Record<Kind, string> = { word: "단어", symbol: "기호", sentence: "문장" };
export const kindOf = (card: Card): Kind => card.type === "sentence" ? "sentence" : card.symbol ? "symbol" : "word";

export type Scope = Kind | "all";
export const inScope = (scope: Scope, card: Card) => scope === "all" || kindOf(card) === scope;

const normalize = (text: string) => text.normalize("NFC").toLowerCase();

function groupOf({ removed, preparation, counts }: LibraryEntry): Group {
  if (removed) return "removed";
  if (preparation.step === "none") return "none";
  if (preparation.step !== "ready" || counts?.remaining || counts?.due) return "active";
  return "complete";
}

export function selectPapers(entries: LibraryEntry[], query: string, filter: Group | "all", order: Order = "next") {
  const words = normalize(query).split(/\s+/).filter(Boolean);
  const totals = { all: 0, active: 0, none: 0, complete: 0, removed: 0 };
  const papers = [];
  for (const entry of entries) {
    const names = [normalize(entry.title), normalize(entry.code)];
    if (!words.every((word) => names.some((name) => name.includes(word)))) continue;
    const group = groupOf(entry);
    if (group !== "removed") totals.all++;
    totals[group]++;
    if (filter === group || (filter === "all" && group !== "removed")) papers.push({ entry, group, rank: entry.counts?.due ? 0 : rank[group] });
  }
  papers.sort((a, b) =>
    order === "next" ? a.rank - b.rank : a.entry[order].localeCompare(b.entry[order], "ko", { numeric: true }));
  return { papers, totals };
}

const pagesOf = (card: Card) => card.places.map(({ page }) => `${page}쪽`);

/** `names` are what a term is called, `rest` is everything else a search reads. */
function fieldsOf(cards: Card[]) {
  const names = new Map<string, string[]>();
  for (const card of cards) {
    if (card.type === "term") names.set(card.id, [card.en, card.ko]);
  }
  return cards.map((card) => {
    const own = names.get(card.id) ?? [];
    const rest = card.type === "term"
      ? []
      : [card.section, ...card.math.flatMap(({ tex, ko }) => [tex, ko]), ...card.terms.flatMap((id) => names.get(id) ?? [])];
    return { card, names: own, rest: [...rest, card.explain, ...pagesOf(card)] };
  });
}

/** The cards of the page a query such as "12쪽" names, or null for any other query. */
function onPage(cards: Card[], query: string): Card[] | null {
  const page = /^(\d+)\s*쪽$/.exec(query);
  if (!page) return null;
  const number = Number(page[1]);
  return cards.filter((card) => card.places.some((place) => place.page === number));
}

export function indexCards(cards: Card[]) {
  const index = fieldsOf(cards).map(({ card, names, rest }) => ({ card, text: normalize([...names, ...rest].join("\n")) }));

  return (query: string) => {
    const match = normalize(query.trim());
    return onPage(cards, match) ??
      (match ? index.filter(({ text }) => text.includes(match)).map(({ card }) => card) : cards);
  };
}

const STYLE_COMMANDS = /\\(?:mathcal|mathbb|mathrm|mathbf|mathsf|mathfrak|mathit|boldsymbol|operatorname|textrm|textbf|textit|texttt|text|overline|bar|widetilde|tilde|widehat|hat|vec)(?![a-zA-Z])/g;

/** Text reduced to what a reader would type: `\bar{F}` is F, `\lambda_j` is lambda_j, and a long dash is a hyphen. */
const typed = (text: string) => text.normalize("NFC")
  .replace(/[‐‑‒–—−]/g, "-")
  .replace(/[‘’]/g, "'")
  .replace(STYLE_COMMANDS, "")
  .replace(/(?<![a-zA-Z])\\?ell(?![a-zA-Z])|ℓ/g, " l ")
  .replace(/\\([a-zA-Z]+)/g, " $1 ")
  .replace(/\}\s*\{/g, " ")
  .replace(/[{}$\\]/g, "")
  .replace(/\s+/g, " ")
  .replace(/(?<![\p{L}\p{N}]) | (?![\p{L}\p{N}])/gu, "")
  .trim();

// The 2-beolsik keys in QWERTY order, then the shifted ones, for a reader who left the Korean input source on.
const JAMO = "ㅂㅈㄷㄱㅅㅛㅕㅑㅐㅔㅁㄴㅇㄹㅎㅗㅓㅏㅣㅋㅌㅊㅍㅠㅜㅡㅃㅉㄸㄲㅆㅒㅖ";
const KEYS = "qwertyuiopasdfghjklzxcvbnmqwertop";

type Entry = { card: Card; names: string[]; rest: string[] };

/** How well an entry answers a query, best first. An entry that passes none of these is not found. */
function ranksOf(query: string): ((entry: Entry) => boolean)[] {
  const key = query.length === 1 ? KEYS[JAMO.indexOf(query)] : undefined;
  const wanted = key ?? query;
  const lower = wanted.toLowerCase();
  // The letters around take either case even where the query must match its own.
  // Latin only, so that "F를" still holds F.
  const pattern = `(?<!\\p{Script=Latin})${wanted.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?!\\p{Script=Latin})`;
  const sameCase = new RegExp(pattern, "u");
  const anyCase = new RegExp(pattern, "iu");
  // One letter is a symbol, never a part of a word or of a command name.
  const holds = /^[a-z]$/i.test(wanted)
    ? (text: string) => anyCase.test(text)
    : (text: string) => text.toLowerCase().includes(lower);
  const joined = lower.replaceAll(" ", "");
  // A jamo says which key was pressed, not in which case.
  const cased = key === undefined;
  return [
    ({ names }) => cased && names.includes(wanted),
    ({ names }) => names.some((name) => name.toLowerCase() === lower),
    ({ names }) => cased && names.some((name) => sameCase.test(name)),
    ({ names }) => names.some((name) => anyCase.test(name)),
    ({ names }) => names.some(holds),
    ({ names }) => joined.length > 1 && names.some((name) => name.toLowerCase().replaceAll(" ", "").includes(joined)),
    ({ rest }) => rest.some(holds),
  ];
}

/** Cards for letters typed to find one, best match first and in study order within a rank. */
export function rankCards(cards: Card[]) {
  const index = fieldsOf(cards).map(({ card, names, rest }) => ({ card, names: names.map(typed), rest: rest.map(typed) }));

  return (query: string): Card[] => {
    const wanted = typed(query);
    if (!wanted) return [];
    const paged = onPage(cards, wanted);
    if (paged) return paged;
    const ranks = ranksOf(wanted);
    return index
      .map((entry) => ({ card: entry.card, rank: ranks.findIndex((passes) => passes(entry)) }))
      .filter(({ rank }) => rank >= 0)
      .sort((a, b) => a.rank - b.rank)
      .map(({ card }) => card);
  };
}
