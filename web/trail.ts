// The way back from a card the reader left for one of its prerequisites, and where an undo puts them on it. Pure.
import type { Card } from "../src/model.ts";

type On = { card: Card };

/**
 * The way back from `card` once an undo opens it again. `current` is the card on screen with the way back from it,
 * `judgedFrom` the way back at the verdict that is undone.
 */
export function trailAfterUndo<Visit extends On>(card: Card, current: { visit: Visit; trail: Visit[] } | null, judgedFrom: Visit[]): Visit[] {
  if (!current) return judgedFrom;
  const { visit, trail } = current;
  if (card.id === visit.card.id) return trail;
  const at = trail.findIndex((earlier) => earlier.card.id === card.id);
  if (at >= 0) return trail.slice(0, at);
  // Still away from the first card, so the reader has to find the way back to it.
  return trail.length ? [...trail, visit] : judgedFrom;
}
