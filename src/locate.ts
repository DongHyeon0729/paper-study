import { ask, retryReasons, type FailureKind } from "./claude.ts";
import { NOTE_LIMIT, type Card, type StudyMatch } from "./model.ts";
import { locatePrompt, type Locations } from "./prompts.ts";

export const locateFailure: Record<FailureKind, string> = {
  ...retryReasons,
  answer: "Claude가 추천한 항목을 확인할 수 없습니다. 다시 시도하세요.",
  other: "Claude에 추천을 요청하지 못했습니다. 잠시 후 다시 시도하세요.",
};

export function isLocateRequest(body: unknown): body is { question: string } {
  return body !== null && typeof body === "object" && Object.keys(body).length === 1
    && "question" in body && typeof body.question === "string" && body.question.trim() !== "" && body.question.length <= NOTE_LIMIT;
}

const MAX_CARDS = 250;

function describe(card: Card) {
  const name = card.type === "term"
    ? { [card.symbol ? "symbol" : "term"]: card.en.slice(0, 60), ko: card.ko.slice(0, 60) }
    : { section: card.section.slice(0, 80), math: card.math.map(({ tex, ko }) => `${tex} ${ko}`).join(", ").slice(0, 80) };
  return { pages: card.places.map(({ page }) => page), tier: card.tier, ...name, explain: card.explain.slice(0, 120) };
}

/** 0 for a term whose source fragment is unknown. */
const firstPage = (card: Card) => card.places[0]?.page ?? 0;

/** Every card, the ones that share the most words with the question first. */
export function byTopic(cards: Card[], question: string): Card[] {
  const query = question.normalize().toLowerCase();
  const tokens = query.matchAll(/(?=(\p{Script=Hangul}{2}))|[a-z0-9]+|\p{Script=Greek}/gu);
  const words = [...new Set(Array.from(tokens, (m) => m[1] ?? m[0]))];
  const ranked = cards.map((card) => {
    const names = card.type === "term" ? [card.en, card.ko] : [card.section, ...card.math.flatMap(({ tex, ko }) => [tex, ko])];
    const named = card.type === "term" && names.some((name) => {
      const label = name.normalize().trim().toLowerCase();
      return words.includes(label) || (label.length > 1 && query.includes(label));
    });
    const text = [...names, card.explain, ...card.places.map(({ page }) => page)].join(" ").normalize().toLowerCase();
    const score = words.filter((word) => text.includes(word)).length;
    return { card, named, score };
  });
  ranked.sort((a, b) => Number(b.named) - Number(a.named) || b.score - a.score
    || a.card.tier - b.card.tier || firstPage(a.card) - firstPage(b.card));
  return ranked.map(({ card }) => card);
}

function candidates(cards: Card[], question: string): Card[] {
  if (cards.length <= MAX_CARDS) return cards;
  const ranked = byTopic(cards, question);
  const bySection = new Map<string, Card>();
  for (const card of ranked) {
    if (card.type === "sentence" && !bySection.has(card.section)) bySection.set(card.section, card);
  }
  const top = ranked.slice(0, MAX_CARDS / 2);
  return [...new Set([...top, ...bySection.values(), ...ranked])].slice(0, MAX_CARDS);
}

export async function locate(cards: Card[], question: string): Promise<StudyMatch[]> {
  const choices = candidates(cards, question);
  const text = JSON.stringify({ question, cards: choices.map((card, i) => ({ index: i + 1, ...describe(card) })) });
  const { result: { matches } } = await ask<Locations>(locatePrompt, [{ type: "text", text }], ({ matches }) =>
    matches.length <= 3 && new Set(matches.map(({ index }) => index)).size === matches.length
    && matches.every(({ index, reason }) => Number.isInteger(index) && index >= 1 && index <= choices.length
      && reason.trim() !== "" && reason.length <= 120));
  return matches.map(({ index, reason }) => ({ card: choices[index - 1], reason: reason.trim() }));
}
