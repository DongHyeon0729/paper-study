import assert from "node:assert/strict";
import { test } from "node:test";
import type { Card, SentenceCard, TermCard } from "../src/model.ts";
import { prerequisites } from "../src/prerequisites.ts";

const word = (id: string, en: string, ko: string, explain = ""): TermCard => ({
  type: "term", id, tier: 1, symbol: false, en, ko, explain, assumed: false, places: [],
});
const symbol = (id: string, tex: string): TermCard => ({ ...word(id, tex, `뜻 ${id}`), symbol: true });
const sentence = (explain: string, terms: string[] = [], math: SentenceCard["math"] = []): SentenceCard => ({
  type: "sentence", id: "s", tier: 1, section: "1", explain, math, terms, places: [],
});
const needed = (cards: Card[], card: Card) => prerequisites([...cards, card])(card).map(({ id }) => id);

test("a text names a term by its English or Korean name or by what stands in parentheses", () => {
  const curve = word("curve", "right-censored Kaplan-Meier curve", "우측 절단 카플란-마이어 곡선 (KMC)");
  for (const text of ["Right-censored Kaplan–Meier curve", "우측 절단 카플란-마이어 곡선의 신뢰 구간", "KMC를 씁니다", "(KMC)"]) {
    assert.deepEqual(needed([curve], sentence(text)), ["curve"], text);
  }
  for (const text of ["KMCx", "xKMC", "KMC2", "부분KMC", "카플란-마이어 곡선"]) {
    assert.deepEqual(needed([curve], sentence(text)), [], text);
  }
  const series = word("series", "Taylor series (at $x$)", "값 $s$ 모음");
  assert.deepEqual(needed([series], sentence("Taylor series와 값 $s$ 모음")), ["series"]);
});

test("the longest name wins, and the first card with a name owns it", () => {
  const cards = [word("model", "model", "모형"), word("markov", "Markov model", "Markov 모형"), word("again", "model", "모델")];
  assert.deepEqual(needed(cards, sentence("hidden Markov model")), ["markov"]);
  assert.deepEqual(needed(cards, sentence("a model, Markov 모형")), ["model", "markov"]);
  const nested = [word("model", "model", "모형"), word("size", "model size", "모형 크기")];
  assert.deepEqual(needed(nested, sentence("the model size")), ["size"]);
  assert.deepEqual(needed(nested, sentence("모형 크기입니다")), ["size"]);
});

test("a space between Korean words is optional", () => {
  const cards = [word("kernel", "row kernel", "행 커널")];
  assert.deepEqual(needed(cards, sentence("행커널에서 찾습니다")), ["kernel"]);
  assert.deepEqual(needed(cards, sentence("rowkernel")), []);
});

test("a formula names a symbol only as a whole symbol", () => {
  const cards = [symbol("K", "K"), symbol("Ktau", "K_\\tau"), symbol("e", "e"), symbol("n", "n"), symbol("Tnew", "T_{new}"),
    symbol("F", "\\mathbb{F}_q")];
  assert.deepEqual(needed(cards, sentence("$K_\\tau$")), ["Ktau"]);
  assert.deepEqual(needed(cards, sentence("$K_1$")), []);
  assert.deepEqual(needed(cards, sentence("$$A e^\\top$$")), ["e"]);
  assert.deepEqual(needed(cards, sentence("$T_{new} + \\mathrm{new}$")), ["Tnew"]);
  assert.deepEqual(needed(cards, sentence("$\\mathbb F_{q}^n$")), ["F", "n"]);
  assert.deepEqual(needed(cards, sentence("K와 n은 글자입니다.")), []);
});

test("a prime before the subscript belongs to the same symbol as one after it", () => {
  const cards = [symbol("C", "C"), symbol("Ctau", "C_\\tau'")];
  assert.deepEqual(needed(cards, sentence("$C'_\\tau$")), ["Ctau"]);
  assert.deepEqual(needed(cards, sentence("$C'_{j}$")), []);
  assert.deepEqual(needed(cards, sentence("$C'$")), ["C"]);
});

test("a function is also found without its argument, unless another symbol has that name", () => {
  const cards = [symbol("f", "f(Z)"), symbol("g(Z)", "g(Z)"), symbol("g", "g")];
  assert.deepEqual(needed(cards, sentence("$f$")), ["f"]);
  assert.deepEqual(needed(cards, sentence("$f(\\alpha_i)$")), ["f"]);
  assert.deepEqual(needed(cards, sentence("$f_i$")), []);
  assert.deepEqual(needed(cards, sentence("$g$")), ["g"]);
  assert.deepEqual(needed(cards, sentence("$g(Z)$")), ["g(Z)"]);
});

test("a sentence needs its own terms first, then what its texts name in their order, each once", () => {
  const cards = [word("a", "alpha", "알파"), word("b", "beta", "베타"), word("c", "gamma", "감마"), symbol("n", "n"),
    word("d", "delta", "델타")];
  const card = sentence("베타와 $n$, 그리고 알파", ["c", "a", "gone"], [{ tex: "x", ko: "감마와 델타" }]);
  assert.deepEqual(needed(cards, card), ["c", "a", "b", "n", "d"]);
});

test("a term needs what its explanation names, never itself", () => {
  const other = word("score", "score", "점수");
  const card = word("z", "z score", "표준 점수", "평균에서 떨어진 정도를 나타내는 점수인 z score입니다.");
  assert.deepEqual(needed([other], card), ["score"]);
});
