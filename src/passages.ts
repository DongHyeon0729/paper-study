// Which fragments are studied, how they are cut into passages, and how the
// answers about them become cards. Pure functions.
import type { Extraction, Fragment } from "./extract.ts";
import type { Card, CardId, Place, SentenceCard, TermCard, Tier } from "./model.ts";
import type { Glossary, ItemDraft, Outline, Passage, TermDraft } from "./prompts.ts";

export type BodyFragment = Fragment & { section: string };
export type Segment = BodyFragment[];

const TARGET_SIZE = 70;
const MIN_SIZE = 35;
const MAX_SIZE = 90;
const SENTENCE_END = /[.?!][)\]”"’']*$/;

/** Fragments of body sections outside proofs, in order, cut into passages. */
export function splitBody(fragments: Fragment[], outline: Outline): Segment[] {
  const { body, sectionStarts } = studied(fragments, outline);
  const segments: Segment[] = [];
  let start = 0;
  while (body.length - start > MAX_SIZE) {
    const cut = cutAfter(body, sectionStarts, start);
    segments.push(body.slice(start, cut));
    start = cut;
  }
  if (start < body.length) segments.push(body.slice(start));
  return segments;
}

function studied(fragments: Fragment[], outline: Outline) {
  const position = new Map(fragments.map((fragment, i) => [fragment.id, i]));
  const sections = outline.sections
    .flatMap((section) => {
      const at = position.get(section.from);
      return at === undefined ? [] : [{ ...section, at }];
    })
    .sort((a, b) => a.at - b.at);

  const inProof = new Set<number>();
  for (const proof of outline.proofs) {
    const from = position.get(proof.from);
    const to = position.get(proof.to);
    if (from === undefined || to === undefined) continue;
    for (let i = from; i <= to; i++) inProof.add(i);
  }

  const body: BodyFragment[] = [];
  const sectionStarts = new Set<number>();
  let current = -1;
  let previous = -1;
  fragments.forEach((fragment, i) => {
    while (current + 1 < sections.length && sections[current + 1].at <= i) current += 1;
    const section = sections[current];
    if (section?.kind !== "body" || inProof.has(i)) return;
    if (current !== previous) sectionStarts.add(body.length);
    previous = current;
    body.push({ ...fragment, section: section.title });
  });
  return { body, sectionStarts };
}

/** Index of the first fragment of the next passage. */
function cutAfter(body: BodyFragment[], sectionStarts: Set<number>, start: number): number {
  const target = start + TARGET_SIZE;
  const candidates: number[] = [];
  for (let i = start + MIN_SIZE; i <= start + MAX_SIZE && i < body.length; i++) candidates.push(i);
  candidates.sort((a, b) => Math.abs(a - target) - Math.abs(b - target));

  const startsSentence = (i: number) =>
    /^\p{Lu}/u.test(body[i].text) && SENTENCE_END.test(body[i - 1].text) && !body[i].id.endsWith(".1");
  return candidates.find((i) => sectionStarts.has(i)) ?? candidates.find(startsSentence) ?? target;
}

/**
 * Turns specs such as "3.4-3.7,3.9" into positions in `fragments`. Unknown ids
 * and reversed ranges are dropped, because models return them now and then.
 */
export function rangeResolver(fragments: Fragment[]): (spec: string) => number[] {
  const position = new Map(fragments.map((fragment, i) => [fragment.id, i]));
  return (spec) => {
    const found = new Set<number>();
    for (const part of spec.split(/[,;]/)) {
      const ends = part.replace(/[[\]\s]/g, "").split(/[-–—~]/);
      if (ends.length > 2) continue;
      const from = position.get(ends[0]);
      const to = position.get(ends[ends.length - 1]);
      if (from === undefined || to === undefined) continue;
      for (let i = from; i <= to; i++) found.add(i);
    }
    return [...found].sort((a, b) => a - b);
  };
}

/** A lone page number or a stray symbol: nothing a card could be made of. */
function isNoise(text: string): boolean {
  return (text.match(/\p{L}/gu)?.length ?? 0) < 3;
}

/** Fragments of the passage that got no card and no reason to be skipped. */
export function uncovered(segment: Segment, answer: Pick<Passage, "items" | "skipped">): BodyFragment[] {
  const resolve = rangeResolver(segment);
  const seen = new Set([...answer.items, ...answer.skipped].flatMap((entry) => resolve(entry.fragments)));
  return segment.filter((fragment, i) => !seen.has(i) && !isNoise(fragment.text));
}

export function normalizeTerm(key: string): string {
  return key
    .toLowerCase()
    .replace(/[-‐‑\s]+/g, " ")
    .trim()
    .replace(/(?<=[^s\s]{2})s$/, "");
}

export function normalizeSymbol(key: string): string {
  let tex = key.replace(/[$\s]/g, "");
  let previous: string;
  do {
    previous = tex;
    tex = tex.replace(/\{([^{}\\])\}/g, "$1");
  } while (tex !== previous);
  return tex;
}

function places(fragments: Fragment[]): Place[] {
  const byPage = new Map<number, Place>();
  for (const { page, box } of fragments) {
    const place = byPage.get(page) ?? { page, boxes: [] };
    place.boxes.push(box);
    byPage.set(page, place);
  }
  return [...byPage.values()];
}

/** "3.4-3.7,3.9" for positions in `fragments`. */
function compress(fragments: Fragment[], positions: number[]): string {
  const runs: [number, number][] = [];
  for (const i of positions) {
    const run = runs.at(-1);
    if (run && run[1] === i - 1) run[1] = i;
    else runs.push([i, i]);
  }
  return runs.map(([a, b]) => (a === b ? fragments[a].id : `${fragments[a].id}-${fragments[b].id}`)).join(",");
}

/**
 * Cards in study order. `passages` holds the answers that have arrived so far,
 * in any number.
 */
export function assemble(
  paper: string,
  extraction: Extraction,
  outline: Outline,
  glossary: Glossary,
  passages: Passage[],
): Card[] {
  const body = splitBody(extraction.fragments, outline).flat();
  const resolve = rangeResolver(body);

  const items: { item: ItemDraft; positions: number[] }[] = passages
    .flatMap((passage) => passage.items)
    .map((item) => ({ item, positions: resolve(item.fragments) }))
    .filter(({ positions }) => positions.length > 0)
    .sort((a, b) => a.positions[0] - b.positions[0]);

  const terms = new Map<CardId, { draft: TermDraft; tier: Tier; from: string[] }>();
  const symbolIds = new Map<string, CardId>();
  const termIds = new Map<string, CardId>();
  // New terms follow the reading order of their passages.
  const drafts = [...glossary.terms, ...passages.flatMap((passage) => passage.terms)];
  for (const draft of drafts) {
    const symbol = draft.kind === "symbol";
    const key = symbol ? normalizeSymbol(draft.key) : normalizeTerm(draft.key);
    if (key === "") continue;
    const id = symbol ? `symbol:${paper}:${key}` : `term:${key}`;
    (symbol ? symbolIds : termIds).set(key, id);
    const known = terms.get(id);
    if (known) {
      known.tier = Math.min(known.tier, draft.importance) as Tier;
      known.from.push(draft.from);
    } else {
      terms.set(id, { draft, tier: draft.importance, from: [draft.from] });
    }
  }

  const taken = new Map<CardId, number>();
  const sentenceAt = new Map<string, SentenceCard>();
  const sentences = items.map(({ item, positions }): SentenceCard => {
    const base = `sentence:${paper}:${compress(body, positions)}`;
    const nth = (taken.get(base) ?? 0) + 1;
    taken.set(base, nth);
    const refs = item.terms.flatMap(
      (key) => symbolIds.get(normalizeSymbol(key)) ?? termIds.get(normalizeTerm(key)) ?? [],
    );
    const card: SentenceCard = {
      type: "sentence",
      id: nth === 1 ? base : `${base}#${nth}`,
      tier: item.importance,
      section: body[positions[0]].section,
      explain: item.explain,
      math: item.math,
      terms: [...new Set(refs)],
      places: places(positions.map((i) => body[i])),
    };
    for (const i of positions) if (!sentenceAt.has(body[i].id)) sentenceAt.set(body[i].id, card);
    return card;
  });

  const byId = new Map(extraction.fragments.map((fragment) => [fragment.id, fragment]));
  const termCards = [...terms].map(([id, { draft, tier, from }]): TermCard => {
    const origin = from.map((spec) => byId.get(spec.replace(/[[\]\s]/g, ""))).find((f) => f !== undefined);
    return {
      type: "term",
      id,
      tier,
      symbol: draft.kind === "symbol",
      en: draft.kind === "symbol" ? draft.en.replaceAll("$", "") : draft.en,
      ko: draft.ko,
      explain: draft.explain,
      assumed: draft.known,
      places: origin ? (sentenceAt.get(origin.id)?.places ?? places([origin])) : [],
    };
  });

  return ([1, 2, 3] as const).flatMap((tier) => [
    ...termCards.filter((card) => card.tier === tier),
    ...sentences.filter((card) => card.tier === tier),
  ]);
}
