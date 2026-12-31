// What a reader needs to know before a card, found in the cards themselves. Used by the browser.
import type { Card, CardId, TermCard } from "./model.ts";

/** The same split as `rich` in web/dom.ts: text, $$display$$ source, $inline$ source, text, ... */
const MATH = /\$\$([^$]+)\$\$|\$([^$]+)\$/;

/**
 * One token each: a command that sets words or a style, with its argument; a subscript or superscript of two or more
 * letters, so that `T_{new}` holds no "n"; any other command; a single character.
 */
const TOKEN = new RegExp([
  String.raw`\\(?:mathrm|operatorname|text[a-z]*)\s*\{[^{}]*\}`,
  String.raw`\\(?:mathbb|mathbf|mathcal|mathfrak|mathsf|boldsymbol|hat|widehat|tilde|widetilde|bar|overline|vec)(?![a-zA-Z])\s*(?:\{[^{}]*\}|\\[a-zA-Z]+|[^\s{}])`,
  String.raw`(?<=[_^]\s*\{)\s*[a-zA-Z]{2,}\s*(?=\})`,
  String.raw`\\[a-zA-Z]+`,
  String.raw`\\.`,
  String.raw`[^\s{}]`,
].join("|"), "g");

/** A prime goes after the subscript, because `C'_\tau` and `C_\tau'` are one symbol. */
const tokens = (tex: string) =>
  (tex.replace(/('+)\s*(_\s*(?:\{[^{}]*\}|\\[a-zA-Z]+|[^\s{}]))/g, "$2$1").match(TOKEN) ?? [])
    .map((token) => token.replace(/[\s{}]/g, ""));

/** `f(Z)` is also written `f`. */
function withoutArgument(parts: string[]): string[] {
  const at = parts.lastIndexOf("(");
  return at > 0 && parts.indexOf(")", at) === parts.length - 1 ? parts.slice(0, at) : [];
}

const clean = (text: string) => text.normalize("NFC")
  .replace(/[‐‑‒–—―−]/g, "-")
  .replace(/[‘’]/g, "'")
  .replace(/[“”]/g, '"')
  .toLowerCase();

/** What running text may call a term: each name without its parentheses, and what each of them holds. */
function namesOf({ en, ko }: TermCard): string[] {
  return [en, ko].flatMap((name) => {
    const plain = name.replace(/\$[^$]*\$/g, "$");
    return [plain.replace(/\([^)]*\)/g, ""), ...Array.from(plain.matchAll(/\(([^)]*)\)/g), (match) => match[1])];
  }).map((name) => clean(name.replace(/\s+/g, " ").trim()))
    .filter((name) => name.length >= 2 && !name.includes("$"));
}

/** The ids of the terms and symbols a text names, in the order in which it names them. */
function mentionFinder(terms: TermCard[]): (text: string) => CardId[] {
  const names = new Map<string, CardId>();
  for (const term of terms.filter((term) => !term.symbol)) {
    for (const name of namesOf(term)) if (!names.has(name)) names.set(name, term.id);
  }
  const unspaced = new Map(Array.from(names, ([name, id]) => [name.replaceAll(" ", ""), id]));
  // Longest first, so that the longest name wins. A Korean particle may follow a name directly, and a space between
  // Korean words is optional.
  const alternatives = [...names.keys()].sort((a, b) => b.length - a.length)
    .map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/(?<=\p{Script=Hangul}) (?=\p{Script=Hangul})/gu, " ?"))
    .join("|");
  const named = new RegExp(`(?<![\\p{L}\\p{N}])(?:${alternatives})(?![\\p{Script=Latin}\\p{N}])`, "gu");

  const whole = terms.filter((term) => term.symbol).map((term) => ({ id: term.id, parts: tokens(term.en) }));
  // The stable sort keeps a symbol before the short form of another one.
  const symbols = [...whole, ...whole.map(({ id, parts }) => ({ id, parts: withoutArgument(parts) }))]
    .filter(({ parts }) => parts.length > 0)
    .sort((a, b) => b.parts.length - a.parts.length);

  function inMath(tex: string): CardId[] {
    const formula = tokens(tex);
    const found: CardId[] = [];
    for (let at = 0; at < formula.length;) {
      // With a subscript after it, it is another symbol.
      const symbol = symbols.find(({ parts }) =>
        parts.every((part, i) => formula[at + i] === part) && formula[at + parts.length] !== "_");
      if (symbol) found.push(symbol.id);
      at += symbol?.parts.length ?? 1;
    }
    return found;
  }

  return (text) => text.split(MATH).flatMap((part, i) => {
    if (!part) return [];
    if (i % 3) return inMath(part);
    return Array.from(clean(part).matchAll(named), ([name]) => unspaced.get(name.replaceAll(" ", "")) ?? []).flat();
  });
}

/** The terms and symbols a reader needs for a card: the ones its sentence uses, then the ones its explanation names. */
export function prerequisites(cards: Card[]): (card: Card) => TermCard[] {
  const terms = cards.filter((card) => card.type === "term");
  const byId = new Map(terms.map((term) => [term.id, term]));
  const mentions = mentionFinder(terms);

  return (card) => {
    const ids = new Set(card.type === "term"
      ? mentions(card.explain)
      : [...card.terms, ...mentions(card.explain), ...card.math.flatMap(({ ko }) => mentions(ko))]);
    ids.delete(card.id);
    return [...ids].flatMap((id) => byId.get(id) ?? []);
  };
}
