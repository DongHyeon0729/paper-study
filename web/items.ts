// Every item of a paper, to look over and to correct.
import type { Card, DiagnosisRecord } from "../src/model.ts";
import { stateOf } from "../src/study.ts";
import { indexCards } from "./catalog.ts";
import { changes, dateText, diagnosesOf, isFinished, loadDiagnoses, resultText } from "./diagnoses.ts";
import { openDiagnosis } from "./diagnosis.ts";
import { diagnosisTray } from "./diagnosis-tray.ts";
import { enter, h, onClickWhere, rich } from "./dom.ts";
import { cardExplanation, koreanName, sentenceWhere, termName } from "./explanation.ts";
import { header } from "./header.ts";
import { studyLocator, type StudySelection } from "./locate.ts";
import { original, pageViewer } from "./original.ts";
import { cardDiagnoses, recordView } from "./past-diagnoses.ts";
import { follow, learnFirst, openPaper, progressNow, stateText, unknown } from "./paper.ts";
import { replaceRows, search, tabs } from "./search.ts";
import { addVerdict } from "./verdicts.ts";

type Tab = Card["type"] | "diagnosis";

const TABS: [Tab, string][] = [["term", "단어와 기호"], ["sentence", "문장"], ["diagnosis", "지난 진단"]];
const EMPTY: Record<Tab, { none: string; unmatched: string; known: string }> = {
  term: { none: "단어나 기호가 없습니다.", unmatched: "조건에 맞는 단어나 기호가 없습니다.", known: "모르는 단어나 기호가 없습니다." },
  sentence: { none: "문장이 없습니다.", unmatched: "조건에 맞는 문장이 없습니다.", known: "모르는 문장이 없습니다." },
  diagnosis: { none: "지난 진단이 없습니다.", unmatched: "조건에 맞는 지난 진단이 없습니다.", known: "모르는 항목의 지난 진단이 없습니다." },
};

export async function showItems(
  root: HTMLElement, id: string, signal: AbortSignal, tab: Tab, study: (selection: StudySelection) => void,
): Promise<void> {
  let paper = await openPaper(id);
  if (signal.aborted) return;
  let searchCards = indexCards(paper.cards);
  let needsOf = learnFirst(paper.cards);
  const nodes = new Map<Card, HTMLLIElement>();
  const recordRows = new Map<DiagnosisRecord, { card: Card; answers: number; row: HTMLLIElement }>();
  let progress = progressNow();
  const opened = new Set<string>();
  /** Of the open items, by card. Kept when a row is built again, so that what the reader has open stays open. */
  const pasts = new Map<string, ReturnType<typeof cardDiagnoses>>();
  /** Builds the detail of a row again, by card. */
  const fills = new Map<string, () => void>();
  /** Undefined until they are loaded. */
  let records: DiagnosisRecord[] | undefined;
  let failed = false;

  const back = `#/paper/${encodeURIComponent(paper.id)}`;
  const find = search("단어, 기호, 설명, 수식, 쪽수 검색", signal, draw, () => { location.hash = back; });
  const types = tabs<Tab>("항목 유형", TABS, () => {
    whenVisible.disconnect();
    nodes.clear();
    showRows();
    // A reload comes back to the past diagnoses.
    history.replaceState(null, "", `${back}/${types.active === "diagnosis" ? "diagnoses" : "items"}`);
    if (types.active === "diagnosis") refresh();
  }, tab);
  const filter = h("input", { type: "checkbox" });
  const uncovered = h("p", { class: "notice muted" });
  const list = h("ul", { class: "rows" });
  const viewer = pageViewer();
  const locator = studyLocator(paper, study);
  const tray = diagnosisTray(id, () => paper.cards,
    () => types.element.querySelector<HTMLElement>('[aria-pressed="true"]')!, signal);
  root.append(
    header({ paper, view: "items", locate: locator.open }),
    locator.dialog,
    h("main", { class: "items" },
      h("div", { class: "heading" }, h("h1", {}, "전체 항목"), h("div", { class: "find" }, tray.button, find.element)),
      uncovered,
      h("div", { class: "controls" }, types.element, h("label", {}, filter, " 모르는 항목만")),
      list, viewer.dialog),
    tray.toasts);

  // Drawing a page crop for every row at once would load every page.
  const whenVisible = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting || !entry.target.isConnected) continue;
      whenVisible.unobserve(entry.target);
      const card = paper.cards.find((other) => other.id === (entry.target as HTMLElement).dataset.card)!;
      entry.target.replaceChildren(...card.places.map((place) => original(paper, place, "crop", 1)));
    }
  }, { rootMargin: "300px" });
  signal.addEventListener("abort", () => whenVisible.disconnect());

  function row(card: Card): HTMLLIElement {
    const key = encodeURIComponent(card.id);
    const state = h("span", { class: "state" });
    const dont = h("button", { id: `dont-${key}`, onclick: () => judge("dont") }, "모른다");
    const know = h("button", { id: `know-${key}`, onclick: () => judge("know") }, "안다");
    const detail = h("div", { class: "detail" });

    let head: HTMLButtonElement;
    if (card.type === "term") {
      head = h("button", { class: "head" }, h("strong", {}, termName(card)), " ", h("span", { class: "muted" }, koreanName(card)));
    } else {
      const crop = h("span", { class: "thumbnail", "data-card": card.id });
      whenVisible.observe(crop);
      head = h("button", { class: "head" }, h("span", { class: "muted" }, sentenceWhere(card)), crop);
    }
    head.id = `card-${key}`;

    const fill = () => {
      const open = opened.has(card.id);
      head.setAttribute("aria-expanded", String(open));
      detail.replaceChildren();
      if (!open) return void pasts.delete(card.id);
      const past = pasts.get(card.id) ?? cardDiagnoses(id, card);
      pasts.set(card.id, past);
      detail.append(cardExplanation(card, needsOf(card),
        (term) => study({ card: term, mode: "text", query: "", draft: "" }),
        ...(card.type === "term" ? viewer.excerpts(paper, card.places) : [])));
      detail.append(past.asked, past.diagnose, past.button);
      if (card.places.length) {
        detail.append(h("button", { class: "view-original", onclick: () => viewer.show(paper, card.places) }, "원문 보기"));
      }
      detail.append(past.list);
    };
    fills.set(card.id, fill);
    head.addEventListener("click", () => {
      if (!opened.delete(card.id)) opened.add(card.id);
      fill();
      if (!opened.has(card.id)) return;
      enter(detail);
      // A diagnosis can have finished since the list was loaded.
      refresh();
    });

    function judge(verdict: "know" | "dont"): void {
      addVerdict(card.id, verdict);
      progress = progressNow();
      updateState();
      // Another open item can need this one.
      for (const other of opened) if (other !== card.id) fills.get(other)?.();
      if (filter.checked) draw();
    }

    function updateState(): void {
      const current = stateOf(card, progress);
      state.textContent = stateText(card, progress);
      state.dataset.kind = current.kind;
      dont.hidden = current.kind === "missed";
      know.hidden = !unknown(current);
    }

    updateState();
    fill();
    const item = h("li", {}, head, state, h("div", { class: "change" }, dont, know), detail);
    onClickWhere(item, (target) => !target.closest("button, .detail"), () => head.click());
    return item;
  }

  function recordRow(card: Card, record: DiagnosisRecord): HTMLLIElement {
    const head = h("button", { class: "head", id: `diagnosis-${record.id}` },
      ...(card.type === "term"
        ? [h("strong", {}, termName(card)), " ", h("span", { class: "muted" }, koreanName(card))]
        : [h("span", { class: "muted" }, sentenceWhere(card))]),
      h("span", { class: "probe" }, rich(record.result.probe.question)));
    const state = h("div", { class: "state" },
      h("div", {}, dateText(record.at)),
      h("div", { class: isFinished(record) ? undefined : "due" }, resultText(record)));
    const detail = h("div", { class: "detail" });
    if (isFinished(record)) {
      const fill = () => {
        const open = opened.has(record.id);
        head.setAttribute("aria-expanded", String(open));
        detail.replaceChildren();
        if (open) detail.append(recordView(record));
      };
      head.addEventListener("click", () => {
        if (!opened.delete(record.id)) opened.add(record.id);
        fill();
        if (opened.has(record.id)) enter(detail);
      });
      fill();
    } else {
      head.setAttribute("aria-haspopup", "dialog");
      head.addEventListener("click", () => openDiagnosis(id, card, record));
    }
    const item = h("li", {}, head, state, detail);
    onClickWhere(item, (target) => !target.closest("button, .detail"), () => head.click());
    return item;
  }

  // A row is built again only for a new answer, so that what the reader closed in it stays closed.
  function keptRecordRow(card: Card, record: DiagnosisRecord): HTMLLIElement {
    const kept = recordRows.get(record);
    if (kept?.card === card && kept.answers === record.answers.length) return kept.row;
    const row = recordRow(card, record);
    recordRows.set(record, { card, answers: record.answers.length, row });
    return row;
  }

  function cardRow(card: Card): HTMLLIElement {
    const node = nodes.get(card) ?? row(card);
    nodes.set(card, node);
    return node;
  }

  function emptyRow(message: string, ...actions: HTMLButtonElement[]): HTMLLIElement {
    return h("li", { class: "empty muted" }, message, ...actions);
  }

  function draw(): void {
    const { preparation } = paper;
    uncovered.textContent = preparation.step === "ready" && preparation.uncovered > 0
      ? `본문 ${preparation.uncovered}곳에 설명이 없습니다. 원문을 확인하세요.`
      : "";
    const query = find.query;
    const matches = searchCards(query).filter((card) => !filter.checked || stateOf(card, progress).kind === "missed");
    const byId = new Map(matches.map((card) => [card.id, card]));
    const diagnosed = (records ?? []).toReversed().flatMap((record) => {
      const card = byId.get(record.card);
      return card ? [{ card, record }] : [];
    });
    const totals = {
      term: matches.filter((card) => card.type === "term").length,
      sentence: matches.filter((card) => card.type === "sentence").length,
      diagnosis: diagnosed.length,
    };
    types.update({ ...totals, diagnosis: records ? totals.diagnosis : null });

    const { active } = types;
    const rows = active === "diagnosis"
      ? diagnosed.map(({ card, record }) => keptRecordRow(card, record))
      : matches.filter((card) => card.type === active).map(cardRow);
    if (active === "diagnosis" && !records) {
      if (failed) rows.push(emptyRow("이전 진단을 불러오지 못했습니다.", h("button", { id: "diagnosis-retry", onclick: refresh }, "다시 시도")));
    } else if (rows.length === 0) {
      const message = query ? EMPTY[active].unmatched
        : filter.checked ? EMPTY[active].known
        : active !== "diagnosis" && preparation.step === "running" ? "학습 항목을 준비하고 있습니다." : EMPTY[active].none;
      const other = TABS.find(([value]) => value !== active && totals[value]);
      rows.push(emptyRow(message, ...(other
        ? [h("button", { onclick: () => types.select(other[0]) }, `${other[1]} ${totals[other[0]]}개 보기`)]
        : [])));
    }
    replaceRows(list, rows);
    for (const past of pasts.values()) past.update();
  }

  // An open diagnosis dialog draws the list when it closes. Drawing under it would lose the row to return to.
  function redraw(): void {
    if (!signal.aborted && !document.querySelector("dialog.diagnosis[open]")) draw();
  }

  function refresh(): void {
    loadDiagnoses(id).then((loaded) => { records = loaded.records; }, () => { failed = true; }).then(redraw);
  }

  function showRows(): void {
    draw();
    enter(list);
  }

  filter.addEventListener("change", showRows);
  changes.addEventListener("change", () => {
    ({ records } = diagnosesOf(id));
    redraw();
  }, { signal });
  follow(paper, signal, (next) => {
    if (JSON.stringify(paper.cards) !== JSON.stringify(next.cards)) {
      whenVisible.disconnect();
      nodes.clear();
      searchCards = indexCards(next.cards);
      needsOf = learnFirst(next.cards);
    } else if (next.preparation.step === "running" && paper.title === next.title) return;
    paper = next;
    locator.update(next);
    tray.update();
    redraw();
  });
  showRows();
  refresh();
}
