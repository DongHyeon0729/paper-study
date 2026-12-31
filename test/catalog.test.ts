import assert from "node:assert/strict";
import { test } from "node:test";
import type { Card, LibraryEntry } from "../src/model.ts";
import { indexCards, inScope, kindOf, rankCards, selectPapers } from "../web/catalog.ts";

const paper: LibraryEntry = {
  id: "first", code: "ab01", title: "First Study", removed: false, preparation: { step: "none" }, counts: null,
};
const ready: LibraryEntry = {
  ...paper, id: "ready", code: "ab02", title: "Second Study",
  preparation: { step: "ready", uncovered: 0 }, counts: { total: 3, remaining: 2, due: 0, later: 0, judged: 0 },
};
const finished: LibraryEntry = { ...ready, id: "finished", counts: { total: 3, remaining: 0, due: 0, later: 1, judged: 0 } };
const review: LibraryEntry = { ...ready, id: "review", counts: { total: 3, remaining: 0, due: 1, later: 0, judged: 0 } };

test("reviews due today come first even when there are no new cards", () => {
  const { papers, totals } = selectPapers([paper, finished, ready, review], " STUDY ", "all");
  assert.deepEqual(papers.map(({ entry }) => entry.id), ["review", "ready", "first", "finished"]);
  assert.deepEqual(totals, { all: 4, active: 2, none: 1, complete: 1, removed: 0 });
});

test("a code search narrows every count and the selected tab narrows the list", () => {
  const { papers, totals } = selectPapers([paper, ready, finished], "AB02", "complete");
  assert.deepEqual(totals, { all: 2, active: 1, none: 0, complete: 1, removed: 0 });
  assert.deepEqual(papers.map(({ entry }) => entry.id), ["finished"]);
});

test("a removed paper shows only among the removed ones, whatever its preparation", () => {
  const gone: LibraryEntry = { ...review, id: "gone", removed: true };
  const all = selectPapers([paper, gone], "", "all");
  assert.deepEqual(all.papers.map(({ entry }) => entry.id), ["first"]);
  assert.deepEqual(all.totals, { all: 1, active: 0, none: 1, complete: 0, removed: 1 });
  assert.deepEqual(selectPapers([paper, gone], "", "removed").papers.map(({ entry }) => entry.id), ["gone"]);
});

test("papers in preparation and interrupted papers remain in the active list", () => {
  const entries: LibraryEntry[] = [
    { ...paper, preparation: { step: "running", stage: "terms", done: 1, total: 2 } },
    { ...ready, preparation: { step: "stopped", reason: null } },
  ];
  assert.deepEqual(selectPapers(entries, "", "active").papers.map(({ entry }) => entry), entries);
});

test("every word of a search must be in the title or the code, in any order", () => {
  const found = (query: string) => selectPapers([paper, ready], query, "all").papers.map(({ entry }) => entry.id);
  assert.deepEqual(found("study  first"), ["first"]);
  assert.deepEqual(found("study ab02"), ["ready"]);
  assert.deepEqual(found("first second"), []);
});

test("the order by title or code runs over the whole list, counting numbers as numbers", () => {
  const entries: LibraryEntry[] = [
    { ...paper, id: "ten", code: "p10", title: "Part 2" },
    { ...review, id: "two", code: "p2", title: "Part 10" },
  ];
  const ids = (order: "title" | "code") => selectPapers(entries, "", "all", order).papers.map(({ entry }) => entry.id);
  assert.deepEqual(ids("title"), ["ten", "two"]);
  assert.deepEqual(ids("code"), ["two", "ten"]);
});

test("item search finds related sentences, translations, formulas, explanations and pages", () => {
  const term: Card = {
    type: "term", id: "term:input", tier: 1, symbol: false, en: "Input", ko: "입력", explain: "Data",
    assumed: false, places: [],
  };
  const sentence: Card = {
    type: "sentence", id: "sentence:1", tier: 1, section: "Methods", explain: "Transform",
    terms: [term.id], math: [{ tex: "f(x)", ko: "함수" }], places: [{ page: 12, boxes: [] }],
  };
  const find = indexCards([term, sentence]);
  assert.deepEqual(find("INPUT"), [term, sentence]);
  assert.deepEqual(find("입력".normalize("NFD")), [term, sentence]);
  for (const query of ["methods", "transform", "f(x)", "함수", "12쪽"]) assert.deepEqual(find(query), [sentence]);
  assert.deepEqual(find("absent"), []);
});

test("an explicit page search matches the whole page number at any location", () => {
  const term: Card = {
    type: "term", id: "term:input", tier: 1, symbol: false, en: "Input", ko: "입력", explain: "Data",
    assumed: false, places: [{ page: 12, boxes: [] }, { page: 22, boxes: [] }],
  };
  const sentence: Card = {
    type: "sentence", id: "sentence:1", tier: 1, section: "Methods", explain: "Transform",
    terms: [], math: [], places: [{ page: 1, boxes: [] }, { page: 2, boxes: [] }],
  };
  const find = indexCards([term, sentence]);
  assert.deepEqual(find("2쪽"), [sentence]);
  assert.deepEqual(find(" 2 쪽 "), [sentence]);
  assert.deepEqual(find("22쪽"), [term]);
});

test("a card is a word, a symbol or a sentence, and a scope holds its own kind only", () => {
  const word: Card = {
    type: "term", id: "term:input", tier: 1, symbol: false, en: "Input", ko: "입력", explain: "", assumed: false, places: [],
  };
  const symbol: Card = { ...word, id: "term:x", symbol: true, en: "x" };
  const sentence: Card = {
    type: "sentence", id: "sentence:1", tier: 1, section: "Methods", explain: "", terms: [], math: [], places: [],
  };
  const cards = [word, symbol, sentence];
  assert.deepEqual(cards.map(kindOf), ["word", "symbol", "sentence"]);
  const ids = (scope: "all" | "word" | "symbol" | "sentence") =>
    cards.filter((card) => inScope(scope, card)).map((card) => card.id);
  assert.deepEqual(ids("word"), ["term:input"]);
  assert.deepEqual(ids("symbol"), ["term:x"]);
  assert.deepEqual(ids("sentence"), ["sentence:1"]);
  assert.deepEqual(ids("all"), ["term:input", "term:x", "sentence:1"]);
});

const named = (en: string, extra: { ko?: string; explain?: string; page?: number } = {}): Card => ({
  type: "term", id: `symbol:p:${en}`, tier: 1, symbol: true, en, ko: extra.ko ?? "", explain: extra.explain ?? "",
  assumed: false, places: extra.page ? [{ page: extra.page, boxes: [] }] : [],
});
const ranked = (cards: Card[], query: string) => rankCards(cards)(query).map((card) => card.type === "term" ? card.en : card.section);

test("a letter finds that symbol first, then the names that hold it, never a word or a command that does", () => {
  const cards = [
    named("x", { explain: "for every $\\frac{1}{2}$" }),
    named("u", { explain: "the field $\\mathbb{F}_q$" }),
    named("f(Z)"),
    named("G_x^{<s}(F)"),
    named("f"),
    named("\\mathrm{supp}(e)", { ko: "of" }),
    named("F"),
  ];
  assert.deepEqual(ranked(cards, "F"), ["F", "f", "G_x^{<s}(F)", "f(Z)", "u"]);
  assert.deepEqual(ranked(cards, "f"), ["f", "F", "f(Z)", "G_x^{<s}(F)", "u"]);
});

test("symbols are found by what a reader types, with or without the LaTeX", () => {
  const cards = [
    named("\\lambda_j"), named("\\Lambda_{sys}"), named("\\lambda"), named("\\mathcal{F}"), named("\\bar{F}"),
    named("\\alpha_j, \\alpha"), named("\\mathrm{Gauss}(\\alpha,\\Gamma)"), named("k_\\ell"), named("\\mathbb{F}_q"),
  ];
  assert.deepEqual(ranked(cards, "lambda"), ["\\lambda", "\\lambda_j", "\\Lambda_{sys}"]);
  assert.deepEqual(ranked(cards, "F"), ["\\mathcal{F}", "\\bar{F}", "\\mathbb{F}_q"]);
  assert.deepEqual(ranked(cards, "\\mathcal{F}"), ["\\mathcal{F}", "\\bar{F}", "\\mathbb{F}_q"]);
  assert.deepEqual(ranked(cards, "gauss(alpha, gamma)"), ["\\mathrm{Gauss}(\\alpha,\\Gamma)"]);
  assert.deepEqual(ranked(cards, "k"), ["k_\\ell"]);
  assert.deepEqual(ranked(cards, "\\alpha_j"), ["\\alpha_j, \\alpha"]);
});

test("a lone jamo stands for its key on the Korean keyboard", () => {
  const cards = [named("m"), named("F"), named("f"), named("Q"), named("x", { ko: "함수" })];
  assert.deepEqual(ranked(cards, "ㄹ"), ["F", "f"]);
  assert.deepEqual(ranked(cards, "ㅡ"), ["m"]);
  assert.deepEqual(ranked(cards, "ㅃ"), ["Q"]);
});

test("a name comes before text that only mentions the query, and sentences are found by their text", () => {
  const sentence: Card = {
    type: "sentence", id: "sentence:p:1", tier: 1, section: "Methods", explain: "표본을 줄입니다", terms: ["symbol:p:C"], math: [],
    places: [{ page: 12, boxes: [] }],
  };
  const cards = [sentence, named("n", { ko: "표본 크기", page: 2 }), named("C", { ko: "표본" })];
  assert.deepEqual(ranked(cards, "표본"), ["C", "n", "Methods"]);
  assert.deepEqual(ranked(cards, "C"), ["C", "Methods"]);
  assert.deepEqual(ranked(cards, "12쪽"), ["Methods"]);
  assert.deepEqual(ranked(cards, "2 쪽"), ["n"]);
  for (const query of ["", "  ", "없는 말", "Z"]) assert.deepEqual(ranked(cards, query), []);
});

test("a name is found however its dashes, quotes, spaces and script letters are typed", () => {
  const term = (en: string, ko: string, symbol = false): Card => ({
    type: "term", id: en, tier: 1, symbol, en, ko, explain: "", assumed: false, places: [],
  });
  const find = rankCards([
    term("Möbius map", "뫼비우스 사상"), term("Kaplan–Meier curve", "카플란-마이어 곡선"), term("Simpson’s rule", "심프슨 공식"),
    term("hidden Markov model", "은닉 Markov 모형"), term("L", "길이", true), term("\\ell", "층 수", true), term("M", "행렬", true),
  ]);
  const names = (query: string) => find(query).map(({ id }) => id);
  assert.deepEqual(names("kaplan-meier"), ["Kaplan–Meier curve"]);
  assert.deepEqual(names("simpson's"), ["Simpson’s rule"]);
  assert.deepEqual(names("은닉markov모형"), ["hidden Markov model"]);
  for (const query of ["l", "ℓ", "ell", "\\ell"]) assert.deepEqual(names(query), ["\\ell", "L"]);
  assert.deepEqual(names("m"), ["M"]);
});
