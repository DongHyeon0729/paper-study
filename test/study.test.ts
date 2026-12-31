import assert from "node:assert/strict";
import { test } from "node:test";
import type { Card, VerdictEvent } from "../src/model.ts";
import {
  count, nextCard, nextReview, nextStudyDayStart, replay, schedule, setPauses, setProgress, standing, stateOf, studyDay,
  studyTrack,
} from "../src/study.ts";
import { inScope } from "../web/catalog.ts";

const card = (id: string, assumed = false, symbol = false): Card => ({
  type: "term", id: `term:${id}`, tier: 1, symbol, en: id, ko: id, explain: "", assumed, places: [],
});
const noon = (day: number) => new Date(2027, 0, day, 12);
const said = (id: string, verdict: VerdictEvent["verdict"], day = 1): VerdictEvent => ({
  at: noon(day).toISOString(),
  card: `term:${id}`,
  verdict,
});
const plan = (cards: Card[], events: VerdictEvent[], day = 1) => schedule(cards, replay(events), studyDay(noon(day)));
const next = (cards: Card[], events: VerdictEvent[], day = 1) => nextCard(plan(cards, events, day))?.id ?? null;

test("the next study day starts at 4 a.m. local time, including across a month boundary", () => {
  const start = new Date(2027, 0, 31, 4);
  const before = new Date(start.getTime() - 1);
  assert.equal(nextStudyDayStart(before), start.getTime());
  assert.equal(studyDay(start), studyDay(before) + 1);
  assert.equal(nextStudyDayStart(start), new Date(2027, 1, 1, 4).getTime());
});

test("a card known at once leaves, and an assumed term never shows", () => {
  const cards = [card("a"), card("b", true)];
  assert.equal(next(cards, []), "term:a");
  assert.equal(next(cards, [said("a", "know")]), null);
});

test("a miss returns ahead of new cards only after 40 distinct other cards in the paper", () => {
  const cards = [card("x"), ...Array.from({ length: 41 }, (_, i) => card(`n${i}`))];
  const events = [said("x", "dont")];
  for (let i = 0; i < 39; i++) {
    assert.equal(next(cards, events), `term:n${i}`);
    events.push(said(`n${i}`, "know"));
  }
  events.push(said("n0", "know"), said("outside", "know"));
  assert.equal(next(cards, events), "term:n39");
  events.push(said("n39", "know"));
  assert.equal(next(cards, events), "term:x");
  events.push(said("n39", "undo"));
  assert.equal(next(cards, events), "term:n39");
});

test("the last miss waits until 4 a.m. and can still be studied by hand", () => {
  const cards = [card("x")];
  const start = new Date(2027, 0, 2, 4);
  const before = new Date(start.getTime() - 1);
  const day = studyDay(before);
  const progress = replay([{ ...said("x", "dont"), at: before.toISOString() }]);
  const waiting = schedule(cards, progress, day);
  assert.equal(nextCard(waiting), null);
  assert.equal(stateOf(cards[0], progress).kind, "missed");
  assert.deepEqual(count(waiting), { total: 1, remaining: 0, due: 0, later: 1, judged: 1 });
  assert.deepEqual(nextReview(waiting), { day: day + 1, count: 1 });
  assert.deepEqual(studyTrack(waiting, 1).set, { done: 1, size: 1 });
  assert.deepEqual(studyTrack(waiting, 1, cards[0]).set, { done: 1, size: 2 });
  const due = schedule(cards, progress, studyDay(start));
  assert.equal(nextCard(due), cards[0]);
  assert.deepEqual(count(due), { total: 1, remaining: 0, due: 1, later: 0, judged: 1 });
});

test("a second miss on a study day waits for the next day even after 40 more cards", () => {
  const others = Array.from({ length: 40 }, (_, i) => card(`n${i}`));
  const cards = [card("x"), ...others];
  const answers = others.map((_, i) => said(`n${i}`, "know"));
  const events = [said("x", "dont"), ...answers, said("x", "dont"), ...answers];
  assert.equal(next(cards, events), null);
  assert.equal(next(cards, events, 2), "term:x");
  events.push(said("x", "undo"));
  assert.equal(next(cards, events), "term:x");
  events.push(said("x", "know"), said("x", "dont"), ...answers);
  assert.equal(next(cards, events), null, "a manual know does not reset today's miss count");
  events.push(said("x", "dont", 2), ...others.map((_, i) => said(`n${i}`, "know", 2)));
  assert.equal(next(cards, events, 2), "term:x");
});

test("missing every card still ends today's session", () => {
  const cards = Array.from({ length: 41 }, (_, i) => card(`n${i}`));
  const events: VerdictEvent[] = [];
  for (let pass = 0; pass < 2; pass++) {
    for (const item of cards) {
      assert.equal(next(cards, events), item.id);
      events.push({ ...said("", "dont"), card: item.id });
    }
  }
  const waiting = plan(cards, events);
  assert.equal(nextCard(waiting), null);
  assert.deepEqual(nextReview(waiting), { day: studyDay(noon(2)), count: 41 });
  assert.equal(count(plan(cards, events, 2)).due, 41);
});

test("the next review includes misses and scheduled reviews on the same day", () => {
  const cards = [card("later"), card("regular"), card("missed")];
  const events = [
    said("later", "dont"), said("later", "know"), said("later", "know", 2),
    said("regular", "dont", 2), said("regular", "know", 2), said("missed", "dont", 2),
  ];
  const waiting = plan(cards, events, 2);
  assert.equal(nextCard(waiting), null);
  assert.deepEqual(nextReview(waiting), { day: studyDay(noon(3)), count: 2 });
  assert.equal(count(waiting).later, 3);
});

test("a miss followed by a know returns after 1, 3 and 7 days, then leaves", () => {
  const x = [card("x")];
  const log = [said("x", "dont", 1), said("x", "know", 1)];
  let day = 1;
  for (const wait of [1, 3, 7]) {
    assert.equal(next(x, log, day + wait - 1), null);
    day += wait;
    assert.equal(next(x, log, day), "term:x");
    log.push(said("x", "know", day));
  }
  assert.equal(next(x, log, day + 100), null);
  assert.deepEqual(count(plan(x, log, day)), { total: 1, remaining: 0, due: 0, later: 0, judged: 1 });
});

test("a miss during review starts over, and undo takes the last verdict back", () => {
  const x = [card("x")];
  const log = [said("x", "dont", 1), said("x", "know", 1), said("x", "know", 2), said("x", "dont", 5)];
  assert.equal(count(plan(x, log, 5)).later, 1);
  log.push(said("x", "know", 5));
  assert.equal(next(x, log, 6), "term:x");

  log.push(said("x", "undo", 5), said("x", "undo", 5));
  assert.equal(next(x, log, 5), "term:x", "back to the review that was due on day 5");
  assert.equal(count(plan(x, log, 5)).due, 1);
});

test("undo cancels the last standing verdict on its own card, and other papers are ignored", () => {
  const events = [
    said("a", "dont"),
    said("b", "know"),
    said("other", "know"),
    said("a", "know"),
    said("a", "undo"),
  ];
  assert.deepEqual(standing(events, new Set(["term:a", "term:b"])), [said("a", "dont"), said("b", "know")]);
});

test("undoing every standing verdict leaves the cards without a state", () => {
  const events = [said("a", "dont", 1), said("b", "know", 1), said("a", "know", 2)];
  const cards = new Set(["term:a", "term:b"]);
  events.push(said("a", "undo", 3), said("b", "undo", 3), said("a", "undo", 3));
  assert.deepEqual(standing(events, cards), []);
  assert.equal(replay(events).states.size, 0);
});

test("a set counts to 20, and is shorter when fewer cards are left", () => {
  assert.deepEqual(setProgress(0, 100), { done: 0, size: 20 });
  assert.deepEqual(setProgress(32, 100), { done: 12, size: 20 });
  assert.deepEqual(setProgress(40, 100), { done: 0, size: 20 });
  assert.deepEqual(setProgress(3, 4), { done: 3, size: 7 });
});

test("opening a recommendation counts it once without changing the review queue", () => {
  const known = card("known");
  const review = card("review");
  const fresh = card("fresh");
  const completed = studyTrack(plan([known], [said("known", "know")], 2), 0, known);
  assert.deepEqual(completed.set, { done: 0, size: 1 });
  assert.equal(completed.counts.remaining, 0);

  const cards = [known, review, fresh];
  const events = [said("known", "know", 2), said("review", "dont", 2), said("review", "know", 2)];
  assert.deepEqual(studyTrack(plan(cards, events, 2), 3, fresh).set, { done: 3, size: 4 });
  const early = studyTrack(plan(cards, events, 2), 3, review);
  assert.deepEqual(early.set, { done: 3, size: 5 });
  assert.equal(early.counts.later, 1);
  assert.deepEqual(studyTrack(plan(cards, events, 3), 0, review).set, { done: 0, size: 2 });
});

const symbol = (id: string) => card(id, false, true);

test("studying only symbols ends when no symbol is left, with words left over", () => {
  const cards = [card("word"), symbol("x"), card("other"), symbol("y")];
  const log: VerdictEvent[] = [];
  const symbols = () => plan(cards, log).filter(({ card }) => inScope("symbol", card));
  for (const id of ["x", "y"]) {
    assert.equal(nextCard(symbols())?.id, `term:${id}`);
    log.push(said(id, "know"));
  }
  assert.equal(nextCard(symbols()), null);
  assert.equal(count(plan(cards, log)).remaining, 2);
});

test("a symbol retry counts words from the same paper even in a symbol-only session", () => {
  const x = symbol("x");
  const cards = [x, ...Array.from({ length: 40 }, (_, i) => card(`n${i}`))];
  const log = [said("x", "dont"), ...Array.from({ length: 39 }, (_, i) => said(`n${i}`, "know"))];
  const symbols = () => plan(cards, log).filter(({ card }) => inScope("symbol", card));
  assert.equal(nextCard(symbols()), null);
  assert.equal(count(symbols()).later, 1);
  assert.equal(count(plan(cards, log)).remaining, 1);
  log.push(said("n39", "know"));
  assert.equal(nextCard(symbols()), x);
  assert.deepEqual(studyTrack(symbols(), log.length, x), {
    counts: { total: 1, remaining: 0, due: 1, later: 0, judged: 1 },
    set: { done: 1, size: 2 },
  });
  assert.equal(nextReview(symbols()), null);
  assert.equal(count(plan(cards, log)).due, 1);
});

test("a card on screen from outside the studied cards is one extra in the set", () => {
  const symbols = plan([symbol("x"), symbol("y")], []);
  assert.deepEqual(studyTrack(symbols, 0, card("word")).set, { done: 0, size: 3 });
  assert.deepEqual(studyTrack(symbols, 0, symbol("x")).set, { done: 0, size: 2 });
});

test("a pause is due once for every 20 verdicts, also when it comes late or after an undo", () => {
  let judged = 18;
  const pauses = setPauses(() => judged);
  const judge = () => {
    pauses.beforeVerdict();
    judged += 1;
    return pauses.due();
  };
  assert.equal(judge(), false);
  assert.equal(judge(), true, "the 20th verdict");
  assert.equal(judge(), true, "still due after the 21st, because no pause came");
  judged -= 1;
  assert.equal(pauses.due(), true, "an undo that leaves 20 verdicts leaves the pause");
  pauses.taken();
  assert.equal(judge(), false, "not twice for one set");
  judged = 19;
  assert.equal(pauses.due(), false, "an undo below 20 drops it");
  assert.equal(judge(), true, "the 20th verdict again");
  pauses.taken();
  judged = 0;
  for (let n = 1; n < 20; n++) assert.equal(judge(), false, `verdict ${n} of a new day`);
  assert.equal(judge(), true, "the 20th verdict of a new day");
});

test("a set that was full before the screen opened has no pause", () => {
  assert.equal(setPauses(() => 25).due(), false);
});
