import assert from "node:assert/strict";
import { test } from "node:test";
import type { TermCard } from "../src/model.ts";
import { trailAfterUndo } from "../web/trail.ts";

const card = (id: string): TermCard => ({
  type: "term", id, tier: 1, symbol: false, en: id, ko: id, explain: "", assumed: false, places: [],
});
const visit = (id: string) => ({ card: card(id) });
const [a, b, c] = [visit("a"), visit("b"), visit("c")];

test("an undo of the card on screen keeps the way back", () => {
  assert.deepEqual(trailAfterUndo(card("c"), { visit: c, trail: [a, b] }, []), [a, b]);
});

test("an undo of a card on the way back goes to it", () => {
  assert.deepEqual(trailAfterUndo(card("b"), { visit: c, trail: [a, b] }, []), [a]);
  assert.deepEqual(trailAfterUndo(card("a"), { visit: c, trail: [a, b] }, []), []);
});

test("an undo of any other card on a detour adds the card on screen to the way back", () => {
  assert.deepEqual(trailAfterUndo(card("d"), { visit: b, trail: [a] }, []), [a, b]);
});

test("an undo after the return finds the way back that the verdict had, and invents none", () => {
  assert.deepEqual(trailAfterUndo(card("b"), { visit: a, trail: [] }, [a]), [a]);
  assert.deepEqual(trailAfterUndo(card("b"), { visit: c, trail: [] }, []), []);
  assert.deepEqual(trailAfterUndo(card("b"), null, [a]), [a]);
});
