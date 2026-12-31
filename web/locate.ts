import { NOTE_LIMIT, type Card, type PaperView, type StudyMatch } from "../src/model.ts";
import { request, TIMEOUT_WITH_RETRY, UserFacingError } from "./backend.ts";
import { enter, h } from "./dom.ts";
import { koreanName, termName } from "./explanation.ts";
import { quickFind } from "./quick-find.ts";
import { tabs } from "./search.ts";

type Recommendations = { text: string; scope: string; matches: StudyMatch[] };
type Mode = "text" | "ai";
/** The chosen card, and the dialog as it was, for the screen that opens next. */
export type StudySelection = { card: Card; query: string; draft: string } & (
  | { mode: "text"; recommendations?: Recommendations }
  | { mode: "ai"; recommendations: Recommendations }
);

const MODES: [Mode, string][] = [["text", "글자 찾기"], ["ai", "AI 추천"]];

function scope({ preparation }: PaperView, searched: boolean): string {
  if (preparation.step === "ready") {
    return preparation.uncovered ? `본문 ${preparation.uncovered}곳은 설명이 없어 검색에서 제외됩니다.` : "";
  }
  const limited = searched ? "검색 당시 준비된 항목만 확인했습니다." : "준비된 항목만 검색합니다.";
  if (preparation.step === "stopped") return `${limited} 나머지 항목도 검색하려면 '내 논문'에서 '준비 재개'를 선택하세요.`;
  return searched ? `${limited} 학습 준비가 완료되면 다시 검색하세요.` : `학습 준비 중입니다. ${limited}`;
}

export function studyLocator(paper: PaperView, study: (selection: StudySelection) => void, initial?: StudySelection) {
  const body = h("div", { class: "request-body" });
  const types = tabs<Mode>("찾는 방법", MODES, changeMode, initial?.mode);
  const quick = quickFind(paper.cards, (card) => {
    dialog.close();
    study({ card, mode: "text", query: quick.query, draft: question.value, recommendations: previous });
  }, initial?.query);
  const dialog = h("dialog", { class: "request-dialog locate", closedby: "any", "aria-label": "학습할 곳 찾기" },
    h("form", { method: "dialog" }, h("h2", {}, "학습할 곳 찾기"), h("button", {}, "닫기", h("kbd", {}, "Esc"))),
    types.element, quick.element, body);

  const question = h("textarea", { rows: 2, autocomplete: "off", "aria-describedby": "locate-message locate-notice",
    placeholder: "실험 결과를 이해하려면 어디부터 읽어야 하나요?" });
  const action = h("span", {}, "찾기");
  const submit = h("button", { class: "primary", onclick: find }, action, h("kbd", { "aria-hidden": "true" }, "Enter"));
  const back = h("button", { onclick: showResults }, "이전 추천 보기");
  const message = h("p", { id: "locate-message", role: "alert" });
  const notice = h("div", { id: "locate-notice", role: "status" });
  const coverage = document.createTextNode(scope(paper, false));
  const status = h("p", { role: "status", tabindex: -1 });
  const unavailable = h("p", { role: "status" });
  let previous = initial?.recommendations;
  if (initial) question.value = initial.draft;

  function validate(error = ""): void {
    const over = question.value.length - NOTE_LIMIT;
    submit.disabled = !question.value.trim() || over > 0;
    action.textContent = error ? "다시 시도" : "찾기";
    message.textContent = over > 0 ? `질문을 ${over}자 이상 줄여 주세요.` : error;
  }

  function edit({ error, empty }: { error?: string; empty?: string } = {}): void {
    validate(error);
    back.hidden = !previous;
    if (empty === undefined) notice.replaceChildren(coverage);
    else notice.replaceChildren(
      h("p", {}, "관련 항목을 찾지 못했습니다. ", empty),
      h("p", {}, "논문의 용어나 절 제목을 질문에 추가해 다시 검색하세요."));
    body.replaceChildren(
      h("p", {}, "이 논문에서 관련 항목을 최대 3개 추천합니다."),
      h("label", {}, "어떤 내용을 학습하시겠습니까?", h("span", { class: "muted" }, ` (${NOTE_LIMIT}자 이내)`), question),
      message, notice,
      h("p", { class: "muted disclosure" }, "질문과 학습 항목 요약을 Claude에 전송합니다. Claude 사용 한도가 적용됩니다."),
      h("div", { class: "locate-actions" }, back, submit));
    if (dialog.open) question.focus();
  }

  question.addEventListener("input", () => {
    validate();
    if (!notice.contains(coverage)) notice.replaceChildren(coverage);
  });
  question.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || event.isComposing || event.shiftKey) return;
    event.preventDefault();
    if (!event.repeat) void find();
  });

  async function find(): Promise<void> {
    if (submit.disabled) return;
    const text = question.value.trim();
    const searched = scope(paper, true);
    status.textContent = "관련 항목을 확인하고 있습니다.";
    body.replaceChildren(h("strong", {}, text), status, h("progress", { "aria-label": "학습할 곳 찾는 중" }),
      h("p", { class: "muted" }, "찾기 창을 닫아도 검색은 계속됩니다. 다른 화면으로 이동하기 전에 '학습할 곳 찾기'를 다시 선택해 결과를 확인하세요."));
    status.focus();
    const path = `/api/papers/${encodeURIComponent(paper.id)}/locate`;
    let matches: StudyMatch[];
    try {
      matches = await request<StudyMatch[]>(path, { question: text }, "POST", TIMEOUT_WITH_RETRY);
    } catch (reason) {
      edit({ error: reason instanceof UserFacingError ? reason.message : "학습할 곳을 확인하지 못했습니다. 잠시 후 다시 시도하세요." });
      return;
    }
    if (!matches.length) {
      edit({ empty: searched });
      return;
    }
    previous = { text, scope: searched, matches };
    showResults();
  }

  function showResults(): void {
    const results = previous;
    if (!results) return;
    const asked = h("div", { class: "asked" }, h("strong", {}, results.text), h("button", { onclick: () => edit() }, "질문 수정"));
    const list = h("ol", { class: "matches" }, ...results.matches.map((match, index) => row(match, index, results)));
    status.textContent = "추천 학습 순서";
    body.replaceChildren(asked, h("p", { class: "muted" }, results.scope), status, list);
    body.scrollTop = 0;
    if (dialog.open) status.focus({ preventScroll: true });
    enter(list);
  }

  function row({ card, reason }: StudyMatch, index: number, recommendations: Recommendations): HTMLLIElement {
    const pages = card.places.map(({ page }) => `${page}쪽`).join(", ");
    const sameSection = card.type === "sentence" && recommendations.matches.slice(0, index).some(({ card: other }) =>
      other.type === "sentence" && other.section === card.section && other.places[0].page === card.places[0].page);
    const title = card.type === "term"
      ? h("strong", {}, termName(card), " ", koreanName(card))
      : h("strong", {}, card.section);
    return h("li", {},
      h("div", {}, h("span", { class: "match-pages" }, pages), title,
        sameSection && h("span", { class: "muted" }, " (같은 절의 다른 문장)")),
      h("p", {}, reason),
      h("button", { class: "primary", "aria-label": `${index + 1}번 추천 학습하기`, onclick: () => {
        dialog.close();
        study({ card, mode: "ai", query: quick.query, draft: question.value, recommendations });
      } }, "학습하기"));
  }

  function update(next: PaperView): void {
    paper = next;
    const text = scope(paper, false);
    if (coverage.textContent !== text) coverage.textContent = text;
    quick.update(next.cards);
    const hidden = types.element.hidden;
    show();
    // The first cards bring the inputs.
    if (hidden && !types.element.hidden && dialog.open) focus();
  }

  function start(): void {
    if (previous) return showResults();
    if (paper.cards.some((card) => card.places.length && card.explain.trim())) {
      edit();
      return;
    }
    const step = paper.preparation.step;
    unavailable.textContent = step === "running" ? "첫 항목이 준비되면 질문을 입력할 수 있습니다."
      : step === "stopped" ? "학습 준비가 중단되었습니다. '내 논문'에서 '준비 재개'를 선택하세요."
      : step === "none" ? "'내 논문'에서 '학습 준비'를 선택하세요."
      : "원문과 설명이 준비된 항목이 없습니다.";
    if (!body.contains(unavailable)) body.replaceChildren(unavailable, h("a", { href: "#/" }, "내 논문에서 준비 상태 확인"));
  }

  /** The panel of the chosen mode, or why there is nothing to find yet. */
  function show(): void {
    const empty = paper.cards.length === 0;
    types.element.hidden = empty;
    types.update({ text: null, ai: null });
    quick.element.hidden = empty || types.active !== "text";
    body.hidden = !quick.element.hidden;
    if (!body.hidden && (!body.childElementCount || body.contains(unavailable))) start();
  }

  function focus(): void {
    if (!quick.element.hidden) return quick.focus();
    (body.contains(question) ? question : status.isConnected ? status : null)?.focus({ preventScroll: true });
  }

  function changeMode(): void {
    show();
    enter(quick.element.hidden ? body : quick.element);
    focus();
  }

  function open(): void {
    show();
    dialog.showModal();
    focus();
  }

  return { dialog, open, update };
}
