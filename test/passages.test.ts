import assert from "node:assert/strict";
import { test } from "node:test";
import type { Extraction, Fragment } from "../src/extract.ts";
import { assemble, splitBody, uncovered } from "../src/passages.ts";
import type { ItemDraft, Outline, Passage, TermDraft } from "../src/prompts.ts";

/** `pages` pages of 50 fragments, each a sentence. */
function paper(pages: number): Extraction {
  const fragments: Fragment[] = [];
  for (let page = 1; page <= pages; page++)
    for (let n = 1; n <= 50; n++)
      fragments.push({ id: `${page}.${n}`, page, box: { x: 0, y: n, w: 100, h: 1 }, text: "The model is linear." });
  return { pages: Array.from({ length: pages }, () => ({ w: 600, h: 800 })), fragments };
}

const outline: Outline = {
  title: "T",
  story: "S",
  sections: [
    { title: "Title page", from: "1.1", kind: "other" },
    { title: "1 Introduction", from: "1.5", kind: "body" },
    { title: "2 Preliminaries", from: "2.20", kind: "body" },
    { title: "3 Method", from: "3.30", kind: "body" },
    { title: "References", from: "6.1", kind: "other" },
    { title: "A Appendix", from: "6.20", kind: "appendix" },
    { title: "Ghost", from: "99.1", kind: "body" },
  ],
  proofs: [
    { from: "4.1", to: "4.20" },
    { from: "5.9", to: "5.2" },
    { from: "bad", to: "5.2" },
  ],
};

test("every body fragment outside proofs is in exactly one passage, with its section", () => {
  const { fragments } = paper(6);
  const segments = splitBody(fragments, outline);

  const at = new Map(fragments.map((f, i) => [f.id, i]));
  const expected = fragments.filter((f) => {
    const i = at.get(f.id)!;
    const proof = i >= at.get("4.1")! && i <= at.get("4.20")!;
    return i >= at.get("1.5")! && i < at.get("6.1")! && !proof;
  });
  assert.deepEqual(segments.flat().map((f) => f.id), expected.map((f) => f.id));
  assert.ok(segments.every((segment) => segment.length <= 90));

  const sectionOf = new Map(segments.flat().map((f) => [f.id, f.section]));
  assert.equal(sectionOf.get("2.19"), "1 Introduction");
  assert.equal(sectionOf.get("2.20"), "2 Preliminaries");
  assert.equal(sectionOf.get("5.50"), "3 Method");
  assert.equal(segments[1][0].id, "2.20", "a section start is preferred as the cut");
});

test("coverage ignores bad ranges and noise", () => {
  const fragments = paper(1).fragments.slice(0, 6).map((f) => ({ ...f, section: "1" }));
  fragments[5] = { ...fragments[5], text: "12" };
  const left = uncovered(fragments, {
    items: [item("1.1-1.2,[1.3]"), item("1.5-1.4"), item("9.9,1.4-9.9")],
    skipped: [{ fragments: "nonsense", reason: "heading" }],
  });
  assert.deepEqual(left.map((f) => f.id), ["1.4", "1.5"]);
});

function item(fragments: string, importance: 1 | 2 | 3 = 1, terms: string[] = []): ItemDraft {
  return { fragments, importance, explain: fragments, math: [], terms };
}
function term(key: string, from: string, importance: 1 | 2 | 3 = 1, kind: "term" | "symbol" = "term"): TermDraft {
  return { key, kind, en: key, ko: key, explain: "", known: false, importance, from };
}

test("cards come in study order with merged terms", () => {
  const extraction = paper(2);
  const glossary = {
    terms: [
      term("Random-Effect models", "1.8"),
      term("\\alpha_{i}", "1.7", 2, "symbol"),
      term("A", "1.6", 3, "symbol"),
      term("a", "nope", 3, "symbol"),
      term("$\\mathbf{F}_{q}$", "nope", 3, "symbol"),
      term("\\mathbf F_q", "nope", 3, "symbol"),
    ],
  };
  const later: Passage = {
    items: [item("2.1", 1), item("7.1", 1), item("2.3-2.2", 1)],
    skipped: [],
    terms: [term("random effect model", "2.1"), term("residual", "2.1", 1)],
  };
  const earlier: Passage = {
    items: [item("1.9", 2), item("1.7-1.8", 1, ["random effect model", "\\alpha_i", "unknown", "Random-Effect Models"])],
    skipped: [],
    terms: [],
  };
  const cards = assemble("p1", extraction, outline, glossary, [later, earlier]);

  assert.deepEqual(cards.map((c) => c.id), [
    "term:random effect model",
    "term:residual",
    "sentence:p1:1.7-1.8",
    "sentence:p1:2.1",
    "symbol:p1:\\alpha_i",
    "sentence:p1:1.9",
    "symbol:p1:A",
    "symbol:p1:a",
    "symbol:p1:\\mathbfF_q",
  ]);
  const [first, , sentence] = cards;
  assert.equal(sentence.type, "sentence");
  if (sentence.type === "sentence") {
    assert.deepEqual(sentence.terms, ["term:random effect model", "symbol:p1:\\alpha_i"]);
    assert.equal(sentence.section, "1 Introduction");
    assert.equal(sentence.places[0].boxes.length, 2);
  }
  assert.deepEqual(first.places, sentence.places, "a term shows the sentence that introduces it");
  assert.deepEqual(cards.at(-1)!.places, []);
  assert.equal((cards.at(-1) as { en: string }).en, "\\mathbf{F}_{q}");
});

test("a glossary alone already gives term cards", () => {
  const cards = assemble("p1", paper(2), outline, { terms: [term("residual", "1.6")] }, []);
  assert.deepEqual(cards.map((c) => [c.id, c.places.length]), [["term:residual", 1]]);
});
